import { ApiError, finishWordSession, getWordAudio, getWordSession, startWordSession, submitWordAnswers, type Exam, type WordAnswer, type WordKnownMark, type WordSession, type WordSessionSummary } from '@greprep/api-client';
import { reportError } from '../errors/report';
import { trainingRepository, type TrainingLater, type TrainingRepository } from '../training/repository';
import type { TrainingOwner } from '../training/store';
import { checkWordAnswer } from './answer';
import { audioKeys, WordAudioStore } from './audio';
import { readPref } from './prefs';
import { storedWordSession, type StoredWordSession } from './model';
import { attemptKey, buildPlan, complete, ungraded, type PlanEntry } from './plan';
import { WordSessionStore } from './store';
import { startIntents, type StartIntents } from '../startIntents';
import { NOTHING_UNSENT, type Unsent } from '../unsent';

// Как у тренировок (training/repository.ts): постоянный отказ записи — в отчёт и из очереди, временный — позже.
const PERMANENT = new Set([400, 404, 409, 410, 422]);
export const WORDS_SYNC_LOCK = 'greprep-words-sync';
/** Пределы пачки по договору (WordAnswerBatch): 100 попыток и 10 отметок. */
const BATCH_ANSWERS = 100;
/**
 * Предел тела одной пачки в UTF-8. Запрос с keepalive браузер ограничивает 64 КиБ (Fetch, «keepalive quota»), а сто
 * ответов по 512 кириллических знаков — около 112 КБ: такую пачку браузер отклонил бы как сетевую, и очередь встала бы
 * навсегда. 48 КиБ — с запасом на заголовки и на другие keepalive-запросы страницы, которые делят ту же квоту.
 */
export const WORD_BATCH_BYTES = 48 * 1024;
const encoder = new TextEncoder();
/** Окно отмены «Уже знаю» — плашка «Слово убрано · Вернуть» (решение Даши 07.12.2026: пять секунд). */
export const KNOWN_UNDO_MS = 5000;
/** Занятие сервера больше не принимает ответов (закончено) или его нет — отправлять эту очередь поштучно бессмысленно. */
const SESSION_GONE = new Set([404, 409]);

/** Занятия нет на устройстве, а взять его с сервера не дала сеть. */
export class WordSessionOfflineError extends Error {
  constructor() { super('word session is not on this device and the network is unavailable'); this.name = 'WordSessionOfflineError'; }
}
/**
 * Сервер ещё не принял то, от чего зависит состав нового занятия этого экзамена: конец прошлых (оценки слов) или
 * отметки «Уже знаю». Начать сейчас — получить те же слова снова; экран предлагает повторить.
 */
export class WordQueuePendingError extends Error {
  constructor() { super('previous word sessions are not confirmed by the server yet'); this.name = 'WordQueuePendingError'; }
}
/** Пока шёл старт, сменился человек (выход, 401, другой аккаунт): это не сбой хранилища и не ошибка сервера. */
export class WordSessionOwnerChangedError extends Error {
  constructor() { super('word session owner changed'); this.name = 'WordSessionOwnerChangedError'; }
}

export interface WordApi {
  start: typeof startWordSession;
  get: typeof getWordSession;
  answers: typeof submitWordAnswers;
  finish: typeof finishWordSession;
  /** Файл озвучки по ключу (MP3). */
  audio: (key: string, exam: Exam) => Promise<ArrayBuffer>;
}
/** Сколько файлов озвучки качается разом: занятие — 30–60 маленьких файлов, шести соединений браузера хватает и другим запросам. */
const AUDIO_PARALLEL = 4;
const WORD_API: WordApi = {
  start: startWordSession, get: getWordSession,
  // Срок — 10 с: при «полусети» (сеть есть, ответа нет) запрос иначе висел бы, и диктант ждал бы звук без конца;
  // истёкший срок — как нет сети.
  audio: async (key, exam) => (await getWordAudio(key, { exam }, { binary: true, signal: AbortSignal.timeout(10_000) })).arrayBuffer(),
  // keepalive — ответ, ушедший перед закрытием WebView, всё равно дойдёт; повтор того же ответа сервер заменяет.
  answers: (id, batch, options) => submitWordAnswers(id, batch, { ...options, keepalive: true }),
  finish: (id, body, options) => finishWordSession(id, body, { ...options, keepalive: true }),
};

