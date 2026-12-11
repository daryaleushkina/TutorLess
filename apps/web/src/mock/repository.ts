import { z } from 'zod';
import { abandonMockAttempt, ApiError, finishMockPart, getMockAttempt, saveMockEssay, startMockAttempt, startMockPart, submitMockAnswers, type MockAttempt, type MockGivenAnswer, type MockPartName, type MockScope } from '@greprep/api-client';
import { reportError } from '../errors/report';
import { absorb, answerKey, storedMock, type StoredMock } from './model';
import { hasPending, remainingSeconds, SCOPE_PARTS, serverTime } from './rules';
import { NOTHING_UNSENT, type SignOutOptions, type Unsent } from '../unsent';
import { MockStore, type MockOwner } from './store';

const PERMANENT = new Set([400, 404, 409, 410, 422]);
export const MOCK_SYNC_LOCK = 'greprep-mock-sync';
// Предел тела keepalive в браузерах — 64 КБ на все такие запросы страницы: длинное эссе уходит обычным запросом.
const KEEPALIVE_BODY = 32_000;
// Повтор очереди после сбоя сервера (5xx, ответ не по договору): 2 с, 4 с, 8 с… не реже раза в минуту. Без сети
// таймера нет — круг запускают событие online и возврат на вкладку (useMockUpdates).
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** Запланировать run через ms; возвращает отмену. */
export type MockLater = (run: () => void, ms: number) => () => void;
const LATER: MockLater = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); };

/** Попытки нет на устройстве, а взять её с сервера не дала сеть. */
export class MockOfflineError extends Error {
  constructor() { super('mock attempt is not on this device and the network is unavailable'); this.name = 'MockOfflineError'; }
}
/** Новую часть нельзя начать, пока сервер не получил ответы и конец прежней (нет сети или сбой сервера). */
export class MockPendingError extends Error {
  constructor() { super('mock queue is not delivered yet'); this.name = 'MockPendingError'; }
}

export interface MockApi {
  start: (formId: string, scope: MockScope) => Promise<MockAttempt>;
  get: (id: string) => Promise<MockAttempt>;
  startPart: (id: string, part: MockPartName) => Promise<MockAttempt>;
  answers: (id: string, part: MockPartName, answers: MockGivenAnswer[]) => Promise<void>;
  essay: (id: string, body: string, savedAt: string) => Promise<void>;
  finish: (id: string, part: MockPartName, finishedAt: string, timedOut: boolean) => Promise<MockAttempt>;
  abandon: (id: string) => Promise<MockAttempt>;
}
const MOCK_API: MockApi = {
  start: (formId, scope) => startMockAttempt({ formId, scope }),
  get: (id) => getMockAttempt(id),
  startPart: (id, part) => startMockPart(id, part),
  // Очередь переживает перезагрузку: keepalive дошлёт пачку, даже если страницу закрыли посреди запроса.
  answers: (id, part, answers) => submitMockAnswers(id, part, { answers }, { keepalive: true }),
  // Без If-Match — прежний порядок по savedAt: пробник идёт на одном устройстве, а выбор версии посреди части по
  // времени отнял бы минуты экзамена (условная запись пробника — для приложений, ревью s2b п. 4).
  essay: async (id, body, savedAt) => { await saveMockEssay(id, { body, savedAt }, { keepalive: body.length < KEEPALIVE_BODY }); },
  finish: (id, part, finishedAt, timedOut) => finishMockPart(id, part, { finishedAt, timedOut }, { keepalive: true }),
  abandon: (id) => abandonMockAttempt(id),
};

type Outcome = 'done' | 'later' | 'stop' | 'split';
/** Итог круга очереди: всё дошло, что-то отложено сбоем сервера, круг прерван (нет сети, 401, сменился человек). */
type Round = 'done' | 'later' | 'stop';
/** Сколько всего человек провёл на вопросе, когда уходит с него. */
interface Spent { position: number; ms: number }

/**
 * Время на вопросе — в копию, и ответ на него получает всё это время, а не время до клика. Иначе «ответил быстро,
 * подумал, нажал Next» даёт серверу слишком короткое время, и честная попытка с медианой меньше 15 с выходит небрежной
 * (балл скрыт). Ответ снова в очереди с тем же answeredAt: сервер хранит самый поздний, равный принимает. Ответ
 * закрытой части не трогается: после конца времени сервер их не примет.
 */
