// Ключ намерения для старта тренировки, эссе и занятия словами — заголовок Idempotency-Key (api/openapi.yaml,
// IdempotencyKey; docs/HANDOFF.md, «Повтор старта»). Сервер, получив повтор с тем же ключом и теми же байтами тела,
// ничего не создаёт заново и отдаёт уже созданное: задания не помечаются виденными второй раз, эссе не списывается
// из лимита дважды.
//
// Веб старт сам не повторяет: после «Нет сети» человек жмёт «Начать» ещё раз. Решение Даши 11.12.2026: такое нажатие
// с теми же настройками в течение десяти минут — повтор того же намерения, в том числе после перезагрузки и повторного
// открытия мини-аппа, и открывает то, что сервер уже создал. Поэтому ключ привязан к отпечатку запроса и лежит в
// localStorage, пока созданное не сохранено на устройстве. Тайм-аут «Проверки» от этого не страдает: таймер веба идёт
// с получения сессии.
//
// В хранилище — только ключ, владелец и время, а имя записи — SHA-256 запроса: своя тема эссе и настройки на устройстве
// не остаются. У каждого намерения своя запись, как у черновиков эссе (essay/drafts.ts): две вкладки не затирают записи
// друг друга. Записи следуют за входом: выход стирает все и ставит метку выхода — вкладка, начавшая старт до выхода
// (здесь или в соседней вкладке), запись уже не кладёт.
import { isApiError } from '@greprep/api-client';
import { z } from 'zod';

export type StartOperation = 'training' | 'essay' | 'words';

/** Сколько нажатие «Начать» с теми же настройками считается повтором — с последней попытки (решение Даши 11.12.2026). */
export const START_INTENT_TTL_MS = 10 * 60_000;
const PREFIX = 'greprep.start-intent.';
/** Отметка последнего выхода, общая для вкладок, — как у черновиков эссе. */
const EPOCH_KEY = 'greprep.start-intents.epoch';
const SIGNED_OUT = Symbol('signed out');
/** Намерений, ждущих ответа, на деле единицы (перебор разделов «Ошибок» — до трёх); предел держит хранилище чистым. */
const MAX_ENTRIES = 20;

