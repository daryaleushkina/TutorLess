import { ApiError, finishWordSession, getWordSession, startWordSession, submitWordAnswers, type Exam, type WordAnswer, type WordKnownMark, type WordSession, type WordSessionSummary } from '@greprep/api-client';
import { reportError } from '../errors/report';
import { trainingRepository, type TrainingRepository } from '../training/repository';
import type { TrainingOwner } from '../training/store';
import { checkWordAnswer } from './answer';
import { storedWordSession, type StoredWordSession } from './model';
import { attemptKey, buildPlan, complete, type PlanEntry } from './plan';
import { WordSessionStore } from './store';

// Как у тренировок (training/repository.ts): постоянный отказ записи — в отчёт и из очереди, временный — позже.
const PERMANENT = new Set([400, 404, 409, 410, 422]);
export const WORDS_SYNC_LOCK = 'greprep-words-sync';
/** Пределы пачки по договору (WordAnswerBatch): 100 попыток и 10 отметок. */
const BATCH_ANSWERS = 100;

/** Занятия нет на устройстве, а взять его с сервера не дала сеть. */
export class WordSessionOfflineError extends Error {
  constructor() { super('word session is not on this device and the network is unavailable'); this.name = 'WordSessionOfflineError'; }
}

export interface WordApi {
  start: typeof startWordSession;
  get: typeof getWordSession;
  answers: typeof submitWordAnswers;
  finish: typeof finishWordSession;
}
const WORD_API: WordApi = {
  start: startWordSession, get: getWordSession,
  // keepalive — ответ, ушедший перед закрытием WebView, всё равно дойдёт; повтор того же ответа сервер заменяет.
  answers: (id, batch, options) => submitWordAnswers(id, batch, { ...options, keepalive: true }),
  finish: (id, body, options) => finishWordSession(id, body, { ...options, keepalive: true }),
};

type Outcome = 'done' | 'later' | 'stop' | 'split';

/**
 * Занятия «Учить слова» на устройстве и их очередь — по образцу тренировок: занятие с ключами целиком в IndexedDB,
 * попытки, отметки «Уже знаю» и конец уходят очередью под Web Lock (одна отправка на все вкладки), 401 — пауза до
 * входа того же человека, другой владелец — стирание. Вход, выход и состояние хранилища — общие с тренировками.
 */
export class WordRepository {
  readonly store: WordSessionStore;
  private running: Promise<void> | undefined;
  private again = false;

  constructor(private training: TrainingRepository = trainingRepository, private api: WordApi = WORD_API, private report = reportError,
    private now: () => number = () => Date.now(), private locks: LockManager | null | undefined = globalThis.navigator?.locks) {
    this.store = new WordSessionStore(training.store, report);
    // Вход подтверждён (в том числе тем же человеком после 401) — очередь слов уходит, как очередь тренировок.
    training.subscribe(() => { if (training.storageStatus() === 'ready') this.requestSync(); });
  }

  storageStatus = () => this.training.storageStatus();

  private isCurrent(owner: TrainingOwner, generation: number) {
    return this.training.activeOwner() === owner && this.training.ownerGeneration() === generation;
  }

  async start(exam: Exam): Promise<string> {
    await this.training.whenReady();
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    if (!owner) throw new Error('word session start without session');
    let saving = false;
    try {
      const session = await this.api.start({ exam });
      if (!this.isCurrent(owner, generation)) throw new Error('word session owner changed during start');
      saving = true;
      const now = this.now();
      if (!await this.store.put(owner, storedWordSession(session, now, now))) throw new Error('word session owner changed during start');
      await this.store.prune(owner);
      return session.id;
    } catch (error) {
      if (generation === this.training.ownerGeneration()) { if (saving) this.training.wordStorageFailed(error); else this.training.apiFailed(error, 'words API'); }
      throw error;
    }
  }