function spend(m: StoredMock, part: MockPartName, { position, ms }: Spent): StoredMock {
  const key = answerKey(part, position);
  const given = m.answers[key];
  const elapsed = { ...m.elapsed, [key]: ms };
  const open = !m.finishes[part] && m.attempt.parts.find((p) => p.part === part)?.status === 'active';
  if (!given || !open || ms <= given.elapsedMs) return { ...m, elapsed };
  return { ...m, elapsed, answers: { ...m.answers, [key]: { ...given, elapsedMs: ms } }, unsent: [...new Set([...m.unsent, key])] };
}

/**
 * Пробник на устройстве и его очередь. Порядок отправки — как на экзамене: ответы части → её текст эссе → её конец →
 * только потом старт следующей (сервер выбирает вторую секцию по ответам первой). Весь круг держит Web Lock: вторая
 * вкладка перечитывает диск после освобождения замка и не повторяет подтверждённое.
 */
export class MockRepository {
  private owner: MockOwner | undefined;
  private userId: string | undefined;
  private authenticated = false;
  private initializing: Promise<void> | undefined;
  private authChanges = Promise.resolve();
  private status: 'loading' | 'ready' | 'unavailable' = 'loading';
  private listeners = new Set<() => void>();
  private generation = 0;
  private running: Promise<void> | undefined;
  private again = false;
  private retry: (() => void) | undefined;
  private failures = 0;
  /** Обработчик сессии: false — 401 оказался поздним ответом старого входа или повтором, паузы не нужно. */
  private unauthorized: (error: ApiError) => boolean | void = () => {};

  constructor(readonly store = new MockStore(), private api: MockApi = MOCK_API, private report = reportError,
    private now: () => number = () => Date.now(), private locks: LockManager | null | undefined = globalThis.navigator?.locks,
    private later: MockLater = LATER) {
    // Другая вкладка вошла или вышла — перечитываем владельца, как тренировки: по очереди, последнее чтение — после
    // последнего сигнала. Другой человек в соседней вкладке не перезаписывается: эта вкладка ждёт своего входа.
    store.subscribe((change) => {
      if (change.remote && change.kind === 'owner') this.ownerReads = this.ownerReads.then(() => this.readOwner()).catch((error: unknown) => this.storageFailed(error));
    });
  }
  private ownerReads = Promise.resolve();
  private async readOwner() {
    const generation = this.generation;
    const current = await this.store.currentOwner();
    if (generation !== this.generation || !this.userId || current?.userId === this.userId && current.revision === this.owner?.revision) return;
    this.generation++;
    this.owner = current?.userId === this.userId ? current : undefined;
    this.setStatus(this.owner && this.authenticated ? 'ready' : 'loading');
    if (this.owner && this.authenticated) this.requestSync();
  }

  storageStatus = () => this.status;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private setStatus(status: typeof this.status) {
    if (status === this.status) return;
    this.status = status;
    for (const listener of this.listeners) listener();
  }
  setUnauthorizedHandler(handler: (error: ApiError) => boolean | void) { this.unauthorized = handler; }

  signedIn(userId: string): Promise<void> {
    const generation = ++this.generation;
    this.userId = userId; this.authenticated = false; this.owner = undefined; this.setStatus('loading');
    this.initializing = this.authChanges.then(async () => {
      if (generation !== this.generation) return;
      try {
        const owner = await this.store.signIn(userId);
        if (generation !== this.generation) return;
        this.owner = owner; this.authenticated = true; this.setStatus('ready'); this.requestSync();
      } catch (error) { if (generation === this.generation) this.storageFailed(error); }
    });
    this.authChanges = this.initializing;
    return this.initializing;
  }

  /** 401 оставляет владельца и его очередь на диске до следующего входа. */
  pause(): void { this.generation++; this.authenticated = false; this.setStatus('loading'); this.planRetry('stop'); }

