// Черновик эссе на устройстве (X9): текст пишется сюда сразу после набора, на сервер — с паузой (как эссе пробника).
// На устройстве — только то, чего сервер ещё не принял: принял этот текст — запись стирается (#107, решение Даши
// 14.12.2026: текст эссе — личные данные, копия дошедшего лежала бы до выхода, даже если эссе удалили на другом
// устройстве). Черновик хранит своё время правки и версию текста сервера, поверх которой он набран (base): по ней экран
// узнаёт, что другое устройство успело записать своё (ревью s2b п. 4). Черновики до версий — без base. Признак sent
// («дошло») пишут только прежние выпуски; такие записи стираются при входе.
// Хранилище — localStorage, у каждого эссе свой ключ: общий объект две вкладки читали бы старым, и последняя запись
// стирала бы неотправленный черновик соседней (обзор 10.12.2026). Владелец — в каждой записи, как у тренировок: 401
// черновики оставляет, выход и другой аккаунт стирают (bindTrainingSession), чтение сверяет владельца.
import { z } from 'zod';
import { reportError } from '../errors/report';
import { MAX_BODY } from './rules';
import type { SignOutOptions } from '../unsent';

const PREFIX = 'greprep.essay-draft.';
/**
 * Отметка последнего выхода, общая для вкладок. Вкладка запоминает её при входе и не пишет черновик, если отметка
 * сменилась: иначе на общем компьютере выход в одной вкладке, а вторая при уходе с экрана эссе (keep при размонтировании)
 * вернула бы текст прежнего человека на устройство до следующего входа (обзор 10.12.2026). Как ревизия у тренировок.
 */
const EPOCH_KEY = 'greprep.essay-drafts.epoch';
/** Вкладка вышла сама: до нового входа ни одна запись не совпадёт с отметкой. */
const SIGNED_OUT = Symbol('signed out');
export const draftKey = (id: string) => `${PREFIX}${id}`;
/** Незаконченных эссе больше не бывает; при переполнении уходят самые старые (и отмеченные «дошло» прежними выпусками). */
const KEEP = 10;

/**
 * sending — текст, ушедший на сервер поверх версии base и ещё без ответа, от той же вкладки, что набрала черновик.
 * Ответ потерялся (закрыли вкладку посреди сохранения) — при открытии сервер с этим текстом и версией новее base —
 * своё сохранение, а не другое устройство (внешнее ревью). Отметка соседней вкладки к черновику не относится.
 */
const sendingSchema = z.object({ body: z.string().max(MAX_BODY), base: z.int().nonnegative().optional() });
const draftSchema = z.object({
  body: z.string().max(MAX_BODY), savedAt: z.iso.datetime(), sent: z.boolean(), base: z.int().nonnegative().optional(),
  sending: sendingSchema.optional(),
});
/** tab — вкладка, которая набрала черновик: версию из ответа на своё сохранение она переносит только на свой набор. */
const recordSchema = draftSchema.extend({ owner: z.string(), tab: z.string().optional() });
export type Draft = z.infer<typeof draftSchema>;
type Stored = z.infer<typeof recordSchema>;

export class EssayDrafts {
  /** Эта вкладка (экземпляр хранилища на страницу). */
  private readonly tab = crypto.randomUUID();
  /** Отметка выхода на момент входа этой вкладки; undefined — вкладка ещё не входила (сверять не с чем). */
  private epoch: string | typeof SIGNED_OUT | undefined;

  constructor(private storage: () => Storage = () => localStorage, private report: (error: unknown) => void = reportError) {}

  /**
   * Сбой хранилища — в отчёт только имя ошибки: SyntaxError разбора цитирует начало строки, а это кусок эссе
   * (обзор 10.12.2026; тренировки и пробники так же шлют только имя).
   */
  private failed(error: unknown): void {
    this.report(new Error(`essay draft storage failed: ${error instanceof Error ? error.name : typeof error}`));
  }

  private readEpoch(): string {
    try {
      return this.storage().getItem(EPOCH_KEY) ?? '';
    } catch (error) {
      this.failed(error);
      return '';
    }
  }