  async list(): Promise<StoredWordSession[]> {
    const owner = this.training.reportOwner();
    try { return owner && this.storageStatus() !== 'unavailable' ? await this.store.list(owner) : []; }
    catch (error) { this.training.wordStorageFailed(error); return []; }
  }

  async get(id: string): Promise<StoredWordSession | undefined> {
    const owner = this.training.reportOwner();
    try { return owner && this.storageStatus() !== 'unavailable' ? await this.store.get(owner, id) : undefined; }
    catch (error) { this.training.wordStorageFailed(error); return undefined; }
  }

  /** Незаконченное занятие экзамена, с которым работали последним, — его продолжает блок «Слова на сегодня» (W1). */
  async active(exam: Exam): Promise<StoredWordSession | undefined> {
    return (await this.list()).filter((s) => !s.finish && s.session.exam === exam).sort((a, b) => b.touchedAtMillis - a.touchedAtMillis)[0];
  }

  /** Занятие с сервера для своего владельца. 404 и 409 — undefined; без сети — WordSessionOfflineError; остальное — ошибка API с отчётом. */
  private async fetchSession(id: string): Promise<{ owner: TrainingOwner; session: WordSession } | undefined> {
    await this.training.whenReady();
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    if (!owner || this.storageStatus() !== 'ready') return undefined;
    let session: WordSession;
    try { session = await this.api.get(id); }
    catch (error) {
      if (error instanceof ApiError && error.kind === 'network') throw new WordSessionOfflineError();
      if (error instanceof ApiError && PERMANENT.has(error.status)) return undefined;
      if (generation === this.training.ownerGeneration()) this.training.apiFailed(error, 'words API');
      throw error;
    }
    return this.isCurrent(owner, generation) ? { owner, session } : undefined;
  }

  /**
   * Занятия нет на устройстве (второе устройство, другая оболочка, очищенное хранилище): берём с сервера с попытками и
   * отметками, дошедшими до него, и продолжаем с первого непройденного шага. Пока шёл запрос, занятие могло появиться
   * здесь (соседняя вкладка) — тогда главнее своё.
   */
  async load(id: string): Promise<StoredWordSession | undefined> {
    const fetched = await this.fetchSession(id);
    if (!fetched) return undefined;
    try { return await this.store.add(fetched.owner, storedWordSession(fetched.session, Date.parse(fetched.session.startedAt), this.now())); }
    catch (error) { this.training.wordStorageFailed(error); return undefined; }
  }

  /**
   * Копию на устройстве открыли снова, а занятие могли продолжить на другом (по образцу тренировок, #50). Один раз при
   * открытии с сетью: попытки и отметки сервера, которых здесь нет, добавляются (свои неотправленные остаются и уйдут
   * очередью); закончено там — берётся копия сервера. Ничего нового — без записи. Отказы не бросаются: копия
   * работает и так.
   */
  async reconcile(id: string): Promise<void> {
    const before = await this.get(id);
    if (!before || before.finish) return;
    let fetched: Awaited<ReturnType<typeof this.fetchSession>>;
    try { fetched = await this.fetchSession(id); } catch { return; }
    if (!fetched) return;
    const server = storedWordSession(fetched.session, Date.parse(fetched.session.startedAt), this.now());
    try {
      await this.store.update(fetched.owner, id, (local) => {
        if (local.finish) return local;
        if (server.finish) return { ...server, startedAtMillis: local.startedAtMillis };
        const attempts = { ...server.attempts, ...local.attempts };
        const known = { ...server.known, ...local.known };
        const seen = [...new Set([...local.seen, ...server.seen])].sort((a, b) => a - b);
        const merged = { ...local, attempts, known, seen };
        return Object.keys(attempts).length === Object.keys(local.attempts).length && Object.keys(known).length === Object.keys(local.known).length
          && seen.length === local.seen.length ? local : finishIfComplete(merged, this.now());
      });
    } catch (error) { this.training.wordStorageFailed(error); }
  }