  /** Выход стирает попытки; «Выйти и сохранить» оставляет неотправленное до следующего входа того же человека. */
  async signOut({ keepUnsent = false }: SignOutOptions = {}): Promise<void> {
    const userId = this.userId;
    this.pause();
    this.userId = undefined; this.owner = undefined;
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
  private isCurrent(owner: MockOwner, generation: number) { return this.current() === owner && this.generation === generation; }
  private async ready(): Promise<{ owner: MockOwner; generation: number }> {
    if (this.status === 'loading') await this.initializing;
    const owner = this.current();
    if (!owner) throw new Error('mock action without session');
    return { owner, generation: this.generation };
  }

  /** Ответ сервера ложится поверх копии устройства в одной транзакции с чтением. */
  private async save(owner: MockOwner, attempt: MockAttempt, receivedAt: number): Promise<StoredMock | undefined> {
    try { return await this.store.upsert(owner, attempt.id, (existing) => existing ? absorb(existing, attempt, receivedAt) : storedMock(attempt, receivedAt)); }
    catch (error) { this.storageFailed(error); throw error; }
  }

  /** Новая попытка и сразу старт её первой части — «The timer starts when you press Start». */
  async start(formId: string, scope: MockScope): Promise<string> {
    const { owner, generation } = await this.ready();
    let attempt: MockAttempt;
    try {
      attempt = await this.api.start(formId, scope);
      const first = attempt.parts[0]!;
      if (first.status === 'pending') attempt = await this.api.startPart(attempt.id, first.part);
    } catch (error) { if (generation === this.generation) this.handle(error); throw error; }
    if (!this.isCurrent(owner, generation)) throw new Error('mock session changed during start');
    await this.save(owner, attempt, this.now());
    return attempt.id;
  }

  async get(id: string): Promise<StoredMock | undefined> {
    try { return this.owner && this.status === 'ready' ? await this.store.get(this.owner, id) : undefined; }
    catch (error) { this.storageFailed(error); return undefined; }
  }

  /**
   * Ответы, концы частей и эссе пробника, которых сервер ещё не получил (unsent.ts). Владелец — и пока вход читает
   * IndexedDB, и после сбоя хранилища; не прочиталось — ошибка, а не ноль.
   */
  async unsent(): Promise<Unsent> {
    if (this.status === 'loading') await this.initializing;
    // Из базы, а не из памяти вкладки: «Выйти и сохранить» в соседней вкладке могло пометить владельца раньше, чем дошёл
    // сигнал; сохранённое тоже этого человека, и «удалить» здесь должно его видеть.
    const found = this.userId ? await this.store.ownerOf(this.userId) : undefined;
    if (!found) return NOTHING_UNSENT;
    const attempts = await this.store.list(found.owner, found.signedOut);
    return { ...NOTHING_UNSENT, answers: attempts.reduce((sum, m) => sum + m.unsent.length, 0),
      results: attempts.reduce((sum, m) => sum + Object.values(m.finishes).filter((finish) => !finish.sent).length, 0),
      essays: attempts.filter((m) => m.essay?.unsent).length };
  }

  /** Самая свежая незаконченная попытка на устройстве — «Продолжить» без сети. */
  async active(): Promise<StoredMock | undefined> {
    try {
      const all = this.owner && this.status === 'ready' ? await this.store.list(this.owner) : [];
      return all.filter((m) => !m.attempt.finishedAt && m.attempt.parts.some((part) => part.status !== 'finished' && !m.finishes[part.part])).sort((a, b) => b.openedAt - a.openedAt)[0];
    } catch (error) { this.storageFailed(error); return undefined; }
  }

  /**
   * Попытки нет на устройстве (другое устройство, другая оболочка, старая) — берётся с сервера. Есть — сверяется
   * с сервером, когда есть сеть: часть могла закрыться по времени, попытку могли продолжить в другом месте.
   * Без сети — своя копия, а без неё MockOfflineError; чужая или удалённая — undefined.
   */
  async load(id: string, refresh = false): Promise<StoredMock | undefined> {
    return (await this.read(id, refresh)).stored;
  }

  /** load и ещё reached: ответ сервера получен (попытка или окончательный отказ) — сверка сделана. */
  private async read(id: string, refresh: boolean): Promise<{ stored: StoredMock | undefined; reached: boolean }> {
    const { owner, generation } = await this.ready();
    const local = await this.get(id);
    if (local && !refresh) return { stored: local, reached: false };
    // С неотправленным сверки нет: чтение после дедлайна закрывает часть на сервере, и ответы, данные без сети,
    // пришли бы уже к закрытой части. Очередь доставляет refresh под замком очереди, — не load: его зовёт и сам круг
    // отправки, и ожидание sync() отсюда ждало бы этот же круг вечно.
    if (local && hasPending(local)) return { stored: local, reached: false };
    let attempt: MockAttempt;
    try { attempt = await this.api.get(id); }
    catch (error) {
      if (error instanceof ApiError && error.kind === 'network') { if (local) return { stored: local, reached: false }; throw new MockOfflineError(); }
      if (error instanceof ApiError && PERMANENT.has(error.status)) return { stored: local, reached: true };
      if (generation === this.generation) this.handle(error);
      if (local) return { stored: local, reached: false };
      throw error;
    }
    return { stored: this.isCurrent(owner, generation) ? await this.save(owner, attempt, this.now()) : local, reached: true };
  }

  /**
   * Сверка при открытии — под тем же Web Lock, что и круг отправки: сначала очередь, потом чтение и запись в копию.
   * Вне замка подтверждение ответа могло прийти раньше ответа на чтение, а снимок сервера — быть сделан до этого
   * ответа: копия заменила бы подтверждённый ответ старым, и следующее действие перезаписало бы им выбор на сервере.
   * Под замком новый ответ во время чтения ещё в очереди — снимок его не трогает, а отправка идёт после.
   * Изнутри круга не звать: Web Lock не входит повторно, круг ждал бы сам себя.
   * true — чтение дошло до сервера, сверка сделана. false — нет сети, сбой сервера или очередь не ушла: экран
   * повторит сверку по событию online и при возврате на вкладку.
   */
  async refresh(id: string): Promise<boolean> {
    await this.ready();
    // Без Web Locks очередь не отправляется (как в sync), но чтение допустимо: с неотправленным read его не делает.
    if (!this.locks) { this.report(new Error('mock sync unavailable: Web Locks missing')); return (await this.read(id, true)).reached; }
    let round: Round = 'done';
    const reached = await this.locks.request(MOCK_SYNC_LOCK, async () => { round = await this.syncOnce(); return (await this.read(id, true)).reached; });
    this.planRetry(round);
    return reached;
  }

  /** required — действие человека: несохранённое — ошибка на экране; служебная запись (позиция) — молча. */
  private async edit(id: string, change: (m: StoredMock) => StoredMock, required = true): Promise<void> {
    let saved: StoredMock | undefined;
    try { saved = this.owner && await this.store.upsert(this.owner, id, (m) => m && change(m)); }
    catch (error) {
      // Запись не прошла проверку схемы — ошибка этой записи, а не хранилища: пробники на устройстве не выключаются.
      if (!(error instanceof z.ZodError)) this.storageFailed(error);
      throw error;
    }
    if (!saved && required) throw new Error('mock write not saved: owner or record changed');
  }

  /** Ответ закрытой части не записывается: после конца времени ответы не принимаются. */
  async answer(id: string, part: MockPartName, answer: MockGivenAnswer): Promise<void> {
    const key = answerKey(part, answer.position);
    await this.edit(id, (m) => m.finishes[part] || m.attempt.parts.find((p) => p.part === part)?.status !== 'active' ? m
      : { ...m, answers: { ...m.answers, [key]: answer }, unsent: [...new Set([...m.unsent, key])] });
    this.requestSync();
  }

  /** Переход к вопросу: запоминаем открытый вопрос и время, проведённое на прежнем (и в его ответе). */
  async move(id: string, part: MockPartName, position: number, spent?: Spent): Promise<void> {
    let requeued = false;
    await this.edit(id, (m) => {
      const next = spent ? spend(m, part, spent) : m;
      requeued = next.unsent !== m.unsent;
      return { ...next, positions: { ...next.positions, [part]: position } };
    }, false);
    if (requeued) this.requestSync();
  }

  /** Текст эссе — на устройство сразу, на сервер очередью (экран просит отправку с паузой ~2 с и при уходе). */
  async essay(id: string, body: string): Promise<void> {
    await this.edit(id, (m) => m.finishes.essay || m.attempt.parts.find((p) => p.part === 'essay')?.status !== 'active' || m.essay?.body === body ? m
      : { ...m, essay: { body, savedAt: serverTime(this.now(), m.offsetMs), unsent: true } });
  }

  /**
   * Конец части на устройстве: по таймеру — на дедлайне по часам сервера, иначе — сейчас. spent — время на открытом
   * вопросе: он тоже покинут, и его ответ уходит с полным временем раньше конца части.
   */
  async finish(id: string, part: MockPartName, timedOut: boolean, spent?: Spent): Promise<void> {
    const now = this.now();
    await this.edit(id, (m) => {
      const target = m.attempt.parts.find((p) => p.part === part);
      if (m.finishes[part] || target?.status !== 'active') return m;
      const expired = timedOut || remainingSeconds(target, m.offsetMs, now) === 0;
      const next = spent ? spend(m, part, spent) : m;
      return { ...next, finishes: { ...next.finishes, [part]: { finishedAt: expired ? target.deadline! : serverTime(now, m.offsetMs), timedOut: expired, sent: false } } };
    });
    this.requestSync();
  }

  /** Старт следующей части — только когда сервер уже получил всё о прежней. */
  async startPart(id: string, part: MockPartName): Promise<void> {
    await this.deliver(id, (owner, generation) => this.call(owner, generation, () => this.api.startPart(id, part)));
  }

  /** «End test»: оставшиеся части не проходятся, мера без обеих секций остаётся без балла. */
  async abandon(id: string): Promise<void> {
    await this.deliver(id, (owner, generation) => this.call(owner, generation, () => this.api.abandon(id)));
  }

  private async deliver(id: string, action: (owner: MockOwner, generation: number) => Promise<void>) {
    const { owner, generation } = await this.ready();
    await this.sync();
    const stored = await this.get(id);
    if (stored && hasPending(stored)) throw new MockPendingError();
    await action(owner, generation);
  }

  private async call(owner: MockOwner, generation: number, request: () => Promise<MockAttempt>) {
    let attempt: MockAttempt;
    try { attempt = await request(); }
    catch (error) { if (generation === this.generation) this.handle(error); throw error; }
    if (this.isCurrent(owner, generation)) await this.save(owner, attempt, this.now());
  }

  requestSync = (): void => { void this.sync().catch((error: unknown) => this.storageFailed(error)); };

  sync(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.again = false;
    this.running = this.runSync().finally(() => {
      this.running = undefined;
      // Между возвратом обработчика и освобождением Web Lock могло появиться ещё одно действие.
      if (this.again) this.requestSync();
    });
    return this.running;
  }

  private async runSync() {
    if (!this.current()) return;
    if (!this.locks) { this.report(new Error('mock sync unavailable: Web Locks missing')); return; }
    let round: Round = 'done';
    await this.locks.request(MOCK_SYNC_LOCK, async () => {
      do { this.again = false; round = await this.syncOnce(); } while (this.again);
    });
    this.planRetry(round);
  }

  /**
   * Сбой сервера откладывает очередь — следующий круг сам, с нарастающей задержкой: иначе ответы ждали бы
   * перезагрузки, а итог вечно показывал бы «Отправляем ответы…». Новый круг отменяет прежний повтор; всё дошло,
   * нет сети, 401 или выход — повтора нет, а задержка снова с начала.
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
    let round: Round = 'done';
    const pending = (await this.store.list(owner)).filter(hasPending).sort((a, b) => a.openedAt - b.openedAt);
    for (const stored of pending) {
      const outcome = await this.syncAttempt(owner, generation, stored.attempt.id);
      if (outcome === 'stop') return 'stop';
      if (outcome === 'later') round = 'later';
    }
    await this.store.prune(owner);
    return round;
  }

  private async syncAttempt(owner: MockOwner, generation: number, id: string): Promise<Outcome> {
    let dropped = false;
    const drop = () => { dropped = true; };
    for (const part of SCOPE_PARTS.full) {
      const stored = await this.store.get(owner, id);
      if (!stored?.attempt.parts.some((p) => p.part === part)) continue;
      const essay = stored.essay;
      if (part === 'essay' && essay?.unsent) {
        const outcome = await this.send(owner, generation, () => this.api.essay(id, essay.body, essay.savedAt), async () => {
          await this.store.upsert(owner, id, (m) => m?.essay && m.essay.body === essay.body && m.essay.savedAt === essay.savedAt ? { ...m, essay: { ...m.essay, unsent: false } } : m);
        }, drop);
        if (outcome !== 'done') return outcome;
      }
      const keys = stored.unsent.filter((key) => key.startsWith(`${part}/`));
      if (keys.length) {
        const sent = keys.map((key) => stored.answers[key]!);
        // Новый выбор во время запроса этим запросом не подтверждён и остаётся в очереди.
        const acknowledge = (answers: MockGivenAnswer[]) => async () => {
          await this.store.upsert(owner, id, (m) => m && { ...m, unsent: m.unsent.filter((key) => !answers.some((answer) =>
            key === answerKey(part, answer.position) && JSON.stringify(answer) === JSON.stringify(m.answers[key]))) });
        };
        let outcome = await this.send(owner, generation, () => this.api.answers(id, part, sent), acknowledge(sent), drop, sent.length);
        // Сервер отклоняет пачку целиком: только отдельный запрос покажет, какой ответ неверен.
        if (outcome === 'split') for (const answer of sent) {
          outcome = await this.send(owner, generation, () => this.api.answers(id, part, [answer]), acknowledge([answer]), drop);
          if (outcome !== 'done') break;
        }
        if (outcome !== 'done') return outcome;
      }
      const fresh = await this.store.get(owner, id);
      const finish = fresh?.finishes[part];
      if (finish && !finish.sent && !fresh.unsent.some((key) => key.startsWith(`${part}/`)) && !(part === 'essay' && fresh.essay?.unsent)) {
        let closed: { attempt: MockAttempt; at: number } | undefined;
        const outcome = await this.send(owner, generation, async () => { closed = { attempt: await this.api.finish(id, part, finish.finishedAt, finish.timedOut), at: this.now() }; }, async () => {
          await this.store.upsert(owner, id, (m) => {
            const next = m && closed ? absorb(m, closed.attempt, closed.at) : m;
            return next && { ...next, finishes: { ...next.finishes, [part]: { ...finish, sent: true } } };
          });
        }, drop);
        if (outcome !== 'done') return outcome;
      }
    }
    // Сервер отклонил что-то из очереди: его состояние другое (часть закрыта, попытка закончена) — берём его. Если в
    // очереди уже новое (ответ изменили во время отправки), load оставит свою копию: сначала дойдёт очередь.
    if (dropped) await this.load(id, true).catch(() => undefined);
    return 'done';
  }

  private async send(owner: MockOwner, generation: number, action: () => Promise<unknown>, done: () => Promise<void>, drop: () => void, batchSize = 1): Promise<Outcome> {
    if (!this.isCurrent(owner, generation) || !await this.store.owns(owner)) return 'stop';
    let failure: unknown;
    try { await action(); } catch (error) { failure = error; }
    if (!this.isCurrent(owner, generation) || !await this.store.owns(owner)) return 'stop';
    if (failure === undefined) { await done(); return 'done'; }
    this.handle(failure);
    if (failure instanceof ApiError) {
      if (failure.kind === 'network' || failure.status === 401) return 'stop';
      if (PERMANENT.has(failure.status)) {
        if (batchSize > 1) return 'split';
        this.report(new Error(`mock sync rejected: ${failure.status} ${failure.code}`));
        await done(); drop();
        return 'done';
      }
    }
    return 'later';
  }

  private reportStorage(error: unknown) {
    // Ни задания, ни ответы, ни текст эссе в отчёт не попадают.
    this.report(new Error(`mock storage failed: ${error instanceof Error ? error.name : 'unknown'}`));
  }
  private storageFailed(error: unknown) { this.setStatus('unavailable'); this.reportStorage(error); }
  private handle(error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (error instanceof ApiError) {
      if (error.status === 401) { if (this.unauthorized(error) !== false) this.pause(); }
      else if (error.kind === 'contract' || error.status >= 500) this.report(new Error(`mock API failed: ${error.status}`));
    } else this.reportStorage(error);
  }
}

export const mockRepository = new MockRepository();