type Outcome = 'done' | 'later' | 'stop' | 'split' | 'gone';
/** Итог круга отправки: всё дошло; что-то отложено сбоем сервера; круг прерван (нет сети, 401, смена владельца). */
type Round = 'done' | 'later' | 'stop';
// Повтор очереди после сбоя сервера — как у тренировок и пробника: 2 с, 4 с, 8 с… не реже раза в минуту.
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const LATER: TrainingLater = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); };

/**
 * Занятия «Учить слова» на устройстве и их очередь — по образцу тренировок: занятие с ключами целиком в IndexedDB,
 * попытки, отметки «Уже знаю» и конец уходят очередью под Web Lock (одна отправка на все вкладки), 401 — пауза до
 * входа того же человека, другой владелец — стирание. Вход, выход и состояние хранилища — общие с тренировками.
 */
export class WordRepository {
  readonly store: WordSessionStore;
  readonly audioStore: WordAudioStore;
  private running: Promise<void> | undefined;
  /** Скачивание озвучки занятий: одно на занятие, повторный вызов ждёт идущее. */
  private fetchingAudio = new Map<string, Promise<void>>();
  /** Кто ждёт, что файл получен (любым запросом): диктант решает по этому, писать на слух или по значению. */
  private audioListeners = new Map<string, Set<() => void>>();

  /** Подписка на «файл получен» по ключу; возвращает отписку. */
  onAudioLoaded(key: string, listener: () => void): () => void {
    const set = this.audioListeners.get(key) ?? new Set();
    set.add(listener);
    this.audioListeners.set(key, set);
    return () => { set.delete(listener); if (!set.size) this.audioListeners.delete(key); };
  }

  private audioLoaded(key: string, data: ArrayBuffer): ArrayBuffer {
    for (const listener of this.audioListeners.get(key) ?? []) listener();
    return data;
  }
  private again = false;
  private retry: (() => void) | undefined;
  private failures = 0;

  constructor(private training: TrainingRepository = trainingRepository, private api: WordApi = WORD_API, private report = reportError,
    private now: () => number = () => Date.now(), private locks: LockManager | null | undefined = globalThis.navigator?.locks,
    private intents: StartIntents = startIntents, private later: TrainingLater = LATER) {
    this.store = new WordSessionStore(training.store, report);
    this.audioStore = new WordAudioStore(training.store);
    // Вход подтверждён (в том числе тем же человеком после 401) — очередь слов уходит, как очередь тренировок; выход и
    // 401 отменяют запланированный повтор.
    training.subscribe(() => { if (training.storageStatus() === 'ready') this.requestSync(); else this.planRetry('stop'); });
  }

  storageStatus = () => this.training.storageStatus();

  private isCurrent(owner: TrainingOwner, generation: number) {
    return this.training.activeOwner() === owner && this.training.ownerGeneration() === generation;
  }

