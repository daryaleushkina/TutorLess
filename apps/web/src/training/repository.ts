import { ApiError, getTraining, getTrainingOptions, startTraining, submitTrainingAnswers, finishTraining, reportQuestion, schemas, type Exam, type GivenAnswer, type QuestionReport, type TrainingRequest, type TrainingSession } from '@greprep/api-client';
import { reportError } from '../errors/report';
import { deviceStartedAt, type ReportDraft, pendingReportSchema, storedTraining, type StoredTraining } from './model';
import { TrainingRules } from './rules';
import { TrainingStore, TrainingOwnerChangedError, TrainingStorageBlockedError, type TrainingOwner, TrainingMissingError } from './store';
import { answerFormat } from './answerFormats';
import { draftStamp, type LeavingDraft } from './leavingDraftStore';
import { SUPPORTED_TYPES, TRAINING_HEADERS } from './capabilities';
import { startIntents, type StartIntents } from '../startIntents';
import { NOTHING_UNSENT, type SignOutOptions, type Unsent } from '../unsent';

export { SUPPORTED_TYPES } from './capabilities';
const PERMANENT = new Set([400, 404, 409, 410, 422]);
// Повтор очереди после сбоя сервера (5xx, ответ не по договору): 2 с, 4 с, 8 с… не реже раза в минуту, как у пробника.
// Без сети таймера нет — круг запускают событие online и возврат на вкладку.
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** Запланировать run через ms; возвращает отмену. */
export type TrainingLater = (run: () => void, ms: number) => () => void;
const LATER: TrainingLater = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); };
/** Итог круга отправки: всё дошло; что-то отложено сбоем сервера; круг прерван (нет сети, 401, смена владельца). */
type Round = 'done' | 'later' | 'stop';
/** Замок «тренировка открыта на экране» — общий у вкладок, уборка его видит (hold, openIds). */
const OPEN_LOCK_PREFIX = 'greprep-training-open:';
export const SYNC_LOCK = 'greprep-training-sync';
/** Тренировки нет на устройстве, а взять её с сервера не дала сеть. */
export class TrainingOfflineError extends Error {
  constructor() { super('training is not on this device and the network is unavailable'); this.name = 'TrainingOfflineError'; }
}
interface TrainingApi {
  options: typeof getTrainingOptions;
  start: typeof startTraining;
  get: typeof getTraining;
  answers: typeof submitTrainingAnswers;
  finish: typeof finishTraining;
  report: typeof reportQuestion;
}
const TRAINING_API: TrainingApi = {
  options: getTrainingOptions, start: startTraining, get: getTraining,
  // Пачка ограничена договором (50 ответов, по три id до 16 знаков): keepalive переживает перезагрузку в WebKit.
  // Неотправленное остаётся на диске; повтор того же ответа после открытия подтверждается сервером идемпотентно.
  answers: (id, answers, options) => submitTrainingAnswers(id, answers, { ...options, keepalive: true }),
  finish: (id, finish, options) => finishTraining(id, finish, { ...options, keepalive: true }),
  report: (id, report, options) => reportQuestion(id, report, { ...options, keepalive: true }),
};

/**
 * Смысл ответа без времени: выбор (порядок вариантов не важен), число или дробь, предложение, «Не знаю», отметка.
 * Сравнивать записи целиком нельзя: сервер отдаёт answeredAt в RFC3339 без миллисекунд, а устройство хранит их.
 */
const answerMeaning = (answer: GivenAnswer) => JSON.stringify([[...answer.optionIds].sort(), answer.numericAnswer?.number ?? null,
  answer.numericAnswer?.numerator ?? null, answer.numericAnswer?.denominator ?? null, answer.sentenceId ?? null, answer.dontKnow, answer.flagged]);
/** Время ответа с точностью, с какой его отдаёт сервер, — до целых секунд. */
const answerSecond = (answer: GivenAnswer) => Math.floor(Date.parse(answer.answeredAt) / 1000);
/** То, что меняет человек на экране: позиция, ответы и черновики. Очередь и отметки отправки меняет фоновая синхронизация. */
const personalState = (training: StoredTraining) =>
  JSON.stringify([training.position, training.practiceReturnPosition ?? null, training.answers, training.drafts ?? {}]);

/**
 * Слияние для reconcile (#50). Позиция переходит к первому вопросу без ответа, только если сервер принёс ответы,
 * которых здесь не было, и человек не трогал копию, пока шёл запрос (settled): обычное продолжение на этом же устройстве
 * открывается там, где его оставили. Ответ сервера, который заменил свой, уносит и свой черновик с отметкой правки: в
 * «Проверке» черновик главнее ответа при показе вопроса, а старая отметка не должна спорить с ответом другого
 * устройства. Сервер не принёс ничего нового — копия возвращается как есть, без записи.
 */