  /** Ключи черновиков; хранилище недоступно — пусто (отчёт уже ушёл). */
  private keys(): string[] {
    try {
      const storage = this.storage();
      return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(PREFIX) ?? false);
    } catch (error) {
      this.failed(error);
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
      this.failed(error);
    }
    return undefined;
  }

  /** false — устройство не записало (место кончилось, данные сайта запрещены): текст тогда только на сервере. */
  private write(id: string, record: Stored): boolean {
    try {
      this.storage().setItem(draftKey(id), JSON.stringify(record));
      return true;
    } catch (error) {
      this.failed(error);
      return false;
    }
  }

  private drop(key: string): void {
    try {
      this.storage().removeItem(key);
    } catch (error) {
      this.failed(error);
    }
  }

  get(owner: string, id: string): Draft | undefined {
    const record = this.read(draftKey(id));
    if (record?.owner !== owner) return undefined;
    const { owner: _owner, tab: _tab, ...draft } = record;
    return draft;
  }

  /** Выход в этой или соседней вкладке после входа — запись не ложится (поздний keep экрана прежнего человека). */
  private signedOut(): boolean {
    return this.epoch === SIGNED_OUT || this.epoch !== undefined && this.readEpoch() !== this.epoch;
  }

  save(owner: string, id: string, draft: Draft): boolean {
    if (this.signedOut()) return false;
    // Старая вкладка (без сети, то же эссе), закрывшись позже, не затирает черновик новее своего. Отметки — целые секунды,
    // и у двух вкладок они могут совпасть: тогда другой текст записывается (последняя запись побеждает), а тот же — нет,
    // чтобы не сбросить «дошло».
    const stored = this.get(owner, id);
    if (stored) {
      const storedAt = Date.parse(stored.savedAt);
      const at = Date.parse(draft.savedAt);
      if (storedAt > at || (storedAt === at && stored.body === draft.body)) return true;
    }
    // Отметка «в пути» переживает новый набор той же вкладки: ответ на ушедший текст ещё может не прийти. Набор
    // соседней вкладки её сбрасывает — к её тексту чужое сохранение не относится.
    const sending = this.read(draftKey(id))?.tab === this.tab ? stored?.sending : undefined;
    if (!this.write(id, { owner, tab: this.tab, sending, ...draft })) return false;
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
   * Сервер принял этот текст с этим временем и записал его версией revision. На устройстве лежит он же — запись
   * стирается: копия того, что уже на сервере, не нужна (#107). Новее набранный черновик и другой текст с той же отметкой
   * (вторая вкладка — отметки целые секунды) остаются неотправленными: на сервере их нет (обзор 10.12.2026). Новее
   * набранный этой же вкладкой черновик набран поверх этой версии — она становится его base. Черновик соседней вкладки
   * набран поверх своей версии: поднять его base — значит при открытии молча записать его поверх этого текста вместо
   * выбора версии (внешнее ревью).
   */
  sent(owner: string, id: string, text: Pick<Draft, 'body' | 'savedAt'>, revision: number | undefined): void {
    const record = this.read(draftKey(id));
    if (record?.owner !== owner || this.signedOut()) return;
    const { sending: _sending, ...rest } = record;
    if (record.savedAt === text.savedAt && record.body === text.body) this.drop(draftKey(id));
    else if (!record.sent && record.tab === this.tab) this.write(id, { ...rest, base: revision });
    else if (record.sending?.body === text.body) this.write(id, rest);
  }

  /**
   * Текст уходит на сервер поверх версии base: запомнить его до ответа (sending). Только в черновике этой вкладки: в
   * черновике соседней отметка выдала бы её текст за уже записанный. Нет черновика или вышли — нечего помечать.
   */
  sending(owner: string, id: string, body: string, base: number | undefined): void {
    const record = this.read(draftKey(id));
    if (record?.owner !== owner || record.tab !== this.tab || this.signedOut()) return;
    this.write(id, { ...record, sending: { body, base } });
  }

  /** Неотправленные черновики этого человека: «Выйти» и вход отправляют их сами, без экрана эссе (save.ts, deliverDrafts). */
  unsent(owner: string): { id: string; draft: Draft }[] {
    return this.keys().flatMap((key) => {
      const record = this.read(key);
      if (record?.owner !== owner || record.sent) return [];
      const { owner: _owner, tab: _tab, ...draft } = record;
      return [{ id: key.slice(PREFIX.length), draft }];
    });
  }

  remove(owner: string, id: string): void {
    if (this.get(owner, id)) this.drop(draftKey(id));
  }

  /**
   * Стереть черновик, только если на устройстве всё тот же текст с той же отметкой: отправка вне экрана решает по
   * прочитанному, а соседняя вкладка могла записать новее (внешнее ревью) — его стирать нельзя.
   */
  discard(owner: string, id: string, draft: Pick<Draft, 'body' | 'savedAt'>): void {
    const stored = this.get(owner, id);
    if (stored?.body === draft.body && stored.savedAt === draft.savedAt) this.drop(draftKey(id));
  }

  // Связь со входом — тот же договор, что у хранилищ тренировок и пробников (training/session.ts).
  setUnauthorizedHandler(): void {}
  pause(): void {}
  signedIn(userId: string): Promise<void> {
    this.epoch = this.readEpoch();
    // Чужие черновики и копии, которые прежние выпуски оставляли «дошло» (sent): на сервере они уже есть (#107).
    for (const key of this.keys()) {
      const record = this.read(key);
      if (record?.owner !== userId || record.sent) this.drop(key);
    }
    return Promise.resolve();
  }
  /** «Выйти и сохранить» оставляет неотправленные черновики этого человека: вход другого сотрёт их (signedIn). */
  signOut({ keepUnsent = false }: SignOutOptions = {}): Promise<void> {
    this.epoch = SIGNED_OUT;
    try {
      this.storage().setItem(EPOCH_KEY, crypto.randomUUID());
    } catch (error) {
      this.failed(error);
    }
    for (const key of this.keys()) if (!keepUnsent || this.read(key)?.sent !== false) this.drop(key);
    return Promise.resolve();
  }
}

export const essayDrafts = new EssayDrafts();

/** Текст сервера, с которым сверяется черновик при открытии. Без revision — откаченный сервер (договор, один выпуск). */
export interface ServerText { body: string; savedAt: string; revision?: number }

/** Что показать при открытии и поверх какой версии сервера писать дальше. */
export interface Opened { state: 'server' | 'draft' | 'conflict'; base: number | undefined }

/**
 * Что показать при открытии: 'server' — текст сервера (черновика нет, он тот же или сервер его уже принял и ушёл
 * дальше); 'draft' — черновик устройства (сервер его не видел — сеть, закрыли до отправки); 'conflict' — черновик не
 * дошёл, а другое устройство тем временем записало свою версию: человек выбирает сам (решение Даши 10.12.2026).
 * Сервер новее черновика, но с тем самым текстом, что ушёл с этого устройства без ответа (sending), — это своё
 * сохранение: черновик набран поверх него. Черновик до версий (без base) и сервер без версий (откаченный) сверяются по
 * времени правки, как раньше.
 */
export function openDraft(draft: Draft | undefined, server: ServerText): Opened {
  if (!draft || draft.body === server.body) return { state: 'server', base: server.revision };
  // Черновик до версий новее сервера — пишется поверх нынешней версии сервера: дальше сессия идёт с If-Match, а не
  // безусловно (внешнее ревью).
  if (draft.base === undefined || server.revision === undefined) {
    return Date.parse(draft.savedAt) > Date.parse(server.savedAt) ? { state: 'draft', base: draft.base ?? server.revision } : { state: 'server', base: server.revision };
  }
  if (draft.base >= server.revision) return { state: 'draft', base: draft.base };
  if (draft.sending?.body === server.body && draft.sending.base === draft.base) return { state: 'draft', base: server.revision };
  return draft.sent ? { state: 'server', base: server.revision } : { state: 'conflict', base: draft.base };
}