  /**
   * Новое занятие. Сначала уходит очередь прошлых — ответы, отметки «Уже знаю» (окно отмены закрывается: человек пошёл
   * дальше) и конец: иначе сервер ещё не знает, что новые слова уже выучены или убраны, и выдаст их снова. Отправка
   * может вернуться и с остатком (5xx, сеть) — тогда старт не идёт: конец прошлых занятий этого экзамена и их отметки
   * должны быть подтверждены сервером.
   */
  async start(exam: Exam, flags: { sound: boolean; microphone: boolean } = { sound: false, microphone: false }): Promise<string> {
    await this.training.whenReady();
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    if (!owner) throw new Error('word session start without session');
    let waiting: boolean;
    try {
      await this.releaseKnown();
      await this.sync();
      waiting = (await this.store.list(owner)).some((s) => s.session.exam === exam
        && (s.finish && !s.finishSent || s.unsentKnown.length > 0 || s.heldKnown.length > 0 || Object.keys(s.lateKnown).length > 0));
    } catch (error) { this.training.wordStorageFailed(error); throw error; }
    if (waiting) throw new WordQueuePendingError();
    let saving = false;
    try {
      // Повтор нажатия после обрыва — с тем же Idempotency-Key: сервер отдаст уже начатое занятие (startIntents.ts). Ключ
      // освобождается, когда занятие на устройстве; уже лежащее здесь (открыли и занимались) add не затирает.
      // Зона — для местного дня: какие знакомые слова «на сегодня», сервер решает по суткам человека (с 04:00).
      const request = { exam, ...flags };
      const params = { tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
      const stored = await this.intents.start(owner.userId, 'words', request, '', async (key) => {
        const session = await this.api.start(request, params, { headers: { 'Idempotency-Key': key } });
        if (!this.isCurrent(owner, generation)) throw new WordSessionOwnerChangedError();
        saving = true;
        const now = this.now();
        const added = await this.store.add(owner, storedWordSession(session, now, now, flags));
        if (!added) throw new WordSessionOwnerChangedError();
        // Уборка — до освобождения ключа: её сбой роняет старт, и повтор должен получить это же занятие, а не новое.
        await this.store.prune(owner);
        return added;
      });
      this.confirmed(stored.session.id);
      // Звук занятия — сразу, пока есть сеть: дальше занятие звучит и без неё. Старт его не ждёт.
      void this.fetchAudio(stored.session.id);
      return stored.session.id;
    } catch (error) {
      if (!(error instanceof WordSessionOwnerChangedError) && generation === this.training.ownerGeneration()) {
        if (saving) this.training.wordStorageFailed(error); else this.training.apiFailed(error, 'words API');
      }
      throw error;
    }
  }

  /**
   * Попытки, отметки «Уже знаю» (и те, что ждут окна отмены) и концы, которых сервер ещё не получил (unsent.ts). Владелец —
   * как у тренировок, и после сбоя хранилища; не прочиталось — ошибка, а не ноль.
   */
  async unsent(): Promise<Unsent> {
    const device = await this.training.deviceOwner();
    if (!device) return NOTHING_UNSENT;
    const sessions = await this.store.list(device.owner, device.kept);
    return { ...NOTHING_UNSENT, results: sessions.filter((s) => s.finish && !s.finishSent).length,
      answers: sessions.reduce((sum, s) => sum + s.unsent.length + s.unsentKnown.length + s.heldKnown.length + Object.keys(s.lateKnown).length, 0) };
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
    let stored: StoredWordSession | undefined;
    try { stored = await this.store.add(fetched.owner, storedWordSession(fetched.session, Date.parse(fetched.session.startedAt), this.now(), deviceFlags(fetched.session))); }
    catch (error) { this.training.wordStorageFailed(error); return undefined; }
    // Законченное на сервере ждёт итога (повторный конец): отправка запускается сразу, а не до следующего события сети.
    if (stored?.finish && !stored.finishSent) this.requestSync();
    return stored;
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
    const server = storedWordSession(fetched.session, Date.parse(fetched.session.startedAt), this.now(), deviceFlags(fetched.session));
    // Сверка что-то записала (копию сервера с концом и поздними отметками, попытки, конец по пройденному) — отправка
    // запускается сразу: итог и отметки не ждут следующего события сети.
    let changed = false;
    try {
      await this.store.update(fetched.owner, id, (local) => {
        const next = this.merge(before, local, server);
        changed = next !== local;
        return next;
      });
    } catch (error) { this.training.wordStorageFailed(error); return; }
    if (changed) this.requestSync();
  }

  /** Сверка одной записи: копия на устройстве (`local`), снимок до запроса (`before`) и ответ сервера. */
  private merge(before: StoredWordSession, local: StoredWordSession, server: StoredWordSession): StoredWordSession {
    if (local.finish) return local;
    if (server.finish) {
      // Закончено на другом устройстве: ответов сервер уже не примет, а свои отметки «Уже знаю» — примет (решение
      // человека о слове). Итог они не меняют (по договору), поэтому уходят отдельной очередью, а не в known копии;
      // итог — серверный: копия повторит конец и сохранит то, что он отдаст.
      const marks = [...local.unsentKnown, ...local.heldKnown].filter((wordId) => server.known[wordId] === undefined);
      return { ...server, startedAtMillis: local.startedAtMillis, sound: local.sound, microphone: local.microphone,
        lateKnown: Object.fromEntries(marks.map((wordId) => [wordId, local.known[wordId]!])) };
    }
    // Попытку, которую сервер уже подтвердил, решает сервер: на ту же (позиция, попытка) могли позже ответить на другом
    // устройстве. Но рассудил он только то, что ушло к нему до запроса и с тех пор не менялось (как `judged` в
    // тренировках): ответ, данный и отправленный, пока шёл запрос, в его снимок мог не попасть. Своя неотправленная
    // остаётся — она уйдёт очередью; попытки, которой здесь нет, берутся с сервера.
    const judged = (key: string) => before.attempts[key] !== undefined && !before.unsent.includes(key) && !local.unsent.includes(key)
      && JSON.stringify(before.attempts[key]) === JSON.stringify(local.attempts[key]);
    const attempts = { ...local.attempts, ...Object.fromEntries(Object.entries(server.attempts).filter(([key]) => !local.attempts[key] || judged(key))) };
    const known = { ...server.known, ...local.known };
    const seen = [...new Set([...local.seen, ...server.seen])].sort((a, b) => a - b);
    const merged = { ...local, attempts, known, seen };
    const same = (a?: StoredWordSession['attempts'][string], b?: StoredWordSession['attempts'][string]) => a !== undefined && b !== undefined && a.value === b.value && a.verdict === b.verdict && a.hinted === b.hinted;
    return Object.keys(attempts).every((key) => same(attempts[key], local.attempts[key])) && Object.keys(known).length === Object.keys(local.known).length
      && seen.length === local.seen.length ? local : finishIfComplete(merged, this.now());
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

  /** Шаг без ответа пройден: «Дальше» на знакомстве (W10), «Дальше» или «Пропустить» на «сказать вслух» (W15–W16). */
  async see(id: string, position: number): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => {
      const kind = s.session.steps[position]?.kind;
      return s.finish || !kind || !ungraded(kind) || s.seen.includes(position) ? s
        : finishIfComplete({ ...s, seen: [...s.seen, position], showing: undefined, touchedAtMillis: now }, now);
    });
    this.requestSync();
  }