function mergeServerAnswers(local: StoredTraining, server: StoredTraining, before: StoredTraining, editing: boolean, now: number): StoredTraining {
  // Ввод, ещё не сохранённый в хранилище (первые мгновения набора числа), держит синхронизацию — он тоже правка.
  const settled = !editing && personalState(local) === personalState(before);
  // Сервер рассудил только то, что ушло к нему до запроса и с тех пор не менялось: ответ, отправленный, пока шёл запрос,
  // в его снимок мог не попасть.
  const judged = (key: string) => !local.unsent.includes(Number(key)) && !before.unsent.includes(Number(key))
    && JSON.stringify(before.answers[key]) === JSON.stringify(local.answers[key]);
  const answers = { ...local.answers };
  const drafts = { ...local.drafts };
  const editedAt = { ...local.editedAt };
  const taken = new Set<number>();
  let brought = false;
  for (const remote of Object.values(server.answers)) {
    const key = String(remote.position);
    const own = answers[key];
    // Тот же ответ уже на сервере: здесь ничего не меняем. В «Практике» его не отправляем снова — сервер хранит первый.
    // «Проверка» хранит последнюю версию по времени: свою в ту же секунду или позже отправляем снова (сервер перепишет
    // время), иначе более ранний ответ другого устройства мог бы её обойти.
    if (own && answerMeaning(own) === answerMeaning(remote)) {
      if (local.session.mode !== 'check' || answerSecond(own) < answerSecond(remote)) taken.add(remote.position);
      continue;
    }
    // «Проверка»: сервер хранит более поздний ответ, сравнивая время целиком, а отдаёт его до секунды. Свой ответ, которого
    // сервер ещё не рассудил, в ту же секунду или позже остаётся: дойдёт — рассудит сервер, а следующая сверка возьмёт
    // его решение. Если сервер его уже рассудил, итог за сервером, даже если часы устройства спешили (время он
    // ограничивает своим).
    if (own && local.session.mode === 'check' && !judged(key) && answerSecond(own) >= answerSecond(remote)) continue;
    taken.add(remote.position);
    answers[key] = remote;
    delete drafts[key];
    delete editedAt[key];
    brought = true;
  }
  const unsent = local.unsent.filter((item) => !taken.has(item));
  if (!brought) return unsent.length === local.unsent.length ? local : { ...local, unsent };
  const next = local.session.items.findIndex((item) => !answers[String(item.position)]);
  const position = settled ? (next === -1 ? local.session.items.length - 1 : next) : local.position;
  // Открыли сейчас — уборка не удалит её раньше первого ответа здесь (как после load).
  const merged: StoredTraining = { ...local, answers, unsent, position, openedAtMillis: now };
  if (local.drafts) merged.drafts = drafts;
  if (local.editedAt) merged.editedAt = editedAt;
  // Возврат «Практики» к прошлому вопросу относится к прежней позиции.
  if (position !== local.position) delete merged.practiceReturnPosition;
  return merged;
}

/** Одна отправка на все вкладки. Под замком данные перечитываются из IndexedDB, поэтому второй круг не дублирует первый. */
export class TrainingRepository {
  private owner: TrainingOwner | undefined;
  private userId: string | undefined;
  private authenticated = false;
  private initializing: Promise<void> | undefined;
  private authChanges = Promise.resolve();
  private status: 'loading' | 'ready' | 'unavailable' | 'blocked' = 'loading';
  private listeners = new Set<() => void>();
  private activeKnown = false;
  private activeId: string | undefined;
  private generation = 0;
  private running: Promise<void> | undefined;
  private again = false;
  private retry: (() => void) | undefined;
  private failures = 0;
  private refreshing = false;
  private refreshAgain = false;
  /** Обработчик сессии: false — 401 оказался поздним ответом старого входа или повтором, паузы не нужно. */
  private unauthorized: (error: ApiError) => boolean | void = () => {};
  private edits = new Map<string, number>();

  // Позднее чтение часов сохраняет единое время репозитория и экрана при подмене часов в проверках.
  constructor(readonly store = new TrainingStore(), private api: TrainingApi = TRAINING_API, private report = reportError,
    private now: () => number = () => Date.now(), private locks: LockManager | null | undefined = globalThis.navigator?.locks,
    private intents: StartIntents = startIntents, private later: TrainingLater = LATER) {
    store.subscribe((change) => {
      if (change.kind === 'owner' || change.kind === 'training' && change.activeChanged) this.activeKnown = false;
      if (change.remote) this.refreshOwner();
    });
  }

  retryStorage = (): void => { if (this.userId) void this.signedIn(this.userId); };
  storageStatus = () => this.status;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private setStatus(status: typeof this.status) {
    if (status === this.status) return;
    this.status = status;
    for (const listener of this.listeners) listener();
  }

  /**
   * Сигналы другой вкладки перечитывают владельца по очереди, и последнее чтение начинается после последнего сигнала.
   * Иначе чтения шли бы наперегонки: чтение по раннему сигналу (выход) видело бы «никого», отвечало раньше чтения по
   * следующему (вход тем же аккаунтом), меняло поколение — и верный ответ отбрасывался бы как устаревший. Вкладка
   * осталась бы без владельца, пока не придёт ещё один сигнал.
   */
  private refreshOwner(): void {
    if (this.refreshing) { this.refreshAgain = true; return; }
    this.refreshing = true;
    void (async () => {
      try {
        do { this.refreshAgain = false; await this.readOwner(); } while (this.refreshAgain);
      } catch (error: unknown) { this.storageFailed(error); }
      finally { this.refreshing = false; }
    })();
  }

