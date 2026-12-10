// Черновик эссе на устройстве (X9): текст пишется сюда сразу после набора, на сервер — с паузой (как эссе пробника).
// Сервер оставляет самый поздний текст по savedAt, поэтому черновик хранит своё время правки и признак «дошло».
// Хранилище — localStorage, у каждого эссе свой ключ: общий объект две вкладки читали бы старым, и последняя запись
// стирала бы неотправленный черновик соседней (обзор 10.12.2026). Владелец — в каждой записи, как у тренировок: 401
// черновики оставляет, выход и другой аккаунт стирают (bindTrainingSession), чтение сверяет владельца.
import { z } from 'zod';
import { reportError } from '../errors/report';
import { MAX_BODY } from './rules';

const PREFIX = 'greprep.essay-draft.';
export const draftKey = (id: string) => `${PREFIX}${id}`;
/** Незаконченных эссе больше не бывает; при переполнении уходят отправленные, потом самые старые. */
const KEEP = 10;

const draftSchema = z.object({ body: z.string().max(MAX_BODY), savedAt: z.iso.datetime(), sent: z.boolean() });
const recordSchema = draftSchema.extend({ owner: z.string() });
export type Draft = z.infer<typeof draftSchema>;
type Stored = z.infer<typeof recordSchema>;

export class EssayDrafts {
  constructor(private storage: () => Storage = () => localStorage, private report: (error: unknown) => void = reportError) {}

  /** Ключи черновиков; хранилище недоступно — пусто (отчёт уже ушёл). */
  private keys(): string[] {
    try {
      const storage = this.storage();
      return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(PREFIX) ?? false);
    } catch (error) {
      this.report(error);
      return [];
    }
  }

  /** Запись черновика; нечитаемая — отчёт и undefined (её сотрёт следующий вход или чистка). */
  private read(key: string): Stored | undefined {
    try {
      const raw = this.storage().getItem(key);
      if (raw === null) return undefined;
      const parsed = recordSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
      this.report(new Error('essay draft unreadable'));
    } catch (error) {
      this.report(error);
    }
    return undefined;
  }

  /** false — устройство не записало (место кончилось, данные сайта запрещены): текст тогда только на сервере. */
  private write(id: string, record: Stored): boolean {
    try {
      this.storage().setItem(draftKey(id), JSON.stringify(record));
      return true;
    } catch (error) {
      this.report(error);
      return false;
    }
  }

  private drop(key: string): void {
    try {
      this.storage().removeItem(key);
    } catch (error) {
      this.report(error);
    }
  }

  get(owner: string, id: string): Draft | undefined {
    const record = this.read(draftKey(id));
    if (record?.owner !== owner) return undefined;
    const { owner: _owner, ...draft } = record;
    return draft;
  }

  save(owner: string, id: string, draft: Draft): boolean {
    // Старая вкладка (без сети, то же эссе), закрывшись позже, не затирает черновик новее своего. Отметки — целые секунды,
    // и у двух вкладок они могут совпасть: тогда другой текст записывается (последняя запись побеждает), а тот же — нет,
    // чтобы не сбросить «дошло».
    const stored = this.get(owner, id);
    if (stored) {
      const storedAt = Date.parse(stored.savedAt);
      const at = Date.parse(draft.savedAt);
      if (storedAt > at || (storedAt === at && stored.body === draft.body)) return true;
    }
    if (!this.write(id, { owner, ...draft })) return false;
    // Чужие черновики — от прошлого аккаунта на устройстве; свои сверх десяти — сначала отправленные, потом старые.
    const own: [string, Stored][] = [];
    for (const key of this.keys()) {
      const record = this.read(key);
      if (record?.owner === owner) own.push([key, record]);
      else this.drop(key);
    }
    own.sort(([, a], [, b]) => Number(a.sent) - Number(b.sent) || b.savedAt.localeCompare(a.savedAt));
    for (const [key] of own.slice(KEEP)) this.drop(key);
    return true;
  }

  /**
   * Сервер принял этот текст с этим временем. «Дошло» — только если на устройстве лежит он же: новее набранный черновик
   * и другой текст с той же отметкой (вторая вкладка — отметки целые секунды) остаются неотправленными, иначе чистка
   * сверх десяти могла бы стереть то, чего на сервере нет (обзор 10.12.2026).
   */
  sent(owner: string, id: string, text: Pick<Draft, 'body' | 'savedAt'>): void {
    const draft = this.get(owner, id);
    if (draft?.savedAt === text.savedAt && draft.body === text.body) this.write(id, { owner, ...draft, sent: true });
  }

  remove(owner: string, id: string): void {
    if (this.get(owner, id)) this.drop(draftKey(id));
  }

  // Связь со входом — тот же договор, что у хранилищ тренировок и пробников (training/session.ts).
  setUnauthorizedHandler(): void {}
  pause(): void {}
  signedIn(userId: string): Promise<void> {
    for (const key of this.keys()) if (this.read(key)?.owner !== userId) this.drop(key);
    return Promise.resolve();
  }
  signOut(): Promise<void> {
    for (const key of this.keys()) this.drop(key);
    return Promise.resolve();
  }
}

export const essayDrafts = new EssayDrafts();