  /**
   * «Не могу говорить сейчас» (W16) или устройство не распознаёт речь: все оставшиеся шаги «сказать вслух» этого
   * занятия пройдены, микрофон для занятия выключен. Шаг не оценивается, поэтому на итог это не влияет.
   */
  async skipSpeak(id: string): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => {
      const speak = s.session.steps.filter((step) => step.kind === 'speak' && !s.seen.includes(step.position)).map((step) => step.position);
      return s.finish || (!speak.length && !s.microphone) ? s
        : finishIfComplete({ ...s, seen: [...s.seen, ...speak].sort((a, b) => a - b), microphone: false, showing: undefined, touchedAtMillis: now }, now);
    });
    this.requestSync();
  }

  /**
   * Озвучка занятия на устройство: файлы, которых здесь нет, качаются с сервера (без звука в занятии — ничего).
   * Без сети или с отказом — тихо: кнопка «послушать» попробует ещё раз сама, а диктант без звука пишется по значению.
   */
  fetchAudio(id: string): Promise<void> {
    const running = this.fetchingAudio.get(id);
    if (running) return running;
    const task = this.downloadAudio(id).finally(() => this.fetchingAudio.delete(id));
    this.fetchingAudio.set(id, task);
    return task;
  }

  private async downloadAudio(id: string): Promise<void> {
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    const record = await this.get(id);
    if (!owner || !record?.sound) return;
    let missing: string[];
    // Озвучка на устройстве — запас, а не данные занятия: её сбой (место, закрытое хранилище) — в отчёт, а не «хранилище
    // недоступно» для тренировок и слов.
    try { missing = await this.audioStore.missing(owner, audioKeys(record.session.words)); }
    catch (error) { this.report(error); return; }
    let stop = false;
    const worker = async () => {
      // Вышли или сменили аккаунт посреди докачки — остальное не качаем: следующий запрос получил бы 401, и выход по
      // своей воле выглядел бы как «вход закончился».
      for (let key = missing.shift(); key !== undefined && !stop && this.isCurrent(owner, generation); key = missing.shift()) {
        const result = await this.downloadOne(owner, record.session.exam, key, generation);
        if (result === 'offline' || result === 'halt') stop = true;
      }
    };
    await Promise.all(Array.from({ length: AUDIO_PARALLEL }, worker));
  }

  /**
   * Файл с сервера и, если есть хранилище, — на устройство. 'offline' — нет сети (или ответ не пришёл в срок), 'halt' —
   * сервер отказал так, что остальное качать бессмысленно: вход истёк (401), нет прав (403), просит подождать (429) или
   * сбоит (5xx); отказ уходит общему обработчику API слов (вход, отчёт) один раз, а не по разу на каждый файл.
   */
  private async downloadOne(owner: TrainingOwner | null | undefined, exam: Exam, key: string, generation = this.training.ownerGeneration()): Promise<ArrayBuffer | 'offline' | 'halt' | undefined> {
    let data: ArrayBuffer;
    try { data = await this.api.audio(key, exam); }
    catch (error) {
      if (error instanceof ApiError && error.kind === 'network') return 'offline';
      if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 429 || error.status >= 500)) {
        if (generation === this.training.ownerGeneration()) this.training.apiFailed(error, 'words API');
        return 'halt';
      }
      // Файла нет (переозвучили, слово сняли) — без него; прочее — в отчёт.
      if (!(error instanceof ApiError && PERMANENT.has(error.status))) this.report(error);
      return undefined;
    }
    // Не легло на устройство — файл всё равно отдаётся: сейчас он сыграет, а без сети просто не будет запаса.
    if (owner && this.storageStatus() !== 'unavailable') {
      try { await this.audioStore.put(owner, key, data); } catch (error) { this.report(error); }
    }
    return data;
  }

  /**
   * Файл озвучки для плеера: с устройства, а нет здесь — с сервера (и на устройство). Без хранилища (закрыто, нет
   * владельца) — прямо с сервера: карточке словаря запас на устройстве не нужен. Отказ — почему: без сети или иначе.
   */
  async audio(exam: Exam, key: string): Promise<ArrayBuffer | 'offline' | 'failed'> {
    const owner = this.training.reportOwner();
    if (owner && this.storageStatus() !== 'unavailable') {
      try {
        const stored = await this.audioStore.get(owner, key);
        if (stored) return this.audioLoaded(key, stored);
      } catch (error) { this.report(error); }
    }
    const fetched = await this.downloadOne(owner, exam, key);
    return fetched instanceof ArrayBuffer ? this.audioLoaded(key, fetched) : fetched === 'offline' ? 'offline' : 'failed';
  }

  /**
   * «Уже знаю» на знакомстве (решение Даши 07.12.2026): шаги слова исчезают сразу, а отметка пять секунд ждёт — её можно
   * вернуть (undoKnown). Потом она встаёт в ту же очередь, что ответы: это делает отправка по часам (окно прошло), уход
   * из занятия и старт нового (releaseKnown). Таймер здесь лишь будит отправку; закрытая страница отправит при следующем
   * открытии — время отметки хранится в записи.
   */
  async markKnown(id: string, wordId: string): Promise<void> {
    const now = this.now();
    await this.edit(id, (s) => s.finish || s.known[wordId] !== undefined || !s.session.words.some((w) => w.id === wordId && w.isNew) ? s
      : finishIfComplete({ ...s, known: { ...s.known, [wordId]: new Date(now).toISOString() }, heldKnown: [...s.heldKnown, wordId], showing: undefined, touchedAtMillis: now }, now));
    setTimeout(this.requestSync, KNOWN_UNDO_MS);
  }

  /** «Вернуть» на плашке: слово и его шаги на месте, экран — снова на знакомстве; конец, если уже стоял, снимается. */
  async undoKnown(id: string, wordId: string): Promise<void> {
    await this.edit(id, (s) => {
      if (!s.heldKnown.includes(wordId) || s.finishSent) return s;
      const { [wordId]: _removed, ...known } = s.known;
      const { finish: _finish, ...rest } = s;
      return { ...rest, known, heldKnown: s.heldKnown.filter((held) => held !== wordId), showing: undefined, touchedAtMillis: this.now() };
    });
  }

  /** Окно отмены закрыто досрочно (человек ушёл из занятия или начинает новое): отметки встают в очередь сейчас. */
  async releaseKnown(id?: string): Promise<void> {
    const owner = this.training.reportOwner();
    if (!owner) return;
    for (const record of await this.store.list(owner)) {
      if (record.heldKnown.length && (id === undefined || record.session.id === id)) await this.store.update(owner, record.session.id, release(() => true));
    }
    this.requestSync();
  }

  private async edit(id: string, change: (s: StoredWordSession) => StoredWordSession) {
    const owner = this.training.reportOwner();
    try {
      if (owner && await this.store.update(owner, id, change)) return;
      // Владельца нет или он сменился, пока шла запись (другая вкладка вышла и вошла), — как при старте, это не сбой
      // хранилища: пометка «недоступно» пережила бы перечитывание владельца (training/repository.ts, edit).
      if (!owner || owner !== this.training.reportOwner() || !await this.store.base.owns(owner)) throw new WordSessionOwnerChangedError();
      throw new Error('word session write not saved: owner or record changed');
    } catch (error) {
      if (!(error instanceof WordSessionOwnerChangedError)) this.training.wordStorageFailed(error);
      throw error;
    }
  }

  /**
   * Сервер принял то, что меняет слова человека (старт, отметки «Уже знаю», конец), — сказать экранам этой и соседних
   * вкладок: карточки словаря (inStudy, known) надо перечитать. Своя запись на устройстве этого не значит.
   */
  private confirmed(id: string) { this.store.base.announce({ kind: 'words', ids: [id], confirmed: true }); }

  private holdTimer?: ReturnType<typeof setTimeout>;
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
    let round: Round = 'done';
    await this.locks.request(WORDS_SYNC_LOCK, async () => {
      do { this.again = false; round = await this.syncOnce(); } while (this.again);
    });
    this.planRetry(round);
  }

  /**
   * Сбой сервера откладывает очередь — следующий круг сам, с нарастающей задержкой: иначе попытки и конец занятия
   * ждали бы события online или возврата на вкладку. Новый круг отменяет прежний повтор; всё дошло, нет сети, 401
   * или выход — повтора нет, а задержка снова с начала.
   */
  private planRetry(round: Round) {
    this.retry?.();
    this.retry = undefined;
    if (round !== 'later') { this.failures = 0; return; }
    const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.failures);
    this.failures++;
    this.retry = this.later(() => { this.retry = undefined; this.requestSync(); }, delay);
  }

  /** Под замком данные перечитываются из IndexedDB, поэтому вторая вкладка не повторяет то, что уже подтверждено. */
  private async syncOnce(): Promise<Round> {
    const owner = this.training.activeOwner();
    const generation = this.training.ownerGeneration();
    if (!owner) return 'stop';
    let round: Round = 'done';
    const all = (await this.store.list(owner)).sort((a, b) => a.startedAtMillis - b.startedAtMillis);
    const now = this.now();
    for (const listed of all) {
      const id = listed.session.id;
      // Окно отмены «Уже знаю» прошло — отметка встаёт в очередь (по часам: страница могла закрыться раньше таймера).
      const expired = (wordId: string) => Date.parse(listed.known[wordId]!) + KNOWN_UNDO_MS <= now;
      if (listed.heldKnown.some(expired)) await this.store.update(owner, id, release(expired));
      const record = await this.store.get(owner, id);
      if (!record) continue;
      if (record.unsent.length || record.unsentKnown.length || Object.keys(record.lateKnown).length) {
        const outcome = await this.sendQueue(owner, generation, record);
        if (outcome === 'stop') return 'stop';
        if (outcome === 'later') { round = 'later'; continue; }
      }
      const fresh = await this.store.get(owner, id);
      // Конец — после всех отметок: пока «Уже знаю» можно вернуть, занятие на сервере не закрывается.
      if (fresh?.finish && !fresh.finishSent && !fresh.unsent.length && !fresh.unsentKnown.length && !fresh.heldKnown.length) {
        const finish = fresh.finish;
        const outcome = await this.send(owner, generation, () => this.api.finish(id, finish), async (summary?: WordSessionSummary) => {
          await this.store.update(owner, id, (s) => ({ ...s, finishSent: true, ...(summary && { summary }) }));
          this.confirmed(id);
        });
        if (outcome === 'stop') return 'stop';
        if (outcome === 'later') round = 'later';
      }
    }
    // Окно отмены ещё открыто, а таймера отметки нет (страницу перезагрузили) — проверим снова, когда оно закроется.
    const closing = all.flatMap((s) => s.heldKnown.map((wordId) => Date.parse(s.known[wordId]!) + KNOWN_UNDO_MS)).filter((at) => at > now);
    if (closing.length) {
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(this.requestSync, Math.min(...closing) - now);
    }
    await this.store.prune(owner);
    return round;
  }

  /**
   * Очередь занятия. Отметки «Уже знаю» — отдельной пачкой и первыми: сервер принимает их и после конца занятия (решение
   * человека о слове), а ответы после конца — 409. Попытки — пачками по пределу договора; постоянный отказ пачки — по
   * одной, кроме «занятия нет или оно закончено» (404, 409): тогда очередь этого вида снимается целиком одним отчётом.
   */
  private async sendQueue(owner: TrainingOwner, generation: number, record: StoredWordSession): Promise<Outcome> {
    const id = record.session.id;
    const answers: WordAnswer[] = record.unsent.map((key) => record.attempts[key]!).sort((a, b) => a.position - b.position || a.attempt - b.attempt)
      .map(({ position, attempt, value, hinted, answeredAt }) => ({ position, attempt, value, hinted, answeredAt }));
    const known: WordKnownMark[] = [...record.unsentKnown.map((wordId) => ({ wordId, markedAt: record.known[wordId]! })),
      ...Object.entries(record.lateKnown).map(([wordId, markedAt]) => ({ wordId, markedAt }))];
    const acknowledge = (sent: WordAnswer[], marks: WordKnownMark[]) => async () => {
      const keys = new Set(sent.map((a) => attemptKey(a.position, a.attempt)));
      const ids = new Set(marks.map((m) => m.wordId));
      await this.store.update(owner, id, (s) => ({ ...s, unsent: s.unsent.filter((key) => !keys.has(key)), unsentKnown: s.unsentKnown.filter((wordId) => !ids.has(wordId)),
        lateKnown: Object.fromEntries(Object.entries(s.lateKnown).filter(([wordId]) => !ids.has(wordId))) }));
      if (marks.length) this.confirmed(id);
    };
    const batches: { answers: WordAnswer[]; known: WordKnownMark[] }[] = [];
    if (known.length) batches.push({ answers: [], known });
    // Ответы — пачками до ста и до WORD_BATCH_BYTES тела в UTF-8 (тело — `{"answers":[…]}`, запятая между ответами).
    const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
    const empty = bytes({ answers: [] });
    let batch: WordAnswer[] = [], size = empty;
    for (const answer of answers) {
      const item = bytes(answer);
      if (batch.length && (batch.length === BATCH_ANSWERS || size + 1 + item > WORD_BATCH_BYTES)) {
        batches.push({ answers: batch, known: [] });
        batch = []; size = empty;
      }
      size += item + (batch.length ? 1 : 0);
      batch.push(answer);
    }
    if (batch.length) batches.push({ answers: batch, known: [] });
    let outcome: Outcome = 'done';
    for (const batch of batches) {
      outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: batch.answers, ...(batch.known.length && { known: batch.known }) }),
        acknowledge(batch.answers, batch.known), batch.answers.length + batch.known.length, true);
      if (outcome === 'gone') {
        // Занятия нет или оно закончено: ни одна запись этого вида не пройдёт — снимаем все разом, один отчёт.
        const rest = batch.known.length ? { answers: [], known } : { answers, known: [] };
        await acknowledge(rest.answers, rest.known)();
        outcome = 'done';
        if (batch.answers.length) break;
        continue;
      }
      if (outcome === 'split') {
        // Сервер отклоняет пачку целиком: только отдельный запрос показывает, какая запись неверна.
        const singles = [...batch.known.map((mark) => ({ answers: [], known: [mark] })), ...batch.answers.map((answer) => ({ answers: [answer], known: [] }))];
        for (const single of singles) {
          outcome = await this.send(owner, generation, () => this.api.answers(id, { answers: single.answers, ...(single.known.length && { known: single.known }) }),
            acknowledge(single.answers, single.known), 1, true);
          if (outcome === 'stop' || outcome === 'later') break;
          if (outcome === 'gone') { await acknowledge(single.answers.length ? answers : [], single.known.length ? known : [])(); outcome = 'done'; break; }
        }
      }
      if (outcome === 'stop' || outcome === 'later') return outcome;
    }
    return outcome;
  }

  /** gone — запись занятия (ответы, отметки): «занятия нет или оно закончено» снимает всю очередь этого вида одним отчётом. */
  private async send<T>(owner: TrainingOwner, generation: number, action: () => Promise<T>, done: (result?: T) => Promise<void>, batchSize = 1, gone = false): Promise<Outcome> {
    if (!this.isCurrent(owner, generation) || !await this.store.base.owns(owner)) return 'stop';
    let failure: unknown, result: T | undefined;
    try { result = await action(); } catch (error) { failure = error; }
    if (!this.isCurrent(owner, generation) || !await this.store.base.owns(owner)) return 'stop';
    if (failure === undefined) { await done(result); return 'done'; }
    this.training.apiFailed(failure, 'words sync API');
    if (failure instanceof ApiError) {
      if (failure.kind === 'network' || failure.status === 401) return 'stop';
      if (PERMANENT.has(failure.status)) {
        if (gone && SESSION_GONE.has(failure.status)) { this.report(new Error(`words sync rejected: ${failure.status}`)); return 'gone'; }
        if (batchSize > 1) return 'split';
        this.report(new Error(`words sync rejected: ${failure.status}`));
        await done();
        return 'done';
      }
    }
    return 'later';
  }
}

