// Ключ намерения для старта тренировки, эссе и занятия словами — заголовок Idempotency-Key (api/openapi.yaml,
// IdempotencyKey; docs/HANDOFF.md, «Повтор старта»). Сервер, получив повтор с тем же ключом и теми же байтами тела,
// ничего не создаёт заново и отдаёт уже созданное: задания не помечаются виденными второй раз, эссе не списывается
// из лимита дважды.
//
// Веб старт сам не повторяет: после «Нет сети» человек жмёт «Начать» ещё раз. Решение Даши 11.12.2026: такое нажатие
// с теми же настройками в течение десяти минут — повтор того же намерения, в том числе после перезагрузки и повторного
// открытия мини-аппа, и открывает то, что сервер уже создал. Поэтому ключ привязан к отпечатку запроса и лежит в
// localStorage до ответа сервера. Тайм-аут «Проверки» от этого не страдает: таймер веба идёт с получения сессии.
//
// В хранилище — только SHA-256 запроса, ключ и время: своя тема эссе и настройки на устройстве не остаются. Записи
// следуют за входом, как черновики эссе (training/session.ts): выход стирает все, вход другого человека — прежние.
import { isApiError } from '@greprep/api-client';
import { z } from 'zod';

export type StartOperation = 'training' | 'essay' | 'words';

/** Сколько нажатие «Начать» с теми же настройками считается повтором — с последней попытки (решение Даши 11.12.2026). */
export const START_INTENT_TTL_MS = 10 * 60_000;
const STORAGE_KEY = 'greprep.start-intents';
/** Наборов настроек, ждущих ответа, на деле единицы (перебор разделов «Ошибок» — до трёх); предел держит запись малой. */
const MAX_ENTRIES = 20;

const storedSchema = z.object({
  owner: z.string(),
  entries: z.array(z.object({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/), key: z.uuid(), at: z.number() })),
});
type Stored = z.infer<typeof storedSchema>;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class StartIntents {
  /** Копия записи во вкладке: хранилище страницы недоступно (Safari без данных сайта, переполнено) — ключ живёт здесь. */
  private memory: Stored | undefined;

  constructor(private storage: () => Storage = () => localStorage, private now: () => number = () => Date.now(),
    private uuid: () => string = () => crypto.randomUUID()) {}

  /**
   * Старт с ключом намерения. request — тот самый объект, который сгенерированная функция договора превратит в тело
   * (JSON.stringify): отпечаток считается от той же строки, поэтому тот же ключ уходит только с теми же байтами тела, и
   * 422 idempotency_key_reused не бывает. extra — что ещё сервер кладёт в отпечаток (у тренировки X-Training-Capabilities):
   * обновлённый клиент с другим списком типов начинает новое намерение.
   */
  async start<T>(owner: string, operation: StartOperation, request: unknown, extra: string, send: (key: string) => Promise<T>): Promise<T> {
    const fingerprint = await sha256(`${operation}\n${extra}\n${JSON.stringify(request)}`);
    const key = this.claim(owner, fingerprint);
    let result: T;
    try {
      result = await send(key);
    } catch (error) {
      // Отказ сервера ключ не занимает (договор), а обрыв мог создать ресурс — оба повторяются с тем же ключом. Сервер
      // запомнил этот ключ с другим запросом — ключ больше не годится, следующее нажатие возьмёт новый.
      if (isApiError(error) && error.code === 'idempotency_key_reused') this.release(owner, fingerprint, key);
      throw error;
    }
    this.release(owner, fingerprint, key);
    return result;
  }

  /** Ключ для этого запроса: прежний, если нажатие повторяет недавнее, иначе новый. Записан до отправки. */
  private claim(owner: string, fingerprint: string): string {
    const now = this.now();
    const stored = this.read(owner);
    const live = stored.entries.filter((entry) => now - entry.at < START_INTENT_TTL_MS && entry.fingerprint !== fingerprint);
    const key = stored.entries.find((entry) => entry.fingerprint === fingerprint && now - entry.at < START_INTENT_TTL_MS)?.key ?? this.uuid();
    this.write({ owner, entries: [...live, { fingerprint, key, at: now }].slice(-MAX_ENTRIES) });
    return key;
  }

  /** Сервер ответил на это нажатие — его ключ больше не нужен. Запись другого нажатия с тем же отпечатком не трогаем. */
  private release(owner: string, fingerprint: string, key: string): void {
    const stored = this.read(owner);
    const entries = stored.entries.filter((entry) => entry.fingerprint !== fingerprint || entry.key !== key);
    if (entries.length !== stored.entries.length) this.write({ owner, entries });
  }

  /** Записи этого человека; чужие, испорченные и недоступные — пусто (в старт это не мешает: ключ будет новый). */
  private read(owner: string): Stored {
    let stored: Stored | undefined;
    try {
      const raw = this.storage().getItem(STORAGE_KEY);
      const parsed = storedSchema.safeParse(raw === null ? undefined : JSON.parse(raw));
      stored = parsed.success ? parsed.data : undefined;
    } catch {
      // Хранилище страницы недоступно или запись не разобрать — остаётся копия вкладки.
      stored = this.memory;
    }
    return stored?.owner === owner ? stored : { owner, entries: [] };
  }

  private write(stored: Stored): void {
    this.memory = stored;
    try {
      if (stored.entries.length) this.storage().setItem(STORAGE_KEY, JSON.stringify(stored));
      else this.storage().removeItem(STORAGE_KEY);
    } catch {
      // Ключ остаётся в памяти вкладки: повтор без перезагрузки всё равно уйдёт с тем же ключом.
    }
  }

  private clear(): void {
    this.memory = undefined;
    try { this.storage().removeItem(STORAGE_KEY); } catch { /* Копия вкладки уже стёрта. */ }
  }

  // Связь со входом — тот же договор, что у хранилищ тренировок, пробников и черновиков эссе (training/session.ts).
  setUnauthorizedHandler(): void {}
  /** 401 оставляет ключи: тот же человек войдёт снова и повторит нажатие. */
  pause(): void {}
  signedIn(userId: string): Promise<void> {
    if (this.read(userId).entries.length === 0) this.clear();
    return Promise.resolve();
  }
  signOut(): Promise<void> {
    this.clear();
    return Promise.resolve();
  }
}

export const startIntents = new StartIntents();