  private async readOwner() {
    const generation = this.generation;
    const current = await this.store.currentOwner();
    if (generation !== this.generation || !this.userId) return;
    if (current?.userId === this.userId) {
      if (this.owner?.revision === current.revision) return;
      this.generation++; this.owner = current; this.activeKnown = false;
      this.setStatus(this.authenticated ? 'ready' : 'loading');
      if (this.authenticated) this.requestSync();
    } else {
      this.generation++; this.owner = undefined; this.activeKnown = false; this.setStatus('loading');
    }
  }

  setUnauthorizedHandler(handler: (error: ApiError) => boolean | void) { this.unauthorized = handler; }

  /** Фоновый круг не заканчивает сессию раньше записи уже принятых нажатий. Другие сессии отправляются. */
  holdSync(id: string): () => void {
    this.edits.set(id, (this.edits.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const pending = this.edits.get(id)! - 1;
      if (pending) this.edits.set(id, pending);
      else { this.edits.delete(id); this.requestSync(); }
    };
  }

  signedIn(userId: string): Promise<void> {
    const generation = ++this.generation;
    this.userId = userId;
    this.authenticated = false;
    this.owner = undefined; this.activeKnown = false; this.setStatus('loading');
    this.initializing = this.authChanges.then(async () => {
      if (generation !== this.generation) return;
      try {
        const owner = await this.store.signIn(userId);
        if (generation !== this.generation) return;
        this.owner = owner;
        await this.restoreLeavingDrafts(owner);
        if (generation !== this.generation) return;
        this.authenticated = true; this.setStatus('ready'); this.requestSync();
      } catch (error) { if (generation === this.generation) this.storageFailed(error); }
    });
    this.authChanges = this.initializing;
    return this.initializing;
  }

  journalReporter(): (error: unknown) => void {
    let reported = false;
    return (error) => { if (!reported) { reported = true; this.reportStorage(error); } };
  }

  checkpointDraft(id: string, draft: LeavingDraft, owner: TrainingOwner | null = this.owner ?? null, report = (error: unknown) => this.reportStorage(error)): void {
    if (!this.draftOwner(owner) || !owner) throw new TrainingOwnerChangedError();
    try { this.store.leavingDrafts.put(owner, id, draft); }
    catch (error) { report(error); }
  }
  clearCheckpoint(id: string, draft: LeavingDraft, owner: TrainingOwner | null = this.owner ?? null, report = (error: unknown) => this.reportStorage(error)): void {
    if (!this.draftOwner(owner) || !owner) return;
    try { this.store.leavingDrafts.remove(owner, id, draft); }
    catch (error) {
      // Ответ уже в IndexedDB; отказ очистки страховочного журнала не отменяет сохранение.
      report(error);
    }
  }
  private async restoreLeavingDrafts(owner: TrainingOwner): Promise<void> {
    let checkpoints: { id: string; draft: LeavingDraft }[];
    try { checkpoints = this.store.leavingDrafts.take(owner); }
    catch (error) {
      // При запрете localStorage IndexedDB остаётся основным хранилищем; журнал не мог сохраниться.
      this.reportStorage(error); return;
    }
    for (const { id, draft } of checkpoints) {
      const training = await this.store.get(owner, id);
      if (training && !training.finish && training.session.items[draft.position]) {
        await this.store.update(owner, id, (t) => {
          if (t.finish || t.session.mode === 'practice' && t.answers[String(draft.position)]) return t;
          // Сверяем внутри транзакции: другая вкладка могла записать ответ уже после чтения журнала.
          const fresh = t.editedAt?.[String(draft.position)] ?? (t.answers[String(draft.position)] ? Date.parse(t.answers[String(draft.position)]!.answeredAt) : undefined);
          if (fresh !== undefined && fresh >= draft.savedAt) return t;
          // Из журнала берём метаданные; поля ответа заново собирает кодек, чтобы старое число не пережило неполный ввод.
          const answer = t.session.mode === 'check' && draft.answer ? {
            position: draft.position, dontKnow: false, flagged: draft.answer.flagged,
            answeredAt: draft.answer.answeredAt, elapsedMs: draft.answer.elapsedMs,
            ...(answerFormat(t.session.items[draft.position]!.question)?.encode(t.session.items[draft.position]!.question, draft.ids) ?? { optionIds: [] }),
          } : undefined;
          return { ...t, drafts: { ...t.drafts, [draft.position]: draft.ids }, editedAt: { ...t.editedAt, [draft.position]: draft.savedAt },
            ...(answer && { answers: { ...t.answers, [draft.position]: answer }, unsent: [...new Set([...t.unsent, draft.position])] }),
          };
        });
      }
      this.clearCheckpoint(id, draft, owner);
    }
  }

  /** 401 оставляет владельца и его очередь на диске до следующего входа. */
  pause(): void { this.generation++; this.authenticated = false; this.setStatus('loading'); this.planRetry('stop'); }

  /** Выход стирает устройство; «Выйти и сохранить» оставляет неотправленное до следующего входа того же человека. */
  async signOut({ keepUnsent = false }: SignOutOptions = {}): Promise<void> {
    const userId = this.userId;
    this.pause();
    // Журнал ухода — тоже неотправленное: вход того же человека перенесёт его в IndexedDB и отправит.
    if (!keepUnsent) try { this.store.leavingDrafts.clear(); } catch (error) { this.reportStorage(error); }
    this.userId = undefined; this.owner = undefined; this.activeKnown = false;
    const cleared = this.authChanges.then(async () => {
      try {
        // И сохранённое другой вкладкой: «удалить» стирает его, «сохранить» для него — пустая операция.
        const found = userId ? await this.store.ownerOf(userId) : undefined;
        if (found) await (keepUnsent ? this.store.keepUnsent(found.owner) : this.store.signOut(found.owner));
      } catch (error) { this.reportStorage(error); }
    });
    this.authChanges = cleared;
    await cleared;
  }

  private current() { return this.authenticated ? this.owner : undefined; }
  private isCurrent(owner: TrainingOwner, generation: number) { return this.current() === owner && this.generation === generation; }

  // Занятия «Учить слова» (learn/repository.ts) живут в той же базе у того же владельца: вход, выход, 401 и сбой
  // хранилища — общие, поэтому слова берут их отсюда, а не повторяют.
  /** Владелец после подтверждённого входа: только ему уходит очередь. */
  activeOwner(): TrainingOwner | undefined { return this.current(); }
  /** Поколение владельца: меняется со входом, выходом и 401 — ответ старого поколения отбрасывается. */
  ownerGeneration(): number { return this.generation; }
  /** Ждёт, пока вход прочитает владельца из IndexedDB. */
  async whenReady(): Promise<void> { if (this.status === 'loading') await this.initializing; }
  /** Отказ API занятий словами: 401 — пауза и вход заново, сбой сервера и ответ не по договору — в отчёт. */
  apiFailed(error: unknown, label: string): void { this.handle(error, label); }
  /** Сбой IndexedDB занятий словами — та же база: то же состояние хранилища, отчёт без содержимого. */
  wordStorageFailed(error: unknown): void { this.storageFailed(error, false, 'words'); }

  async options(exam: Exam, signal?: AbortSignal) {
    const generation = this.generation;
    try { return await this.api.options({ exam, types: SUPPORTED_TYPES }, { signal }); }
    catch (error) { if (generation === this.generation) this.handle(error); throw error; }
  }

  async start(request: TrainingRequest): Promise<string> {
    if (this.status === 'loading') await this.initializing;
    const owner = this.current();
    const generation = this.generation;
    if (!owner) throw new Error('training start without session');
    let saving = false;
    try {
      // Повтор нажатия после обрыва — с тем же Idempotency-Key: сервер отдаст уже начатую сессию (startIntents.ts). Ключ
      // освобождается, когда сессия на устройстве. Повтор может вернуть ту, что уже лежит здесь (её открыли из истории
      // и отвечали), — add её не затирает: ответы, очередь и таймер остаются, открывается она.
      const training = await this.intents.start(owner.userId, 'training', request, TRAINING_HEADERS['X-Training-Capabilities'], async (key) => {
        const session = await this.api.start(request, { headers: { 'Idempotency-Key': key } });
        if (!this.isCurrent(owner, generation)) throw new Error('training session changed during start');
        saving = true;
        // Начало — с получения ответа, а не по serverNow: вопросов человек ещё не видел, и повтор старта, отдавший созданное
        // минуту назад, не съедает время «Проверки».
        const stored = await this.store.add(owner, storedTraining(session, this.now()));
        if (!stored) throw new Error('training owner changed during start');
        // Уборка — до освобождения ключа: её сбой роняет старт, и повтор должен получить эту же сессию, а не новую.
        await this.store.prune(owner, await this.openIds());
        return stored;
      });
      // Сервер принял старт — «последний набор» главной уже другой (внешнее ревью 10.12.2026): то же событие, что у очереди.
      this.store.announce({ kind: 'synced' });
      return training.session.id;
    } catch (error) { if (generation === this.generation) { if (saving) this.storageFailed(error); else this.handle(error); } throw error; }
  }

  /**
   * Владелец данных этого человека на устройстве — и пока вход читает IndexedDB, и после сбоя хранилища (статус
   * «недоступно»): подсчёт неотправленного не должен ответить «ничего», не заглянув в базу (обзор 11.12.2026).
   */
  async deviceOwner(): Promise<{ owner: TrainingOwner; kept: boolean } | undefined> {
    if (this.status === 'loading') await this.initializing;
    // Каждый раз из базы, а не из памяти вкладки: «Выйти и сохранить» в соседней вкладке могло пометить владельца, а сигнал
    // об этом ещё не дошёл. kept — сохранённое тоже этого человека, и «удалить» здесь должно его видеть.
    const found = this.userId ? await this.store.ownerOf(this.userId) : undefined;
    return found && { owner: found.owner, kept: found.signedOut };
  }

  /**
   * Ответы, концы и сообщения об ошибке, которых сервер ещё не получил: «Выйти» сначала отправляет их (unsent.ts). Не
   * прочиталось — ошибка, а не ноль: молчаливый выход стёр бы то, чего не видно.
   */
  async unsent(): Promise<Unsent> {
    const device = await this.deviceOwner();
    if (!device) return NOTHING_UNSENT;
    const { owner, kept } = device;
    // Журнал ухода — ответ, который IndexedDB ещё не приняла: сначала в базу, иначе его не видят ни подсчёт, ни «сохранить».
    // У сохранённого журнал ждёт входа (ревизия та же), писать в помеченную базу нельзя.
    if (!kept) await this.restoreLeavingDrafts(owner);
    const [trainings, reports] = await Promise.all([this.store.list(owner, kept), this.store.reports(owner, kept)]);
    return { ...NOTHING_UNSENT, answers: trainings.reduce((sum, t) => sum + t.unsent.length, 0),
      results: trainings.filter((t) => t.finish && !t.finishSent).length, reports: reports.length };
  }

  async list(): Promise<StoredTraining[]> {
    try { return this.owner && this.status !== 'unavailable' ? await this.store.list(this.owner) : []; }
    catch (error) { this.storageFailed(error); return []; }
  }
  async get(id: string): Promise<StoredTraining | undefined> {
    try { return this.owner && this.status !== 'unavailable' ? await this.store.get(this.owner, id) : undefined; }
    catch (error) { this.storageFailed(error); return undefined; }
  }
  /**
   * Тренировки нет на устройстве: она старая, с другого устройства или из другой оболочки (мини-апп и сайт хранят
   * своё). Строка истории «Прогресса» всё равно открывает её — сессия с ответами, уже дошедшими до сервера,
   * читается по id и сохраняется как начатая здесь. Не прореживаем сразу: иначе старая законченная тут же
   * удалилась бы; лишнее уберёт prune при следующем старте. Чужая или удалённая (404, 409) — undefined. Без
   * сети — TrainingOfflineError, сбой сервера или ответ не по договору — та же ошибка API: экран скажет «нет
   * сети» или «не получилось» с повтором, а не ложное «тренировки нет».
   */
  async load(id: string): Promise<StoredTraining | undefined> {
    if (this.status === 'loading') await this.initializing;
    const fetched = await this.fetchSession(id);
    if (!fetched) return undefined;
    const { owner, session } = fetched;
    // Незаконченная — начало по часам этого устройства (поправка serverNow): по нему идёт таймер «Проверки». Законченная —
    // по часам сервера, как и её конец: иначе длительность смешала бы двое часов.
    const loaded = storedTraining(session, session.finishedAt ? Date.parse(session.startedAt) : deviceStartedAt(session, this.now()));
    // Продолжение — с первого вопроса без ответа, как на устройстве, где на них отвечали.
    const next = session.items.findIndex((item) => !item.answer);
    const stored = { ...loaded, position: next === -1 ? session.items.length - 1 : next, openedAtMillis: this.now() };
    // Пока шёл запрос, тренировка могла появиться на устройстве (соседняя вкладка): её локальные ответы главнее.
    try { return await this.store.add(owner, stored); }
    catch (error) { this.storageFailed(error); return undefined; }
  }

  /**
   * Разбор нужен законченной, а копия на устройстве не закончена: тренировку могли продолжить и закончить на
   * другом устройстве из истории. Сервер говорит «закончена» — берём его ответы и конец; неотправленное здесь
   * он уже не примет (409 training_finished). Не закончена и там — undefined, остаётся своя копия.
   */
  async refresh(id: string): Promise<StoredTraining | undefined> {
    const fetched = await this.fetchSession(id);
    if (!fetched?.session.finishedAt) return undefined;
    const server = storedTraining(fetched.session, Date.parse(fetched.session.startedAt));
    let result: StoredTraining | undefined;
    try {
      // Начало и конец — по одним часам, серверным: иначе длительность смешала бы часы устройства и сервера.
      await this.store.update(fetched.owner, id, (t) => (result = t.finish ? t : server));
    } catch (error) { this.storageFailed(error); return undefined; }
    return result;
  }

  /**
   * #50: незаконченную копию на устройстве открыли снова, а тренировку могли продолжить на другом устройстве из
   * истории. Один раз при открытии с сетью (экран сессии) ответы сервера сливаются с копией в одной транзакции:
   * - неотправленное здесь (unsent) остаётся, если сервер на эту позицию не ответил;
   * - где ответ есть на сервере, в «Практике» побеждает он: сервер хранит первый ответ (keep_first), и наш другой
   *   ответ он уже не примет; в «Проверке» — более поздний по answeredAt, как решает сервер;
   * - позиция — первый вопрос без ответа, если сервер принёс новые ответы и копию не меняли, пока шёл запрос: иначе
   *   человек уже отвечает здесь, и экран не должен прыгнуть с открытого разбора; ничего нового — копия как была;
   * - сервер говорит «закончена» — как refresh: его конец и ответы.
   * Фоновая сверка ничего не бросает: тренировки нет на устройстве или она закончена здесь, нет сети, 404/409 или
   * сбой сервера (он уже в отчёте fetchSession) — undefined, копия остаётся как была.
   */
  async reconcile(id: string): Promise<StoredTraining | undefined> {
    const before = await this.get(id);
    if (!before || before.finish) return undefined;
    let fetched: Awaited<ReturnType<typeof this.fetchSession>>;
    // Отказы уже обработаны в fetchSession: 401 — выход на вход, сбой сервера и ответ не по договору — в отчёте; без
    // сети сверка просто не нужна — копия работает сама, ответы уйдут очередью.
    try { fetched = await this.fetchSession(id); } catch { return undefined; }
    if (!fetched) return undefined;
    const { owner, session } = fetched;
    const server = storedTraining(session, Date.parse(session.startedAt));
    const now = this.now();
    let result: StoredTraining | undefined;
    try {
      await this.store.update(owner, id, (t) => (result = t.finish ? t : session.finishedAt ? server
        : mergeServerAnswers(t, server, before, this.edits.has(id), now)));
    } catch (error) { this.storageFailed(error); return undefined; }
    return result;
  }

  /** Сессия с сервера для своего владельца. 404 и 409 — undefined; без сети — TrainingOfflineError; остальное — ошибка API с отчётом. */
  private async fetchSession(id: string): Promise<{ owner: TrainingOwner; session: TrainingSession } | undefined> {
    const owner = this.current();
    const generation = this.generation;
    if (!owner || this.status !== 'ready') return undefined;
    let session: TrainingSession;
    try { session = await this.api.get(id); }
    catch (error) {
      if (error instanceof ApiError && error.kind === 'network') throw new TrainingOfflineError();
      if (error instanceof ApiError && PERMANENT.has(error.status)) return undefined;
      if (generation === this.generation) this.handle(error);
      throw error;
    }
    return this.isCurrent(owner, generation) ? { owner, session } : undefined;
  }
  async active(): Promise<StoredTraining | undefined> {
    if (this.activeKnown) {
      if (!this.activeId) return undefined;
      const current = await this.get(this.activeId);
      if (current && !current.finish && TrainingRules.remainingSeconds(current, this.now()) !== 0) return current;
    }
    const active = (await this.list()).filter((t) => !t.finish && TrainingRules.remainingSeconds(t, this.now()) !== 0)
      .sort((a, b) => b.startedAtMillis - a.startedAtMillis)[0];
    this.activeId = active?.session.id; this.activeKnown = true;
    return active;
  }

  async answer(id: string, answer: GivenAnswer, draft?: string[], savedAt = draftStamp()): Promise<void> {
    const checked = schemas.GivenAnswer.parse(answer);
    await this.edit(id, (t) => t.finish || checked.position >= t.session.items.length || (t.editedAt?.[String(checked.position)] ?? 0) > savedAt ? t : {
      ...t, editedAt: { ...t.editedAt, [checked.position]: savedAt }, ...(draft && t.session.mode === 'check' && { drafts: { ...t.drafts, [checked.position]: draft } }), answers: { ...t.answers, [checked.position]: checked }, unsent: [...new Set([...t.unsent, checked.position])],
    });
    this.requestSync();
  }

  async draft(id: string, position: number, selection: string[], savedAt = draftStamp()): Promise<void> {
    await this.edit(id, (t) => t.finish || t.session.mode !== 'practice' || t.answers[String(position)] || !t.session.items[position] || (t.editedAt?.[String(position)] ?? 0) > savedAt ? t :
      { ...t, drafts: { ...t.drafts, [position]: selection }, editedAt: { ...t.editedAt, [position]: savedAt } });
  }

  async moveTo(id: string, position: number, practiceReturnPosition?: number): Promise<void> {
    await this.edit(id, (t) => position >= 0 && position < t.session.items.length ? { ...t, position, practiceReturnPosition } : t);
  }

  async acknowledgeTimeout(id: string): Promise<void> {
    await this.edit(id, (t) => t.finish?.timedOut ? { ...t, timeoutSeen: true } : t);
  }

  async finish(id: string, timedOut: boolean): Promise<void> {
    const now = this.now();
    await this.edit(id, (t) => {
      if (t.finish) return t;
      const expired = timedOut || TrainingRules.remainingSeconds(t, now) === 0;
      const end = expired ? t.startedAtMillis + (t.session.timeLimitSeconds ?? 0) * 1000 : now;
      return { ...t, finish: { finishedAt: new Date(end).toISOString(), timedOut: expired } };
    });
    this.requestSync();
  }

  private async edit(id: string, change: (t: StoredTraining) => StoredTraining) {
    const owner = this.owner;
    try {
      if (owner && await this.store.update(owner, id, change)) return;
      // Владельца нет или он сменился, пока шла запись (другая вкладка вышла и вошла): база исправна, а сигнал смены
      // перечитает владельца. Пометка «хранилище недоступно» пережила бы это перечитывание — экран ошибки и пустые
      // чтения до перезагрузки. Сбой хранилища — только запись, не легшая у текущего владельца.
      if (!owner || owner !== this.owner || !await this.store.owns(owner)) throw new TrainingOwnerChangedError();
      // Записи нет — её убрала уборка (соседняя вкладка, обзор 10.12.2026): это «тренировки нет на устройстве», а не
      // сбой хранилища, который выключил бы все тренировки до перезагрузки.
      if (!await this.store.get(owner, id)) { this.report(new Error('training record missing on write')); throw new TrainingMissingError(); }
      throw new Error('training write not saved: owner or record changed');
    } catch (error) {
      if (!(error instanceof TrainingOwnerChangedError || error instanceof TrainingMissingError)) this.storageFailed(error);
      throw error;
    }
  }

  /**
   * Экран держит тренировку открытой (Web Lock на время показа): уборка в этой и соседних вкладках её не стирает
   * (обзор 10.12.2026: новая тренировка во вкладке Б стирала открытую во вкладке А, ответ А пропадал). Возвращает «отпустить».
   */
  hold(id: string): () => void {
    if (!this.locks) return () => {};
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Необязательный фон: без замка уборка просто не узнает об открытом экране — так было и раньше.
    void this.locks.request(`${OPEN_LOCK_PREFIX}${id}`, { mode: 'shared' }, () => held).catch(() => {});
    return release;
  }

  /** Тренировки, открытые на экранах этой и соседних вкладок. */
  private async openIds(): Promise<ReadonlySet<string>> {
    if (!this.locks) return new Set();
    const state = await this.locks.query();
    return new Set([...state.held ?? [], ...state.pending ?? []].map((lock) => lock.name ?? '')
      .filter((name) => name.startsWith(OPEN_LOCK_PREFIX)).map((name) => name.slice(OPEN_LOCK_PREFIX.length)));
  }

  // Форма помнит ревизию: старое действие после повторного входа не трогает новый черновик.
  reportOwner = (): TrainingOwner | null => this.owner ?? null;

  private draftOwner(owner: TrainingOwner | null) {
    return owner && this.owner?.userId === owner.userId && this.owner.revision === owner.revision;
  }

  reportDraft(id: string, position: number, draft?: ReportDraft, owner: TrainingOwner | null = this.owner ?? null): boolean {
    return Boolean(this.draftOwner(owner) && owner && this.store.reportDrafts.put(owner.userId, id, position, draft));
  }

  getReportDraft(id: string, position: number): ReportDraft | undefined {
    return this.owner ? this.store.reportDrafts.get(this.owner.userId, id, position) : undefined;
  }

  discardReportDraft(id: string, position: number, owner: TrainingOwner | null = this.owner ?? null): void {
    if (this.draftOwner(owner) && owner) this.store.reportDrafts.put(owner.userId, id, position);
  }

  async recordReport(questionId: string, report: QuestionReport, owner: TrainingOwner | null = this.owner ?? null): Promise<void> {
    const pending = pendingReportSchema.parse({ id: crypto.randomUUID(), questionId, report });
    if (!owner) throw new TrainingOwnerChangedError();
    let saved: boolean;
    try { saved = await this.store.putReport(owner, pending); }
    catch (error) { this.storageFailed(error, true); throw error; }
    if (!saved) throw new TrainingOwnerChangedError();
    this.requestSync();
  }

  requestSync = (): void => { void this.sync().catch((error: unknown) => this.storageFailed(error)); };

  sync(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.again = false;
    this.running = this.runSync().finally(() => {
      this.running = undefined;
      // Между возвратом обработчика и освобождением Web Lock мог появиться ещё один ответ.
      if (this.again) this.requestSync();
    });
    return this.running;
  }

  private async runSync() {
    if (!this.current()) return;
    if (!this.locks) { this.report(new Error('training sync unavailable: Web Locks missing')); return; }
    let round: Round = 'done';
    await this.locks.request(SYNC_LOCK, async () => {
      do { this.again = false; round = await this.syncOnce(); } while (this.again);
    });
    this.planRetry(round);
  }

  /**
   * Сбой сервера откладывает очередь — следующий круг сам, с нарастающей задержкой: иначе ответы ждали бы события
   * online или возврата на вкладку, а итог показывал бы «Отправляем…». Новый круг отменяет прежний повтор; всё
   * дошло, нет сети, 401 или выход — повтора нет, а задержка снова с начала.
   */
  private planRetry(round: Round) {
    this.retry?.();
    this.retry = undefined;
    if (round !== 'later') { this.failures = 0; return; }
    const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.failures);
    this.failures++;
    this.retry = this.later(() => { this.retry = undefined; this.requestSync(); }, delay);
  }