/** Отметки «Уже знаю», чьё окно отмены закрыто, — в очередь серверу. */
function release(closed: (wordId: string) => boolean) {
  return (s: StoredWordSession): StoredWordSession => ({ ...s, heldKnown: s.heldKnown.filter((wordId) => !closed(wordId)),
    unsentKnown: [...s.unsentKnown, ...s.heldKnown.filter(closed)] });
}

/** Пройдено всё и вердикт закрыт — конец по часам устройства (сервер ограничит его своим «сейчас»). */
function finishIfComplete(s: StoredWordSession, now: number): StoredWordSession {
  return !s.finish && complete(s) ? { ...s, finish: { finishedAt: new Date(now).toISOString() } } : s;
}

export const wordRepository = new WordRepository();

/**
 * Переключатели старта для занятия, пришедшего с сервера (другое устройство, другая оболочка): звук — только если на
 * этом устройстве он не выключен и занятию есть что играть; «сказать вслух» — если его шаги есть и микрофон здесь не
 * выключен. Иначе выключенный здесь звук всё равно звучал бы сам и тянул файлы по мобильной сети.
 */
function deviceFlags(session: WordSession): { sound: boolean; microphone: boolean } {
  return {
    sound: !readPref('noSound') && (session.steps.some((s) => s.kind === 'dictation') || session.words.some((w) => w.audioKey !== undefined)),
    microphone: !readPref('noMicrophone') && session.steps.some((s) => s.kind === 'speak'),
  };
}