const entrySchema = z.object({ owner: z.string(), key: z.uuid(), at: z.number() });
type Entry = z.infer<typeof entrySchema>;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class StartIntents {
  /**
   * Копия вкладки. Хранилище страницы недоступно (Safari без данных сайта), перестало принимать записи (переполнено) или
   * этой вкладке писать уже нельзя (выход после её входа) — ключ берётся отсюда: повтор без перезагрузки всё равно уйдёт
   * с тем же ключом. Записи других вкладок по-прежнему читаются из хранилища: уборка их не принимает за мусор.
   */
  private memory = new Map<string, Entry>();
  /** Отметка выхода на момент входа этой вкладки; undefined — вкладка ещё не входила (сверять не с чем). */
  private epoch: string | typeof SIGNED_OUT | undefined;

  constructor(private storage: () => Storage = () => localStorage, private now: () => number = () => Date.now(),
    private uuid: () => string = () => crypto.randomUUID()) {}

  /**
   * Старт с ключом намерения. request — тот самый объект, который сгенерированная функция договора превратит в тело
   * (JSON.stringify): отпечаток считается от той же строки, поэтому тот же ключ уходит только с теми же байтами тела, и
   * 422 idempotency_key_reused не бывает. extra — что ещё сервер кладёт в отпечаток (у тренировки X-Training-Capabilities):
   * обновлённый клиент с другим списком типов начинает новое намерение.
   *
   * send — запрос и запись созданного на устройство. Ключ освобождается, только когда send закончился: ответ сервера,
   * не записанный на устройство (сбой IndexedDB, смена человека), — тот же «ответ потерян», и следующее нажатие
   * получит созданное, а не второе.
   */
  async start<T>(owner: string, operation: StartOperation, request: unknown, extra: string, send: (key: string) => Promise<T>): Promise<T> {
    const id = PREFIX + await sha256(`${owner}\n${operation}\n${extra}\n${JSON.stringify(request)}`);
    const key = this.claim(owner, id);
    let result: T;
    try {
      result = await send(key);
    } catch (error) {
      // Отказ сервера ключ не занимает (договор), а обрыв мог создать ресурс — оба повторяются с тем же ключом. Сервер
      // запомнил этот ключ с другим запросом — ключ больше не годится, следующее нажатие возьмёт новый.
      if (isApiError(error) && error.code === 'idempotency_key_reused') this.release(id, key);
      throw error;
    }
    this.release(id, key);
    return result;
  }

  /** Ключ для этого запроса: прежний, если нажатие повторяет недавнее, иначе новый. Записан до отправки. */
  private claim(owner: string, id: string): string {
    const now = this.now();
    const found = this.read(id);
    const key = found && found.owner === owner && now - found.at < START_INTENT_TTL_MS ? found.key : this.uuid();
    // Выход был после входа этой вкладки (здесь или в соседней) — ключ живёт только в памяти вкладки, на устройстве не остаётся.
    if (!this.writable()) { this.memory.set(id, { owner, key, at: now }); return key; }
    this.write(id, { owner, key, at: now });
    this.prune(owner, now);
    return key;
  }

  /** Сервер ответил на это нажатие, и созданное на устройстве — ключ больше не нужен. Чужой ключ под тем же именем не трогаем. */
  private release(id: string, key: string): void {
    // Копия вкладки — отдельно: запись хранилища может принадлежать соседней вкладке, а старый ключ в памяти открыл бы
    // следующим нажатием уже использованное.
    if (this.memory.get(id)?.key === key) this.memory.delete(id);
    if (this.read(id)?.key === key) this.remove(id);
  }

  private writable(): boolean {
    return this.epoch !== SIGNED_OUT && (this.epoch === undefined || this.readEpoch() === this.epoch);
  }

  private readEpoch(): string {
    try { return this.storage().getItem(EPOCH_KEY) ?? ''; }
    catch { return ''; }
  }

  /**
   * Запись намерения: из хранилища (там и записи соседних вкладок), а нет её там — копия вкладки. Испорченная и
   * недоступная — undefined (старту это не мешает: ключ будет новый).
   */
  private read(id: string): Entry | undefined {
    let stored: Entry | undefined;
    try {
      const raw = this.storage().getItem(id);
      const parsed = entrySchema.safeParse(raw === null ? undefined : JSON.parse(raw));
      stored = parsed.success ? parsed.data : undefined;
    } catch {
      // Хранилище страницы недоступно или запись не разобрать — остаётся копия вкладки.
    }
    return stored ?? this.memory.get(id);
  }

  private write(id: string, entry: Entry): void {
    this.memory.set(id, entry);
    try {
      this.storage().setItem(id, JSON.stringify(entry));
    } catch {
      // Переполнено или запрещено: ключ — в копии вкладки. Прежняя запись под этим именем устарела и читалась бы первой —
      // убрать, если можно.
      try { this.storage().removeItem(id); } catch { /* Хранилище недоступно целиком: прежней записи не прочесть и так. */ }
    }
  }

  private remove(id: string): void {
    this.memory.delete(id);
    try { this.storage().removeItem(id); } catch { /* Копия вкладки уже без записи. */ }
  }

  /** Имена записей намерений в хранилище; недоступно — пусто. */
  private ids(): string[] {
    try {
      const storage = this.storage();
      return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(PREFIX) ?? false);
    } catch { return []; }
  }

  /** Истёкшие и чужие записи уходят; своих — не больше предела, первыми уходят старые. */
  private prune(owner: string, now: number): void {
    const own: [string, Entry][] = [];
    for (const id of new Set([...this.ids(), ...this.memory.keys()])) {
      const entry = this.read(id);
      if (entry && entry.owner === owner && now - entry.at < START_INTENT_TTL_MS) own.push([id, entry]);
      else this.remove(id);
    }
    own.sort(([, a], [, b]) => b.at - a.at);
    for (const [id] of own.slice(MAX_ENTRIES)) this.remove(id);
  }

  /** Все записи, кроме тех, что принадлежат keep. */
  private drop(keep?: string): void {
    for (const id of new Set([...this.ids(), ...this.memory.keys()])) if (keep === undefined || this.read(id)?.owner !== keep) this.remove(id);
  }

  // Связь со входом — тот же договор, что у хранилищ тренировок, пробников и черновиков эссе (training/session.ts).
  setUnauthorizedHandler(): void {}
  /** 401 оставляет ключи: тот же человек войдёт снова и повторит нажатие. */
  pause(): void {}
  signedIn(userId: string): Promise<void> {
    this.epoch = this.readEpoch();
    this.drop(userId);
    return Promise.resolve();
  }
  signOut(): Promise<void> {
    this.epoch = SIGNED_OUT;
    try { this.storage().setItem(EPOCH_KEY, this.uuid()); } catch { /* Своя вкладка уже не пишет: метка — для соседних. */ }
    this.drop();
    return Promise.resolve();
  }
}

export const startIntents = new StartIntents();