  private async syncOnce(): Promise<Round> {
    const owner = this.current();
    const generation = this.generation;
    if (!owner) return 'stop';
    // Сервер принял хоть что-то за круг — одно событие «synced» в конце, даже если круг прервался (stop, смена владельца).
    let accepted = false;
    try { return await this.syncRound(owner, generation, () => { accepted = true; }); }
    finally { if (accepted && this.isCurrent(owner, generation)) this.store.announce({ kind: 'synced' }); }
  }

  private async syncRound(owner: TrainingOwner, generation: number, accept: () => void): Promise<Round> {
    let round: Round = 'done';
    const all = (await this.store.list(owner)).sort((a, b) => a.startedAtMillis - b.startedAtMillis);
    for (let training of all) {
      if (!this.isCurrent(owner, generation)) return 'stop';
      if (this.edits.has(training.session.id)) continue;
      if (!training.finish && TrainingRules.remainingSeconds(training, this.now()) === 0) {
        const end = training.startedAtMillis + (training.session.timeLimitSeconds ?? 0) * 1000;
        await this.store.update(owner, training.session.id, (t) => t.finish ? t : { ...t, finish: { finishedAt: new Date(end).toISOString(), timedOut: true } });
        const fresh = await this.store.get(owner, training.session.id);
        if (!fresh) continue;
        training = fresh;
      }
      const id = training.session.id;
      if (training.unsent.length > 0) {
        const sent = Object.values(training.answers).filter((answer) => training.unsent.includes(answer.position)).sort((a, b) => a.position - b.position);
        const acknowledge = async (answers: GivenAnswer[]) => {
          accept();
          // Новый выбор во время запроса не подтверждён этим запросом и остаётся в очереди.
          await this.store.update(owner, id, (t) => ({ ...t, unsent: t.unsent.filter((position) =>
            !answers.some((answer) => JSON.stringify(answer) === JSON.stringify(t.answers[String(position)]))) }));
        };
        let outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: sent }), () => acknowledge(sent), 'training sync', sent.length);
        if (outcome === 'split') {
          // Сервер отклоняет транзакцию целиком: только отдельный запрос доказывает, какой ответ неверен.
          for (const answer of sent) {
            outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: [answer] }), () => acknowledge([answer]), 'training sync');
            if (outcome === 'stop' || outcome === 'later') break;
          }
        }
        if (outcome === 'stop') return 'stop';
        if (outcome === 'later') { round = 'later'; continue; }
      }
      const fresh = await this.store.get(owner, id);
      if (fresh?.finish && !fresh.finishSent && fresh.unsent.length === 0 && !this.edits.has(id)) {
        const finish = fresh.finish;
        const outcome = await this.send(owner, generation, () => this.api.finish(id, finish), async () => {
          accept();
          await this.store.update(owner, id, (t) => ({ ...t, finishSent: true }));
        }, 'training sync');
        if (outcome === 'stop') return 'stop';
        if (outcome === 'later') round = 'later';
      }
    }
    for (const pending of await this.store.reports(owner)) {
      const outcome = await this.send(owner, generation, () => this.api.report(pending.questionId, { ...pending.report, reportId: pending.id }),
        () => this.store.removeReport(owner, pending.id), 'training report');
      if (outcome === 'stop') return 'stop';
      if (outcome === 'later') round = 'later';
    }
    await this.store.prune(owner, await this.openIds());
    return round;
  }

  private async send(owner: TrainingOwner, generation: number, action: () => Promise<unknown>, done: () => Promise<void>, queue: string, batchSize = 1): Promise<'done' | 'later' | 'stop' | 'split'> {
    if (!this.isCurrent(owner, generation) || !await this.store.owns(owner)) return 'stop';
    let failure: unknown;
    try { await action(); } catch (error) { failure = error; }
    if (!this.isCurrent(owner, generation) || !await this.store.owns(owner)) return 'stop';
    if (failure === undefined) { await done(); return 'done'; }
    this.handle(failure, `${queue} API`);
    if (failure instanceof ApiError) {
      if (failure.kind === 'network' || failure.status === 401) return 'stop';
      if (PERMANENT.has(failure.status)) {
        if (batchSize > 1) return 'split';
        this.report(new Error(`${queue} rejected: ${failure.status}`));
        await done();
        return 'done';
      }
    }
    return 'later';
  }

  private reportStorage(error: unknown, label = 'training') {
    // Ни содержимое задания, ни ответы человека, ни сообщение внешней ошибки в отчёт не попадают.
    this.report(new Error(`${label} storage failed: ${error instanceof Error ? error.name : 'unknown'}`));
  }
  private storageFailed(error: unknown, recoverableQuota = false, label = 'training') {
    if (error instanceof TrainingStorageBlockedError) { this.setStatus('blocked'); return; }
    // Переполнение не делает базу недоступной: форму можно отправить после освобождения места.
    if (recoverableQuota && error instanceof DOMException && error.name === 'QuotaExceededError') { this.reportStorage(error, label); return; }
    this.setStatus('unavailable'); this.reportStorage(error, label);
  }
  private handle(error: unknown, label = 'training API') {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (error instanceof ApiError) {
      if (error.status === 401) { if (this.unauthorized(error) !== false) this.pause(); }
      else if (error.kind === 'contract' || error.status >= 500) this.report(new Error(`${label} failed: ${error.status}`));
    } else this.reportStorage(error);
  }
}

export const trainingRepository = new TrainingRepository();