  /** Ответ на шаг: вердикт сразу на устройстве (те же правила, что у сервера), попытка — в очередь. */
  async answer(id: string, entry: PlanEntry, value: string, hinted = false): Promise<void> {
    const now = this.now();
    // Шаги занятия не меняются после старта: вердикт считаем до транзакции. Неверный ввод — ошибка экрана, а не хранилища.
    const step = (await this.get(id))?.session.steps[entry.position];
    const verdict = step && checkWordAnswer(step, value);
    if (!verdict) throw new Error('word answer does not fit the step');
    await this.edit(id, (s) => {
      const key = attemptKey(entry.position, entry.attempt);
      if (s.finish || s.attempts[key] || !buildPlan(s).some((e) => e.position === entry.position && e.attempt === entry.attempt)) return s;
      return { ...s, attempts: { ...s.attempts, [key]: { position: entry.position, attempt: entry.attempt, value, hinted, answeredAt: new Date(now).toISOString(), verdict } },
        unsent: [...s.unsent, key], showing: entry, touchedAtMillis: now };
    });
    this.requestSync();
  }

  /** «Дальше» после вердикта; последний шаг заканчивает занятие. */
  async next(id: string): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => s.finish ? s : finishIfComplete({ ...s, showing: undefined, touchedAtMillis: now }, now));
    this.requestSync();
  }

  /** «Дальше» на знакомстве (W10). */
  async seeIntro(id: string, position: number): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => s.finish || s.session.steps[position]?.kind !== 'intro' || s.seen.includes(position) ? s
      : finishIfComplete({ ...s, seen: [...s.seen, position], showing: undefined, touchedAtMillis: now }, now));
    this.requestSync();
  }

  /** «Уже знаю» на знакомстве (решение Даши 07.12.2026): шаги слова исчезают, отметка — в ту же очередь, что ответы. */
  async markKnown(id: string, wordId: string): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => s.finish || s.known[wordId] !== undefined || !s.session.words.some((w) => w.id === wordId && w.isNew) ? s
      : finishIfComplete({ ...s, known: { ...s.known, [wordId]: new Date(now).toISOString() }, unsentKnown: [...s.unsentKnown, wordId], showing: undefined, touchedAtMillis: now }, now));
    this.requestSync();
  }

  private async edit(id: string, change: (s: StoredWordSession) => StoredWordSession) {
    try {
      const owner = this.training.reportOwner();
      if (!owner || !await this.store.update(owner, id, change)) throw new Error('word session write not saved: owner or record changed');
    } catch (error) { this.training.wordStorageFailed(error); throw error; }
  }

  requestSync = (): void => { void this.sync().catch((error: unknown) => this.training.wordStorageFailed(error)); };

  sync(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.again = false;
    this.running = this.runSync().finally(() => {
      this.running = undefined;
      // Между возвратом обработчика и освобождением Web Lock могла появиться ещё одна попытка.
      if (this.again) this.requestSync();
    });
    return this.running;
  }

  private async runSync() {
    if (!this.training.activeOwner()) return;
    if (!this.locks) { this.report(new Error('words sync unavailable: Web Locks missing')); return; }
    await this.locks.request(WORDS_SYNC_LOCK, async () => {
      do { this.again = false; await this.syncOnce(); } while (this.again);
    });
  }

  /** Под замком данные перечитываются из IndexedDB, поэтому вторая вкладка не повторяет то, что уже подтверждено. */
  private async syncOnce() {
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    if (!owner) return;
    const all = (await this.store.list(owner)).sort((a, b) => a.startedAtMillis - b.startedAtMillis);
    for (const record of all) {
      const id = record.session.id;
      if (record.unsent.length || record.unsentKnown.length) {
        const outcome = await this.sendQueue(owner, generation, record);
        if (outcome === 'stop') return;
        if (outcome === 'later') continue;
      }
      const fresh = await this.store.get(owner, id);
      if (fresh?.finish && !fresh.finishSent && !fresh.unsent.length && !fresh.unsentKnown.length) {
        const finish = fresh.finish;
        const outcome = await this.send(owner, generation, () => this.api.finish(id, finish), async (summary?: WordSessionSummary) => {
          await this.store.update(owner, id, (s) => ({ ...s, finishSent: true, ...(summary && { summary }) }));
        });
        if (outcome === 'stop') return;
      }
    }
    await this.store.prune(owner);
  }

  /** Попытки — пачками по пределу договора; отметки «Уже знаю» — с первой пачкой. Постоянный отказ пачки — по одной. */
  private async sendQueue(owner: TrainingOwner, generation: number, record: StoredWordSession): Promise<Outcome> {
    const id = record.session.id;
    const answers: WordAnswer[] = record.unsent.map((key) => record.attempts[key]!).sort((a, b) => a.position - b.position || a.attempt - b.attempt)
      .map(({ position, attempt, value, hinted, answeredAt }) => ({ position, attempt, value, hinted, answeredAt }));
    const known: WordKnownMark[] = record.unsentKnown.map((wordId) => ({ wordId, markedAt: record.known[wordId]! }));
    const acknowledge = (sent: WordAnswer[], marks: WordKnownMark[]) => async () => {
      const keys = new Set(sent.map((a) => attemptKey(a.position, a.attempt)));
      const ids = new Set(marks.map((m) => m.wordId));
      await this.store.update(owner, id, (s) => ({ ...s, unsent: s.unsent.filter((key) => !keys.has(key)), unsentKnown: s.unsentKnown.filter((wordId) => !ids.has(wordId)) }));
    };
    let outcome: Outcome = 'done';
    for (let start = 0; start === 0 || start < answers.length; start += BATCH_ANSWERS) {
      const batch = answers.slice(start, start + BATCH_ANSWERS);
      const marks = start === 0 ? known : [];
      outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: batch, ...(marks.length && { known: marks }) }), acknowledge(batch, marks), batch.length + marks.length);
      if (outcome === 'split') {
        // Сервер отклоняет пачку целиком: только отдельный запрос показывает, какая запись неверна.
        const singles = [...marks.map((mark) => ({ answers: [], known: [mark] })), ...batch.map((answer) => ({ answers: [answer], known: [] }))];
        for (const single of singles) {
          outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: single.answers, ...(single.known.length && { known: single.known }) }),
            acknowledge(single.answers, single.known));
          if (outcome === 'stop' || outcome === 'later') break;
        }
      }
      if (outcome === 'stop' || outcome === 'later') return outcome;
    }
    return outcome;
  }

  private async send<T>(owner: TrainingOwner, generation: number, action: () => Promise<T>, done: (result?: T) => Promise<void>, batchSize = 1): Promise<Outcome> {
    if (!this.isCurrent(owner, generation) || !await this.store.base.owns(owner)) return 'stop';
    let failure: unknown, result: T | undefined;
    try { result = await action(); } catch (error) { failure = error; }
    if (!this.isCurrent(owner, generation) || !await this.store.base.owns(owner)) return 'stop';
    if (failure === undefined) { await done(result); return 'done'; }
    this.training.apiFailed(failure, 'words sync API');
    if (failure instanceof ApiError) {
      if (failure.kind === 'network' || failure.status === 401) return 'stop';
      if (PERMANENT.has(failure.status)) {
        if (batchSize > 1) return 'split';
        this.report(new Error(`words sync rejected: ${failure.status}`));
        await done();
        return 'done';
      }
    }
    return 'later';
  }
}

/** Пройдено всё и вердикт закрыт — конец по часам устройства (сервер ограничит его своим «сейчас»). */
function finishIfComplete(s: StoredWordSession, now: number): StoredWordSession {
  return !s.finish && complete(s) ? { ...s, finish: { finishedAt: new Date(now).toISOString() } } : s;
}

export const wordRepository = new WordRepository();
