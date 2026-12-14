import { ApiError, type WordAnswerBatch, type WordSession, type StartWordSessionParams, type WordSessionRequest, type WordSessionSummary } from '@greprep/api-client';
import { deleteDB, openDB } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { attemptResult, AUDIO, EPHEMERAL, LACONIC, OBDURATE, voicedSession, WORD_SESSION_ID, wordSession } from '../test/learn';
import { TrainingRepository } from '../training/repository';
import { TrainingStore } from '../training/store';
import { storedWordSession, type StoredWordSession } from './model';
import { attemptKey, buildPlan } from './plan';
import { KNOWN_UNDO_MS, WORD_BATCH_BYTES, WordQueuePendingError, WordRepository, WordSessionOfflineError, WordSessionOwnerChangedError, type WordApi } from './repository';

const NOW = Date.parse('2026-12-07T09:05:00Z');
const opened: { name: string; store: TrainingStore }[] = [];
const summary: WordSessionSummary = { words: [], newCount: 0, reviewedCount: 0, durationSeconds: 60 };
type Later = (run: () => void, ms: number) => () => void;
// Повтор после сбоя сервера в тестах не ставит настоящий таймер; свой планировщик — в тесте повтора.
const NO_LATER: Later = () => () => {};
const make = (name = `words-test-${crypto.randomUUID()}`, locks: LockManager | null = navigator.locks, later: Later = NO_LATER) => {
  const report = vi.fn(); const base = new TrainingStore(name, report); opened.push({ name, store: base });
  const trainingApi = { options: vi.fn(), start: vi.fn(), get: vi.fn(), answers: vi.fn(async () => {}), finish: vi.fn(), report: vi.fn() };
  const training = new TrainingRepository(base, trainingApi, report, () => NOW, locks, undefined, NO_LATER);
  vi.spyOn(training, 'requestSync').mockImplementation(() => {});
  const api = { start: vi.fn(async (_request: WordSessionRequest, _params?: StartWordSessionParams, _options?: RequestInit) => wordSession()), get: vi.fn(async (_id: string) => wordSession()),
    answers: vi.fn(async (_id: string, _batch: WordAnswerBatch) => {}), finish: vi.fn(async () => summary),
    audio: vi.fn(async (key: string, _exam: string) => new TextEncoder().encode(`ID3${key}`).buffer as ArrayBuffer) } satisfies WordApi;
  let now = NOW;
  const repo = new WordRepository(training, api, report, () => now, locks, undefined, later);
  const auto = vi.spyOn(repo, 'requestSync').mockImplementation(() => {});
  return { repo, training, base, api, report, auto, name, tick: (ms: number) => { now += ms; } };
};
type M = ReturnType<typeof make>;
const signedIn = async (m: M, user = 'a') => { await m.training.signedIn(user); return m.training.reportOwner()!; };
const seed = async (m: M, over: Partial<StoredWordSession> = {}, session: WordSession = wordSession()) => {
  const owner = await signedIn(m);
  const stored = { ...storedWordSession(session, NOW), ...over };
  await m.repo.store.put(owner, stored);
  return { owner, stored };
};
const fail = (status: number, kind: 'server' | 'network' | 'contract' = 'server', code = 'fixture') => new ApiError(kind, { status, code, message: code });
/** Отказ с Retry-After (429, 503). */
const waitFor = (status: number, retryAfterMs: number) => new ApiError('server', { status, code: 'fixture', message: 'fixture', retryAfterMs });
const entry = (position: number, attempt = 1) => ({ position, attempt });

afterEach(async () => {
  for (const { store } of opened) await store.close();
  for (const name of new Set(opened.map((s) => s.name))) await deleteDB(name);
  opened.length = 0;
});

describe('начало и чтение', () => {
  test('старт сохраняет занятие целиком и возвращает id; занятие экзамена — активное', async () => {
    const m = make(); await signedIn(m);
    expect(await m.repo.start('gre')).toBe(WORD_SESSION_ID);
    expect(m.api.start).toHaveBeenCalledExactlyOnceWith({ exam: 'gre', sound: false, microphone: false }, { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, { headers: { 'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/) } });
    const saved = await m.repo.get(WORD_SESSION_ID);
    expect(saved).toMatchObject({ startedAtMillis: NOW, touchedAtMillis: NOW, unsent: [], finishSent: false });
    expect((await m.repo.active('gre'))?.session.id).toBe(WORD_SESSION_ID);
    expect(await m.repo.active('toefl')).toBeUndefined();
  });
  test('старт без входа и смена владельца во время старта — отказ; нет слов — ошибка сервера без отчёта', async () => {
    const m = make();
    m.training.pause();
    await expect(m.repo.start('gre')).rejects.toThrow('word session start without session');
    await signedIn(m);
    m.api.start.mockImplementationOnce(async () => { m.training.pause(); return wordSession(); });
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(WordSessionOwnerChangedError);
    // Смена человека — не сбой хранилища и не ошибка сервера: без отчёта, хранилище работает.
    expect(m.report).not.toHaveBeenCalled();
    await signedIn(m);
    expect(m.repo.storageStatus()).toBe('ready');
    m.api.start.mockRejectedValueOnce(fail(409, 'server', 'no_words'));
    await expect(m.repo.start('gre')).rejects.toMatchObject({ code: 'no_words' });
    expect(m.report).not.toHaveBeenCalled();
    m.api.start.mockRejectedValueOnce(fail(500));
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(ApiError);
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words API failed: 500' }));
  });
  test('повтор старта после обрыва идёт с тем же Idempotency-Key, ответ сервера освобождает ключ (HANDOFF «Повтор старта»)', async () => {
    const m = make(); await signedIn(m);
    m.api.start.mockRejectedValueOnce(fail(0, 'network'));
    await expect(m.repo.start('gre', { sound: true, microphone: false })).rejects.toMatchObject({ kind: 'network' });
    await m.repo.start('gre', { sound: true, microphone: false });
    await m.repo.start('gre', { sound: true, microphone: false });
    const keys = m.api.start.mock.calls.map(([, , options]) => new Headers(options?.headers).get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
  test('повтор старта вернул занятие, которое уже на устройстве, — попытки и очередь на месте; не записалось — тот же ключ', async () => {
    const m = make();
    await seed(m, { attempts: { '1/1': attemptResult() }, unsent: ['1/1'] });
    // Очередь перед стартом не дошла: попытка ждёт на устройстве, а сервер отдаёт по ключу то же занятие.
    m.api.answers.mockRejectedValueOnce(fail(503));
    expect(await m.repo.start('gre')).toBe(WORD_SESSION_ID);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: ['1/1'], attempts: { '1/1': attemptResult() } });
    vi.spyOn(m.repo.store, 'add').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
    await expect(m.repo.start('toefl')).rejects.toThrow('connection lost');
    await signedIn(m);
    await m.repo.start('toefl');
    const keys = m.api.start.mock.calls.slice(1).map(([, , options]) => new Headers(options?.headers).get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
  test('активное — незаконченное, с которым работали последним', async () => {
    const m = make(); const owner = await signedIn(m);
    await m.repo.store.put(owner, storedWordSession(wordSession(), NOW, NOW));
    await m.repo.store.put(owner, storedWordSession(wordSession({ id: '00000000-0000-4000-8000-00000000b002' }), NOW, NOW + 5));
    await m.repo.store.put(owner, { ...storedWordSession(wordSession({ id: '00000000-0000-4000-8000-00000000b003' }), NOW, NOW + 9), finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    expect((await m.repo.active('gre'))?.session.id).toBe('00000000-0000-4000-8000-00000000b002');
  });
  test('запись не легла (владелец сменился в ту же минуту) — старт отказывает без отчёта', async () => {
    const m = make(); await signedIn(m);
    vi.spyOn(m.repo.store, 'add').mockResolvedValueOnce(undefined);
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(WordSessionOwnerChangedError);
    expect(m.report).not.toHaveBeenCalled(); expect(m.repo.storageStatus()).toBe('ready');
  });
  test('запись занятия, пока вкладка перечитывает владельца после выхода в другой вкладке, — смена владельца без отчёта', async () => {
    const m = make(); await seed(m); const other = make(m.name);
    await other.training.signedIn('a'); await other.training.signOut();
    await expect.poll(() => m.training.reportOwner()).toBeNull();
    await expect(m.repo.next(WORD_SESSION_ID)).rejects.toBeInstanceOf(WordSessionOwnerChangedError);
    expect(m.repo.storageStatus()).toBe('loading');
    expect(m.report).not.toHaveBeenCalled();
  });
  test('запись занятия от прежнего владельца, отклонённая после смены владельца, не выключает хранилище', async () => {
    // Другая вкладка вышла и вошла тем же аккаунтом, пока шла запись: база исправна, как и при старте выше.
    const m = make(); const { owner, stored } = await seed(m);
    let release = () => {}; const gate = new Promise<void>((resolve) => { release = resolve; });
    const update = m.repo.store.update.bind(m.repo.store);
    vi.spyOn(m.repo.store, 'update').mockImplementationOnce(async (...args) => { await gate; return update(...args); });
    const stale = m.repo.next(WORD_SESSION_ID);
    const other = make(m.name); await other.training.signedIn('a'); await other.training.signOut(); await other.training.signedIn('a');
    const next = other.training.reportOwner()!; expect(next.revision).toBeGreaterThan(owner.revision);
    await other.repo.store.put(next, stored);
    await expect.poll(() => m.training.reportOwner()?.revision).toBe(next.revision);
    release();
    await expect(stale).rejects.toBeInstanceOf(WordSessionOwnerChangedError);
    expect(m.repo.storageStatus()).toBe('ready');
    await m.repo.next(WORD_SESSION_ID);
    expect(await m.repo.get(WORD_SESSION_ID)).toBeDefined();
    expect(m.report).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('word session write not saved') }));
  });
  test('неотправленное занятий: попытки, отметки «Уже знаю» (и в окне отмены) и конец — для «Выйти»', async () => {
    const m = make();
    expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
    await seed(m, { attempts: { '1/1': attemptResult() }, unsent: ['1/1'], known: { [LACONIC]: new Date(NOW).toISOString() }, heldKnown: [LACONIC],
      finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    expect(await m.repo.unsent()).toEqual({ answers: 2, results: 1, reports: 0, essays: 0 });
  });
  test('«Выйти и сохранить»: остаётся занятие с очередью, законченное и отправленное уходит', async () => {
    const m = make();
    const { owner } = await seed(m, { attempts: { '1/1': attemptResult() }, unsent: ['1/1'] });
    await m.repo.store.put(owner, { ...storedWordSession(wordSession({ id: '00000000-0000-4000-8000-00000000b002' }), NOW, NOW), finish: { finishedAt: '2026-12-07T09:04:00Z' }, finishSent: true });
    await m.training.signOut({ keepUnsent: true });
    expect(await m.repo.store.list(owner)).toEqual([]);
    await signedIn(m);
    expect((await m.repo.store.list(owner)).map((s) => s.session.id)).toEqual([WORD_SESSION_ID]);
    // Вход того же человека досылает очередь.
    await m.repo.sync();
    expect(m.api.answers.mock.calls.map(([id, batch]) => [id, batch])).toEqual([[WORD_SESSION_ID, expect.objectContaining({ answers: [expect.objectContaining({ position: 1 })] })]]);
  });
  test('«Ещё занятие» ждёт очередь прошлого: ответы, отметки (окно отмены закрывается) и конец уходят до старта', async () => {
    const m = make();
    await seed(m, { attempts: { '1/1': attemptResult() }, unsent: ['1/1'], known: { [LACONIC]: new Date(NOW).toISOString() }, heldKnown: [LACONIC],
      finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    const order: string[] = [];
    m.api.answers.mockImplementation(async (_id, batch) => { order.push(batch.known ? 'known' : 'answers'); });
    m.api.finish.mockImplementation(async () => { order.push('finish'); return summary; });
    m.api.start.mockImplementation(async () => { order.push('start'); return wordSession({ id: '00000000-0000-4000-8000-00000000b002' }); });
    await m.repo.start('gre');
    expect(order).toEqual(['known', 'answers', 'finish', 'start']);
  });
  test('сервер не принял конец или «Уже знаю» прошлого занятия этого экзамена — новое не начинается, после успеха — начинается', async () => {
    const m = make();
    await seed(m, { known: { [LACONIC]: new Date(NOW).toISOString() }, unsentKnown: [LACONIC], finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    m.api.answers.mockRejectedValueOnce(fail(500));
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(WordQueuePendingError);
    m.api.finish.mockRejectedValueOnce(fail(503));
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(WordQueuePendingError);
    expect(m.api.start).not.toHaveBeenCalled();
    // Ожидание — не сбой хранилища и не отказ старта: отчёт только об ответах сервера на очередь.
    expect(m.repo.storageStatus()).toBe('ready');
    m.api.start.mockResolvedValueOnce(wordSession({ id: '00000000-0000-4000-8000-00000000b002' }));
    expect(await m.repo.start('gre')).toBe('00000000-0000-4000-8000-00000000b002');
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ finishSent: true, unsentKnown: [] });
  });
  test('сбой сервера — очередь слов повторяется сама с нарастающей задержкой; успех сбрасывает; без сети и после выхода — нет', async () => {
    // Иначе попытки и конец занятия ждали бы события online или возврата на вкладку (#67).
    const planned: number[] = [], cancelled: number[] = [];
    let retry: (() => void) | undefined;
    const m = make(undefined, undefined, (run, ms) => { planned.push(ms); retry = run; return () => { cancelled.push(ms); }; });
    const { owner } = await seed(m, { finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    m.api.finish.mockRejectedValue(fail(503));
    await m.repo.sync();
    expect(planned).toEqual([2_000]);
    const syncs = m.auto.mock.calls.length;
    retry!();
    expect(m.auto).toHaveBeenCalledTimes(syncs + 1);
    for (let round = 0; round < 6; round++) await m.repo.sync();
    expect(planned).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(cancelled).toEqual([4_000, 8_000, 16_000, 32_000, 60_000]);
    m.api.finish.mockResolvedValue(summary);
    await m.repo.sync();
    expect(await m.repo.store.get(owner, WORD_SESSION_ID)).toMatchObject({ finishSent: true });
    expect(planned).toHaveLength(7);
    expect(cancelled).toHaveLength(6);
    // Без сети повтора по таймеру нет; после успеха задержка снова с начала.
    await m.repo.store.update(owner, WORD_SESSION_ID, (s) => ({ ...s, known: { [LACONIC]: new Date(NOW).toISOString() }, unsentKnown: [LACONIC] }));
    m.api.answers.mockRejectedValueOnce(fail(0, 'network'));
    await m.repo.sync();
    expect(planned).toHaveLength(7);
    m.api.answers.mockRejectedValueOnce(fail(502));
    await m.repo.sync();
    expect(planned.at(-1)).toBe(2_000);
    // Выход отменяет запланированный повтор.
    const before = cancelled.length;
    await m.training.signOut();
    expect(cancelled).toHaveLength(before + 1);
  });
  test('403 (права кончились) — очередь слов без повтора по таймеру; 429 и 503 — через Retry-After, не дольше минуты (#67)', async () => {
    const planned: number[] = [];
    const m = make(undefined, undefined, (_run, ms) => { planned.push(ms); return () => {}; });
    const { owner } = await seed(m, { finish: { finishedAt: '2026-12-07T09:04:00Z' } });
    m.api.finish.mockRejectedValue(fail(403));
    await m.repo.sync();
    await m.repo.sync();
    expect(planned).toEqual([]);
    expect(await m.repo.store.get(owner, WORD_SESSION_ID)).toMatchObject({ finishSent: false });
    m.api.finish.mockRejectedValueOnce(waitFor(429, 17_000));
    await m.repo.sync();
    m.api.finish.mockRejectedValueOnce(waitFor(503, 3_600_000));
    await m.repo.sync();
    expect(planned).toEqual([17_000, 60_000]);
  });
  test('несданный конец занятия другого экзамена старт не держит', async () => {
    const m = make();
    await seed(m, { finish: { finishedAt: '2026-12-07T09:04:00Z' } }, wordSession({ exam: 'toefl' }));
    m.api.finish.mockRejectedValueOnce(fail(500));
    m.api.start.mockResolvedValueOnce(wordSession({ id: '00000000-0000-4000-8000-00000000b002' }));
    expect(await m.repo.start('gre')).toBe('00000000-0000-4000-8000-00000000b002');
  });
  test('сбой хранилища при отправке очереди перед стартом — старт не идёт', async () => {
    const m = make(); await signedIn(m);
    vi.spyOn(m.repo, 'releaseKnown').mockRejectedValueOnce(new Error('private'));
    await expect(m.repo.start('gre')).rejects.toThrow('private');
    expect(m.api.start).not.toHaveBeenCalled(); expect(m.repo.storageStatus()).toBe('unavailable');
  });
  test('401 при старте — пауза до входа заново', async () => {
    const m = make(); await signedIn(m);
    const unauthorized = vi.fn(); m.training.setUnauthorizedHandler(unauthorized);
    m.api.start.mockRejectedValueOnce(fail(401));
    await expect(m.repo.start('gre')).rejects.toBeInstanceOf(ApiError);
    expect(unauthorized).toHaveBeenCalledOnce();
    expect(m.training.activeOwner()).toBeUndefined();
  });
  test('сбой IndexedDB при старте отключает хранилище с отчётом без содержимого', async () => {
    const m = make(); await signedIn(m);
    vi.spyOn(m.repo.store, 'add').mockRejectedValueOnce(new DOMException('private', 'UnknownError'));
    await expect(m.repo.start('gre')).rejects.toThrow();
    expect(m.repo.storageStatus()).toBe('unavailable');
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words storage failed: UnknownError' }));
    expect(await m.repo.get(WORD_SESSION_ID)).toBeUndefined();
    expect(await m.repo.list()).toEqual([]);
  });
  test('сбой чтения — пустой ответ и хранилище недоступно', async () => {
    const m = make(); await signedIn(m);
    vi.spyOn(m.repo.store, 'list').mockRejectedValueOnce(new Error('private'));
    expect(await m.repo.list()).toEqual([]);
    expect(m.repo.storageStatus()).toBe('unavailable');
    const n = make(); await signedIn(n);
    vi.spyOn(n.repo.store, 'get').mockRejectedValueOnce(new Error('private'));
    expect(await n.repo.get(WORD_SESSION_ID)).toBeUndefined();
    expect(n.repo.storageStatus()).toBe('unavailable');
  });
});

describe('ответы, «Уже знаю» и конец', () => {
  test('ответ: вердикт на устройстве, попытка в очереди, вердикт на экране до «Дальше»', async () => {
    const m = make(); await seed(m);
    await m.repo.see(WORD_SESSION_ID, 0);
    await m.repo.answer(WORD_SESSION_ID, entry(1), 'easy to see');
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.attempts[attemptKey(1, 1)]).toEqual({ position: 1, attempt: 1, value: 'easy to see', hinted: false, answeredAt: new Date(NOW).toISOString(), verdict: 'wrong' });
    expect(s.unsent).toEqual(['1/1']); expect(s.showing).toEqual(entry(1)); expect(s.seen).toEqual([0]);
    expect(m.auto).toHaveBeenCalled();
    // Повтор того же шага, шаг не из плана и знакомство без ответа ничего не меняют.
    await m.repo.answer(WORD_SESSION_ID, entry(1), 'lasting a very short time');
    await m.repo.answer(WORD_SESSION_ID, entry(1, 5), 'lasting a very short time');
    await m.repo.see(WORD_SESSION_ID, 1);
    await m.repo.see(WORD_SESSION_ID, 0);
    expect(await m.repo.get(WORD_SESSION_ID)).toEqual(s);
    await m.repo.next(WORD_SESSION_ID);
    expect((await m.repo.get(WORD_SESSION_ID))?.showing).toBeUndefined();
  });
  test('ответ не из шага — ошибка экрана, хранилище работает', async () => {
    const m = make(); await seed(m);
    await expect(m.repo.answer(WORD_SESSION_ID, entry(1), 'not an option')).rejects.toThrow('word answer does not fit the step');
    await expect(m.repo.answer(WORD_SESSION_ID, entry(0), '')).rejects.toThrow('word answer does not fit the step');
    await expect(m.repo.answer(WORD_SESSION_ID, entry(99), '')).rejects.toThrow('word answer does not fit the step');
    expect(m.repo.storageStatus()).toBe('ready');
  });
  test('подсказка записывается и возвращает шаг в конец', async () => {
    const m = make(); await seed(m);
    await m.repo.answer(WORD_SESSION_ID, entry(4), 'ephemeral', true);
    expect((await m.repo.get(WORD_SESSION_ID))?.attempts['4/1']).toMatchObject({ hinted: true, verdict: 'correct' });
  });
  test('«Уже знаю»: отметка ждёт окно отмены, только у нового слова занятия и один раз', async () => {
    const m = make(); await seed(m);
    await m.repo.markKnown(WORD_SESSION_ID, LACONIC);
    await m.repo.markKnown(WORD_SESSION_ID, LACONIC);
    await m.repo.markKnown(WORD_SESSION_ID, EPHEMERAL);
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.known).toEqual({ [LACONIC]: new Date(NOW).toISOString() });
    expect([s.heldKnown, s.unsentKnown]).toEqual([[LACONIC], []]);
  });
  test('«Вернуть»: слово и шаги на месте, экран на знакомстве, снятый конец; отправленную отметку не вернуть', async () => {
    const m = make();
    const only = wordSession({ words: [wordSession().words[0]!], steps: [{ position: 0, wordId: LACONIC, kind: 'intro' }, { position: 1, wordId: LACONIC, kind: 'write_meaning', sense: 0, prompt: 'лаконичный', accepted: ['laconic'] }] });
    await seed(m, {}, only);
    await m.repo.markKnown(WORD_SESSION_ID, LACONIC);
    expect((await m.repo.get(WORD_SESSION_ID))?.finish).toBeDefined();
    await m.repo.undoKnown(WORD_SESSION_ID, LACONIC);
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s).toMatchObject({ known: {}, heldKnown: [], unsentKnown: [] }); expect(s.finish).toBeUndefined();
    await m.repo.markKnown(WORD_SESSION_ID, LACONIC);
    await m.repo.releaseKnown(WORD_SESSION_ID);
    await m.repo.undoKnown(WORD_SESSION_ID, LACONIC);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ known: { [LACONIC]: expect.any(String) }, unsentKnown: [LACONIC], heldKnown: [] });
  });
  test('окно отмены: отправка не берёт свежую отметку и конец, а по прошествии пяти секунд — берёт', async () => {
    const m = make(); await seed(m, { seen: [0] }); m.auto.mockRestore();
    await m.repo.markKnown(WORD_SESSION_ID, OBDURATE);
    await m.repo.sync();
    expect(m.api.answers).not.toHaveBeenCalled();
    m.tick(KNOWN_UNDO_MS);
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { answers: [], known: [{ wordId: OBDURATE, markedAt: new Date(NOW).toISOString() }] });
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ heldKnown: [], unsentKnown: [] });
    await m.repo.releaseKnown();
    const n = make(); await n.repo.releaseKnown();
  });
  test('окно отмены после перезагрузки: таймера отметки нет — отправка сама назначает проверку на конец окна', async () => {
    const m = make(); await seed(m, { seen: [0], known: { [OBDURATE]: new Date(NOW).toISOString() }, heldKnown: [OBDURATE] });
    m.tick(2000);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await m.repo.sync();
    expect(m.api.answers).not.toHaveBeenCalled();
    const call = timer.mock.calls.find(([, delay]) => delay === KNOWN_UNDO_MS - 2000)!;
    m.auto.mockClear();
    (call[0] as () => void)();
    expect(m.auto).toHaveBeenCalledOnce();
  });
  test('последний шаг: «Дальше» заканчивает занятие; после конца ничего не меняется', async () => {
    const m = make(); await seed(m, { seen: [0, 2] });
    for (const step of wordSession().steps.filter((s) => s.kind !== 'intro')) {
      const value = step.options?.[step.answerIndex!] ?? (step.kind === 'assemble_phrase' ? step.tileOrder!.map((i) => step.tiles![i]).join(' ') : step.accepted![0]!);
      await m.repo.answer(WORD_SESSION_ID, entry(step.position), value);
      await m.repo.next(WORD_SESSION_ID);
    }
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.finish).toEqual({ finishedAt: new Date(NOW).toISOString() });
    await m.repo.next(WORD_SESSION_ID); await m.repo.markKnown(WORD_SESSION_ID, OBDURATE); await m.repo.answer(WORD_SESSION_ID, entry(1), 'easy to see');
    expect(await m.repo.get(WORD_SESSION_ID)).toEqual(s);
  });
  test('«Уже знаю» на последнем слове тоже заканчивает занятие', async () => {
    const m = make();
    const only = wordSession({ words: [wordSession().words[0]!], steps: [{ position: 0, wordId: LACONIC, kind: 'intro' }, { position: 1, wordId: LACONIC, kind: 'write_meaning', sense: 0, prompt: 'лаконичный', accepted: ['laconic'] }] });
    await seed(m, {}, only);
    await m.repo.markKnown(WORD_SESSION_ID, LACONIC);
    expect((await m.repo.get(WORD_SESSION_ID))?.finish).toBeDefined();
    const n = make(); await seed(n, {}, only);
    await n.repo.see(WORD_SESSION_ID, 0);
    expect((await n.repo.get(WORD_SESSION_ID))?.finish).toBeUndefined();
  });
  test('запись без записи на устройстве — отказ и хранилище недоступно; без входа — отказ без сбоя хранилища', async () => {
    const m = make(); await signedIn(m);
    await expect(m.repo.next(WORD_SESSION_ID)).rejects.toThrow('word session write not saved');
    expect(m.repo.storageStatus()).toBe('unavailable');
    const n = make();
    await expect(n.repo.next(WORD_SESSION_ID)).rejects.toBeInstanceOf(WordSessionOwnerChangedError);
    expect(n.repo.storageStatus()).not.toBe('unavailable'); expect(n.report).not.toHaveBeenCalled();
  });
});

describe('очередь', () => {
  const queued = async (m: M) => {
    const { owner, stored } = await seed(m, {
      attempts: { '1/1': attemptResult({ position: 1, value: 'easy to see', verdict: 'wrong' }), '4/1': attemptResult({ position: 4, value: 'ephemeral', answeredAt: '2026-12-07T09:02:00Z' }) },
      unsent: ['4/1', '1/1'], known: { [LACONIC]: '2026-12-07T09:00:30Z' }, unsentKnown: [LACONIC],
    });
    m.auto.mockRestore();
    return { owner, stored };
  };
  test('отметки — своей пачкой первыми, попытки по порядку — следом; обе снимаются с очереди', async () => {
    const m = make(); await queued(m);
    await m.repo.sync();
    expect(m.api.answers.mock.calls).toEqual([[WORD_SESSION_ID, { answers: [], known: [{ wordId: LACONIC, markedAt: '2026-12-07T09:00:30Z' }] }],
      [WORD_SESSION_ID, { answers: [{ position: 1, attempt: 1, value: 'easy to see', hinted: false, answeredAt: '2026-12-07T09:01:00Z' }, { position: 4, attempt: 1, value: 'ephemeral', hinted: false, answeredAt: '2026-12-07T09:02:00Z' }] }]]);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [] });
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
  });
  test('без сети очередь остаётся и уходит позже; 401 — пауза до входа того же человека', async () => {
    const m = make(); await queued(m);
    m.api.answers.mockRejectedValueOnce(fail(0, 'network'));
    await m.repo.sync();
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: ['4/1', '1/1'], unsentKnown: [LACONIC] });
    m.api.answers.mockRejectedValueOnce(fail(401));
    await m.repo.sync();
    expect(m.training.activeOwner()).toBeUndefined();
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
    await m.training.signedIn('a'); await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(4);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [] });
  });
  test('постоянный отказ пачки — по одной: неверная запись уходит из очереди с отчётом, верные отправлены', async () => {
    const m = make(); await queued(m);
    m.api.answers.mockResolvedValueOnce(undefined).mockRejectedValueOnce(fail(400)).mockRejectedValueOnce(fail(400)).mockResolvedValueOnce(undefined);
    await m.repo.sync();
    expect(m.api.answers.mock.calls.map((c) => c[1])).toEqual([
      { answers: [], known: [{ wordId: LACONIC, markedAt: '2026-12-07T09:00:30Z' }] }, { answers: [expect.anything(), expect.anything()] },
      { answers: [expect.objectContaining({ position: 1 })] }, { answers: [expect.objectContaining({ position: 4 })] }]);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [] });
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words sync rejected: 400' }));
  });
  test('постоянный отказ пачки, а отдельная запись ждёт — остальное откладывается до следующего круга', async () => {
    const m = make(); await queued(m);
    // Отметка, отклонённая как неверная (400), уходит из очереди с отчётом; пачка ответов — по одной, первая ждёт (503).
    m.api.answers.mockRejectedValueOnce(fail(400)).mockRejectedValueOnce(fail(400)).mockRejectedValueOnce(fail(503));
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(3);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: ['4/1', '1/1'], unsentKnown: [] });
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'words sync rejected: 400' }));
  });
  test('выход между записями пачки — дальше ничего не отправляется', async () => {
    const m = make(); await queued(m);
    m.api.answers.mockRejectedValueOnce(fail(400)).mockImplementationOnce(async () => { m.training.pause(); });
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
  });
  test('временный отказ откладывает занятие, следующее уходит; сбой сервера — в отчёт', async () => {
    const m = make(); await queued(m);
    const other = { ...storedWordSession(wordSession({ id: '00000000-0000-4000-8000-00000000b002' }), NOW + 1), attempts: { '1/1': attemptResult() }, unsent: ['1/1'] };
    await m.repo.store.put(m.training.reportOwner()!, other);
    m.api.answers.mockRejectedValueOnce(fail(503));
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
    expect(m.api.answers.mock.calls[1]![0]).toBe('00000000-0000-4000-8000-00000000b002');
    m.api.answers.mockReset();
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words sync API failed: 503' }));
    m.api.answers.mockResolvedValueOnce(undefined).mockRejectedValueOnce(fail(429));
    await m.repo.sync();
    expect((await m.repo.get(WORD_SESSION_ID))?.unsent).toHaveLength(2);
  });
  test('конец уходит после очереди; 409 после конца на другом устройстве: отметки приняты, ответы сняты одним отчётом', async () => {
    const m = make(); await queued(m);
    await m.repo.store.update(m.training.reportOwner()!, WORD_SESSION_ID, (s) => ({ ...s, finish: { finishedAt: '2026-12-07T09:04:00Z' } }));
    m.api.answers.mockImplementation(async (_id, batch) => { if (batch.answers.length) throw fail(409, 'server', 'word_session_finished'); });
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
    expect(m.api.finish).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { finishedAt: '2026-12-07T09:04:00Z' });
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [], finishSent: true, summary });
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words sync rejected: 409' }));
    await m.repo.sync(); expect(m.api.finish).toHaveBeenCalledOnce();
  });
  test('занятия нет (404): отметки и ответы сняты по одному отчёту на вид, без поштучных запросов', async () => {
    const m = make(); await queued(m);
    m.api.answers.mockRejectedValue(fail(404));
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
    expect(m.report).toHaveBeenCalledTimes(2);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [] });
  });
  test('отдельная запись после 400 получает 409 — снимается вся очередь этого вида', async () => {
    const m = make();
    await seed(m, { attempts: { '1/1': attemptResult(), '4/1': attemptResult({ position: 4, value: 'ephemeral' }) }, unsent: ['1/1', '4/1'] }); m.auto.mockRestore();
    m.api.answers.mockRejectedValueOnce(fail(400)).mockRejectedValueOnce(fail(409));
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(2);
    expect((await m.repo.get(WORD_SESSION_ID))?.unsent).toEqual([]);
  });
  test('постоянный отказ конца — конец снят с очереди без итога сервера', async () => {
    const m = make(); await seed(m, { finish: { finishedAt: '2026-12-07T09:04:00Z' } }); m.auto.mockRestore();
    m.api.finish.mockRejectedValueOnce(fail(404));
    await m.repo.sync();
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.finishSent).toBe(true); expect(s.summary).toBeUndefined();
  });
  test('больше ста попыток — несколькими пачками', async () => {
    const m = make();
    const attempts = Object.fromEntries(Array.from({ length: 101 }, (_, i) => {
      const position = i < 60 ? 1 : 4, attempt = i < 60 ? i + 1 : i - 59;
      return [attemptKey(position, attempt), attemptResult({ position, attempt, value: position === 1 ? 'easy to see' : 'x', verdict: 'wrong' })];
    }));
    await seed(m, { attempts, unsent: Object.keys(attempts) }); m.auto.mockRestore();
    await m.repo.sync();
    expect(m.api.answers.mock.calls.map((c) => c[1].answers.length)).toEqual([100, 1]);
    expect(m.api.answers.mock.calls.every((c) => c[1].known === undefined)).toBe(true);
  });
  test('длинные ответы делятся по размеру тела: каждый запрос меньше предела keepalive (64 КиБ)', async () => {
    const m = make();
    // Сто ответов по 512 кириллических знаков — около 112 КБ: одной пачкой браузер отклонил бы запрос как сетевой.
    const long = 'я'.repeat(512);
    const attempts = Object.fromEntries(Array.from({ length: 100 }, (_, i) => {
      const position = i < 50 ? 4 : 7, attempt = i % 50 + 1;
      return [attemptKey(position, attempt), attemptResult({ position, attempt, value: long, verdict: 'wrong' })];
    }));
    const known = { [OBDURATE]: '2026-12-07T09:00:40Z' };
    await seed(m, { attempts, unsent: Object.keys(attempts), known, unsentKnown: [OBDURATE] }); m.auto.mockRestore();
    await m.repo.sync();
    const bodies = m.api.answers.mock.calls.map((c) => new TextEncoder().encode(JSON.stringify(c[1])).length);
    expect(bodies.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...bodies)).toBeLessThanOrEqual(WORD_BATCH_BYTES);
    expect(WORD_BATCH_BYTES).toBeLessThan(64 * 1024);
    // Отметки — как прежде, первой пачкой; ответы — все, по порядку, каждый один раз.
    expect(m.api.answers.mock.calls[0]![1]).toEqual({ answers: [], known: [{ wordId: OBDURATE, markedAt: '2026-12-07T09:00:40Z' }] });
    expect(m.api.answers.mock.calls.flatMap((c) => c[1].answers.map((a) => attemptKey(a.position, a.attempt))))
      .toEqual(Object.keys(attempts).sort((a, b) => Number(a.split('/')[0]) - Number(b.split('/')[0]) || Number(a.split('/')[1]) - Number(b.split('/')[1])));
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsent: [], unsentKnown: [] });
  });
  test('две вкладки под Web Lock не отправляют одно дважды', async () => {
    const m = make(); await queued(m);
    const next = make(m.name); await next.training.signedIn('a'); next.auto.mockRestore();
    await Promise.all([m.repo.sync(), next.repo.sync()]);
    // Две пачки (отметки и ответы) — один раз на обе вкладки.
    expect(m.api.answers.mock.calls.length + next.api.answers.mock.calls.length).toBe(2);
  });
  test('запрос во время отправки ставит ещё один круг', async () => {
    const m = make(); await queued(m);
    let release = () => {};
    m.api.answers.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const first = m.repo.sync();
    await expect.poll(() => m.api.answers.mock.calls.length).toBe(1);
    const second = m.repo.sync();
    expect(second).toBe(first);
    release(); await first;
    await expect.poll(() => m.api.answers.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
  test('без Web Locks отправка выключена с отчётом; без входа — ничего', async () => {
    const m = make(undefined, null); await queued(m);
    await m.repo.sync();
    expect(m.api.answers).not.toHaveBeenCalled();
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words sync unavailable: Web Locks missing' }));
    const n = make(); n.auto.mockRestore(); await n.repo.sync();
    expect(n.api.answers).not.toHaveBeenCalled();
  });
  test('выход во время отправки: ответ старого владельца не снимает очередь нового', async () => {
    const m = make(); await queued(m);
    m.api.answers.mockImplementationOnce(async () => { m.training.pause(); });
    await m.repo.sync();
    expect((await m.repo.store.get((await m.base.currentOwner())!, WORD_SESSION_ID))?.unsent).toHaveLength(2);
  });
  test('вход подтверждён — очередь уходит сама', async () => {
    const m = make(); await queued(m);
    const sync = vi.spyOn(m.repo, 'sync');
    m.training.pause(); await m.training.signedIn('a');
    expect(sync).toHaveBeenCalled();
  });
  test('другой аккаунт стирает занятия и сообщает только число потерянного', async () => {
    const m = make(); await queued(m);
    m.training.pause(); await m.training.signedIn('b');
    expect(await m.repo.list()).toEqual([]);
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'words account changed: 3 unsent answers lost' }));
    await m.training.signOut();
    expect(await m.repo.list()).toEqual([]);
  });
});

describe('с сервера', () => {
  const remote = wordSession({ answers: [attemptResult({ position: 1, verdict: 'wrong', value: 'easy to see' }), attemptResult({ position: 3, value: 'лаконичный, немногословный' })],
    known: [{ wordId: OBDURATE, markedAt: '2026-12-07T09:00:40Z' }] });
  test('занятия нет на устройстве — берётся с сервера с попытками, отметками и пройденными знакомствами', async () => {
    const m = make(); await signedIn(m);
    m.api.get.mockResolvedValueOnce(remote);
    const loaded = (await m.repo.load(WORD_SESSION_ID))!;
    expect(loaded).toMatchObject({ unsent: [], unsentKnown: [], seen: [0, 2], known: { [OBDURATE]: '2026-12-07T09:00:40Z' }, touchedAtMillis: NOW, startedAtMillis: Date.parse(remote.startedAt) });
    expect(Object.keys(loaded.attempts)).toEqual(['1/1', '3/1']);
    expect(loaded.session.answers).toEqual([]);
  });
  test('законченное на сервере: загрузка и сверка сами запускают отправку — итог и отметки приходят без внешних событий', async () => {
    const finished = wordSession({ finishedAt: '2026-12-07T09:03:00Z' });
    const m = make(); await signedIn(m); m.auto.mockRestore();
    m.api.get.mockResolvedValueOnce(finished);
    await m.repo.load(WORD_SESSION_ID);
    await expect.poll(async () => (await m.repo.get(WORD_SESSION_ID))?.summary).toEqual(summary);
    expect(m.api.finish).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { finishedAt: '2026-12-07T09:03:00Z' });
    const n = make();
    await seed(n, { known: { [LACONIC]: '2026-12-07T09:00:30Z' }, unsentKnown: [LACONIC] }); n.auto.mockRestore();
    n.api.get.mockResolvedValueOnce(finished);
    await n.repo.reconcile(WORD_SESSION_ID);
    await expect.poll(async () => (await n.repo.get(WORD_SESSION_ID))?.summary).toEqual(summary);
    expect(n.api.answers).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { answers: [], known: [{ wordId: LACONIC, markedAt: '2026-12-07T09:00:30Z' }] });
  });
  test('чужое или удалённое — нет; без сети — своя ошибка; сбой сервера — ошибка с отчётом', async () => {
    const m = make(); await signedIn(m);
    m.api.get.mockRejectedValueOnce(fail(404));
    expect(await m.repo.load(WORD_SESSION_ID)).toBeUndefined();
    m.api.get.mockRejectedValueOnce(fail(0, 'network'));
    await expect(m.repo.load(WORD_SESSION_ID)).rejects.toBeInstanceOf(WordSessionOfflineError);
    m.api.get.mockRejectedValueOnce(fail(502));
    await expect(m.repo.load(WORD_SESSION_ID)).rejects.toBeInstanceOf(ApiError);
    expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'words API failed: 502' }));
    m.training.pause();
    expect(await m.repo.load(WORD_SESSION_ID)).toBeUndefined();
  });
  test('владелец сменился, пока шёл запрос, — копия не сохраняется; сбой записи — хранилище недоступно', async () => {
    const m = make(); await signedIn(m);
    m.api.get.mockImplementationOnce(async () => { m.training.pause(); return remote; });
    expect(await m.repo.load(WORD_SESSION_ID)).toBeUndefined();
    await m.training.signedIn('a');
    vi.spyOn(m.repo.store, 'add').mockRejectedValueOnce(new Error('private'));
    expect(await m.repo.load(WORD_SESSION_ID)).toBeUndefined();
    expect(m.repo.storageStatus()).toBe('unavailable');
  });
  test('сверка: попытки и отметки другого устройства добавляются, свои неотправленные остаются', async () => {
    const m = make();
    await seed(m, { attempts: { '4/1': attemptResult({ position: 4, value: 'ephemeral' }) }, unsent: ['4/1'], showing: entry(4) });
    m.api.get.mockResolvedValueOnce(remote);
    await m.repo.reconcile(WORD_SESSION_ID);
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(Object.keys(s.attempts).sort()).toEqual(['1/1', '3/1', '4/1']);
    expect(s).toMatchObject({ unsent: ['4/1'], known: { [OBDURATE]: '2026-12-07T09:00:40Z' }, seen: [0, 2], showing: entry(4) });
  });
  test('сверка: подтверждённую попытку решает сервер (позже ответили на другом устройстве), неотправленная своя остаётся', async () => {
    const m = make();
    await seed(m, { seen: [0, 2], attempts: {
      '1/1': attemptResult({ position: 1, verdict: 'wrong', value: 'easy to see' }),
      '4/1': attemptResult({ position: 4, verdict: 'wrong', value: 'ephemerall' }) }, unsent: ['4/1'] });
    expect(buildPlan((await m.repo.get(WORD_SESSION_ID))!).map((e) => attemptKey(e.position, e.attempt))).toContain('1/2');
    m.api.get.mockResolvedValueOnce(wordSession({ answers: [attemptResult({ position: 1, value: 'lasting a very short time', answeredAt: '2026-12-07T09:02:00Z' }),
      attemptResult({ position: 4, value: 'ephemeral' })] }));
    await m.repo.reconcile(WORD_SESSION_ID);
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.attempts['1/1']).toMatchObject({ verdict: 'correct', value: 'lasting a very short time' });
    expect(s.attempts['4/1']).toMatchObject({ verdict: 'wrong', value: 'ephemerall' });
    expect(s.unsent).toEqual(['4/1']);
    // Лишнего повтора шага нет: сервер засчитал попытку.
    const plan = buildPlan(s).map((e) => attemptKey(e.position, e.attempt));
    expect(plan).not.toContain('1/2');
    expect(plan).toContain('4/2');
  });
  test('сверка: ответ, данный и подтверждённый, пока шёл запрос, снимок сервера не перетирает', async () => {
    const m = make(); const { owner } = await seed(m, { seen: [0], attempts: { '3/1': attemptResult({ position: 3, verdict: 'wrong', value: 'мимолётный' }) }, unsent: ['3/1'] });
    // Снимок сервера: на 1/1 раньше ответили неверно на другом устройстве, 3/1 этого устройства ещё не дошёл.
    m.api.get.mockImplementationOnce(async () => {
      // Пока шёл запрос: здесь ответили на 1/1 верно, и отправка подтвердила и его, и 3/1 (сервер хранит более поздний).
      await m.repo.store.update(owner, WORD_SESSION_ID, (s) => ({ ...s, unsent: [],
        attempts: { ...s.attempts, '1/1': attemptResult({ position: 1, value: 'lasting a very short time', answeredAt: '2026-12-07T09:02:00Z' }) } }));
      return wordSession({ answers: [attemptResult({ position: 1, verdict: 'wrong', value: 'easy to see' }), attemptResult({ position: 3, value: 'лаконичный, немногословный' })] });
    });
    await m.repo.reconcile(WORD_SESSION_ID);
    const s = (await m.repo.get(WORD_SESSION_ID))!;
    expect(s.attempts['1/1']).toMatchObject({ verdict: 'correct' });
    expect(s.attempts['3/1']).toMatchObject({ verdict: 'wrong', value: 'мимолётный' });
    expect(s.unsent).toEqual([]);
    expect(buildPlan(s).map((e) => attemptKey(e.position, e.attempt))).not.toContain('1/2');
  });
  test('сверка: ничего нового — без записи; закончено там — копия сервера; закончено здесь, нет записи, нет сети — ничего', async () => {
    const m = make(); await seed(m);
    const update = vi.spyOn(m.repo.store, 'update');
    await m.repo.reconcile(WORD_SESSION_ID);
    expect(update).toHaveBeenCalledOnce();
    expect(await m.repo.get(WORD_SESSION_ID)).toEqual(storedWordSession(wordSession(), NOW));
    m.api.get.mockResolvedValueOnce({ ...remote, finishedAt: '2026-12-07T09:03:00Z' });
    await m.repo.reconcile(WORD_SESSION_ID);
    // Итога в копии нет: конец повторится (он идемпотентен) и принесёт итог сервера.
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ finish: { finishedAt: '2026-12-07T09:03:00Z' }, finishSent: false, startedAtMillis: NOW });
    m.api.get.mockClear();
    await m.repo.reconcile(WORD_SESSION_ID);
    await m.repo.reconcile('00000000-0000-4000-8000-00000000b009');
    expect(m.api.get).not.toHaveBeenCalled();
    const n = make(); await seed(n);
    n.api.get.mockRejectedValueOnce(fail(0, 'network'));
    await n.repo.reconcile(WORD_SESSION_ID);
    n.api.get.mockRejectedValueOnce(fail(404));
    await n.repo.reconcile(WORD_SESSION_ID);
    expect(await n.repo.get(WORD_SESSION_ID)).toEqual(storedWordSession(wordSession(), NOW));
  });
  test('сверка: закончено на другом устройстве — свои «Уже знаю» уходят отдельной очередью, итог берётся с сервера', async () => {
    const m = make();
    await seed(m, { known: { [LACONIC]: '2026-12-07T09:00:30Z', [OBDURATE]: '2026-12-07T09:00:40Z' }, unsentKnown: [LACONIC], heldKnown: [OBDURATE] });
    m.api.get.mockResolvedValueOnce(wordSession({ finishedAt: '2026-12-07T09:03:00Z', known: [{ wordId: OBDURATE, markedAt: '2026-12-07T09:00:41Z' }] }));
    const fixed: WordSessionSummary = { ...summary, words: [{ wordId: LACONIC, lemma: 'laconic', translation: 'лаконичный', result: 'again' }] };
    m.api.finish.mockResolvedValueOnce(fixed);
    await m.repo.reconcile(WORD_SESSION_ID);
    // Поздняя отметка итог не меняет: в отметки законченной копии она не попадает, а ждёт отправки отдельно.
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ unsentKnown: [], heldKnown: [], lateKnown: { [LACONIC]: '2026-12-07T09:00:30Z' },
      known: { [OBDURATE]: '2026-12-07T09:00:41Z' }, finish: { finishedAt: '2026-12-07T09:03:00Z' } });
    expect((await m.repo.get(WORD_SESSION_ID))!.known[LACONIC]).toBeUndefined();
    m.auto.mockRestore();
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { answers: [], known: [{ wordId: LACONIC, markedAt: '2026-12-07T09:00:30Z' }] });
    // Итог — закреплённый сервером: повторный конец отдаёт тот же.
    expect(m.api.finish).toHaveBeenCalledExactlyOnceWith(WORD_SESSION_ID, { finishedAt: '2026-12-07T09:03:00Z' });
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ lateKnown: {}, finishSent: true, summary: fixed });
  });
  test('сверка: локальная копия закончилась, пока шёл запрос, — остаётся своей; сбой записи — хранилище недоступно', async () => {
    const m = make(); const { owner } = await seed(m);
    m.api.get.mockImplementationOnce(async () => {
      await m.repo.store.update(owner, WORD_SESSION_ID, (s) => ({ ...s, finish: { finishedAt: '2026-12-07T09:04:00Z' } }));
      return remote;
    });
    await m.repo.reconcile(WORD_SESSION_ID);
    expect((await m.repo.get(WORD_SESSION_ID))?.attempts).toEqual({});
    const n = make(); await seed(n);
    n.api.get.mockResolvedValueOnce(remote);
    vi.spyOn(n.repo.store, 'update').mockRejectedValueOnce(new Error('private'));
    await n.repo.reconcile(WORD_SESSION_ID);
    expect(n.repo.storageStatus()).toBe('unavailable');
  });
});

describe('хранилище', () => {
  test('уборка оставляет три законченных и одно незаконченное, неотправленное — всегда', async () => {
    const m = make(); const owner = await signedIn(m);
    const id = (i: number) => `00000000-0000-4000-8000-0000000c000${i}`;
    for (let i = 1; i <= 5; i++) await m.repo.store.put(owner, { ...storedWordSession(wordSession({ id: id(i) }), NOW + i), finish: { finishedAt: '2026-12-07T09:04:00Z' }, finishSent: true });
    for (let i = 6; i <= 8; i++) await m.repo.store.put(owner, storedWordSession(wordSession({ id: id(i) }), NOW + i));
    await m.repo.store.put(owner, { ...storedWordSession(wordSession({ id: id(9) }), NOW - 1), attempts: { '1/1': attemptResult() }, unsent: ['1/1'] });
    // У другого экзамена своё незаконченное — оно тоже остаётся; «Уже знаю» в окне отмены — тоже.
    await m.repo.store.put(owner, storedWordSession(wordSession({ id: '00000000-0000-4000-8000-0000000c0010', exam: 'toefl' }), NOW - 5));
    await m.repo.store.put(owner, { ...storedWordSession(wordSession({ id: '00000000-0000-4000-8000-0000000c0011' }), NOW - 6), known: { [LACONIC]: 'x' }, heldKnown: [LACONIC] });
    await m.repo.store.prune(owner);
    expect((await m.repo.list()).map((s) => s.session.id).sort()).toEqual([id(3), id(4), id(5), id(8), id(9), '00000000-0000-4000-8000-0000000c0010', '00000000-0000-4000-8000-0000000c0011']);
    const write = vi.spyOn(m.base, 'write');
    await m.repo.store.prune(owner);
    expect(write).not.toHaveBeenCalled();
  });
  test('уборка перепроверяет в транзакции: запись, получившая ответ, остаётся', async () => {
    const m = make(); const owner = await signedIn(m);
    const older = storedWordSession(wordSession({ id: '00000000-0000-4000-8000-0000000c0001' }), NOW);
    await m.repo.store.put(owner, older);
    await m.repo.store.put(owner, storedWordSession(wordSession({ id: '00000000-0000-4000-8000-0000000c0002' }), NOW + 1));
    const list = m.repo.store.list.bind(m.repo.store);
    vi.spyOn(m.repo.store, 'list').mockImplementationOnce(async (o) => {
      const all = await list(o);
      await m.repo.store.update(owner, older.session.id, (s) => ({ ...s, attempts: { '1/1': attemptResult() }, unsent: ['1/1'] }));
      return all;
    });
    await m.repo.store.prune(owner);
    expect(await m.repo.list()).toHaveLength(2);
  });
  test('нечитаемая запись — в карантин с отчётом без содержимого; add не затирает существующее', async () => {
    const m = make(); const owner = await signedIn(m);
    const db = await openDB(m.name); await db.put('wordSessions', { secret: 'private' }, `a/${WORD_SESSION_ID}`); await db.put('wordSessions', 'private', 'a/other'); db.close();
    expect(await m.repo.get(WORD_SESSION_ID)).toBeUndefined();
    expect(await m.repo.list()).toEqual([]);
    expect(m.report).toHaveBeenCalledTimes(2);
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'word session record unreadable' }));
    const inspected = await openDB(m.name);
    try { expect(await inspected.get('quarantine', `words/a/${WORD_SESSION_ID}`)).toEqual({ secret: 'private' }); } finally { inspected.close(); }
    const first = storedWordSession(wordSession(), NOW);
    expect(await m.repo.store.add(owner, first)).toEqual(first);
    expect(await m.repo.store.add(owner, { ...first, touchedAtMillis: NOW + 1 })).toEqual(first);
  });
  test('чужой владелец не читает и не пишет', async () => {
    const m = make(); const owner = await signedIn(m);
    await m.repo.store.put(owner, storedWordSession(wordSession(), NOW));
    m.training.pause(); await m.training.signedIn('b');
    expect(await m.repo.store.get(owner, WORD_SESSION_ID)).toBeUndefined();
    expect(await m.repo.store.list(owner)).toEqual([]);
    expect(await m.repo.store.put(owner, storedWordSession(wordSession(), NOW))).toBe(false);
    expect(await m.repo.store.add(owner, storedWordSession(wordSession(), NOW))).toBeUndefined();
    expect(await m.repo.store.update(owner, WORD_SESSION_ID, (s) => s)).toBe(false);
  });
  test('изменение соседней вкладки приходит событием', async () => {
    const m = make(); const owner = await signedIn(m);
    const next = make(m.name);
    const heard = vi.fn(); next.base.subscribe(heard);
    await m.repo.store.put(owner, storedWordSession(wordSession(), NOW));
    await expect.poll(() => heard.mock.calls.some(([change]) => change.kind === 'words' && change.remote)).toBe(true);
  });
});

// Часть 2 (решения Даши 09.12.2026): флаги старта, озвучка на устройстве, шаги «сказать вслух».
describe('звук и голос', () => {
  const bytes = (buffer: ArrayBuffer | string | undefined) => buffer instanceof ArrayBuffer ? new TextDecoder().decode(buffer) : buffer;
  test('старт со звуком и микрофоном: флаги — серверу и в запись, звук занятия скачивается сам', async () => {
    const m = make(); await signedIn(m);
    m.api.start.mockImplementationOnce(async () => voicedSession());
    await m.repo.start('gre', { sound: true, microphone: true });
    expect(m.api.start).toHaveBeenCalledExactlyOnceWith({ exam: 'gre', sound: true, microphone: true }, { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, { headers: { 'Idempotency-Key': expect.any(String) } });
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ sound: true, microphone: true });
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.api.audio.mock.calls.map(([key]) => key).sort()).toEqual(Object.values(AUDIO).sort());
    // Повтор — только недостающее: всё уже на устройстве.
    m.api.audio.mockClear();
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.api.audio).not.toHaveBeenCalled();
    expect(bytes(await m.repo.audio('gre', AUDIO.laconic))).toBe(`ID3${AUDIO.laconic}`);
  });
  test('без звука звук не качается; без сети — тихо и с остановкой; отказ файла — без него, в отчёт', async () => {
    const m = make();
    await seed(m, { sound: false }, voicedSession());
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.api.audio).not.toHaveBeenCalled();
    const n = make();
    await seed(n, { sound: true }, voicedSession());
    n.api.audio.mockRejectedValue(fail(0, 'network'));
    await n.repo.fetchAudio(WORD_SESSION_ID);
    // Четыре потока — до четырёх попыток, дальше бессмысленно.
    expect(n.api.audio.mock.calls.length).toBeLessThanOrEqual(4);
    expect(n.report).not.toHaveBeenCalled();
    n.api.audio.mockReset();
    n.api.audio.mockImplementation(async (key: string) => { if (key === AUDIO.laconic) throw fail(404); if (key === AUDIO.ephemeral) throw fail(500); return new TextEncoder().encode(key).buffer as ArrayBuffer; });
    await n.repo.fetchAudio(WORD_SESSION_ID);
    expect(n.report).toHaveBeenCalledTimes(1);
    expect(bytes(await n.repo.audio('gre', AUDIO.laconicDefinition))).toBe(AUDIO.laconicDefinition);
  });
  test('файл для плеера: с устройства, иначе с сервера; не достать — undefined', async () => {
    const m = make(); await seed(m, { sound: true }, voicedSession());
    expect(bytes(await m.repo.audio('gre', AUDIO.ephemeral))).toBe(`ID3${AUDIO.ephemeral}`);
    expect(m.api.audio).toHaveBeenCalledTimes(1);
    expect(bytes(await m.repo.audio('gre', AUDIO.ephemeral))).toBe(`ID3${AUDIO.ephemeral}`);
    expect(m.api.audio).toHaveBeenCalledTimes(1);
    m.api.audio.mockRejectedValueOnce(fail(0, 'network'));
    expect(await m.repo.audio('gre', AUDIO.laconic)).toBe('offline');
    m.api.audio.mockRejectedValueOnce(fail(404));
    expect(await m.repo.audio('gre', AUDIO.laconic)).toBe('failed');
  });
  test('звук на устройстве — запас: сбой записи не трогает хранилище тренировок, файл всё равно играет; без владельца — с сервера', async () => {
    const m = make(); const { owner } = await seed(m, { sound: true }, voicedSession());
    const put = vi.spyOn(m.repo.audioStore, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    expect(bytes(await m.repo.audio('gre', AUDIO.ephemeral))).toBe(`ID3${AUDIO.ephemeral}`);
    expect(put).toHaveBeenCalledOnce();
    expect(m.repo.storageStatus()).toBe('ready');
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ name: 'QuotaExceededError' }));
    put.mockRestore();
    vi.spyOn(m.repo.audioStore, 'missing').mockRejectedValueOnce(new Error('fixture read failed'));
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.repo.storageStatus()).toBe('ready');
    expect(await m.repo.audioStore.missing(owner, [AUDIO.ephemeral])).toEqual([AUDIO.ephemeral]);
    m.training.pause();
    expect(bytes(await m.repo.audio('gre', AUDIO.laconic))).toBe(`ID3${AUDIO.laconic}`);
  });
  test('звук: истёкший вход (401) — общему обработчику входа, фоновая докачка встаёт', async () => {
    const m = make(); await seed(m, { sound: true }, voicedSession());
    const failed = vi.spyOn(m.training, 'apiFailed');
    m.api.audio.mockRejectedValue(fail(401, 'server', 'unauthorized'));
    expect(await m.repo.audio('gre', AUDIO.laconic)).toBe('failed');
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }), 'words API');
    m.api.audio.mockClear();
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.api.audio.mock.calls.length).toBeLessThanOrEqual(4);
  });
  test('звук: сбой сервера (5xx) — один раз общему обработчику, докачка встаёт; кнопка — «не загрузился», а не «без сети»', async () => {
    const m = make(); await seed(m, { sound: true }, voicedSession());
    const failed = vi.spyOn(m.training, 'apiFailed');
    m.api.audio.mockRejectedValue(fail(503));
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(m.api.audio.mock.calls.length).toBeLessThanOrEqual(4);
    // По отказу на поток, а не на каждый файл занятия: отчётов — не больше потоков докачки.
    expect(failed.mock.calls.length).toBe(m.api.audio.mock.calls.length);
    expect(m.report.mock.calls.length).toBeLessThanOrEqual(4);
    expect(await m.repo.audio('gre', AUDIO.laconic)).toBe('failed');
  });
  test('звук: вышли посреди докачки — остальное не качается', async () => {
    const m = make(); await seed(m, { sound: true }, voicedSession());
    let calls = 0;
    m.api.audio.mockImplementation(async (key: string) => { calls++; if (calls === 1) m.training.pause(); return new TextEncoder().encode(key).buffer as ArrayBuffer; });
    await m.repo.fetchAudio(WORD_SESSION_ID);
    expect(calls).toBeLessThanOrEqual(4);
  });
  test('занятие с сервера: флаги — по переключателям этого устройства', async () => {
    const m = make(); await signedIn(m);
    m.api.get.mockImplementation(async () => voicedSession());
    localStorage.setItem('greprep.learn.noSound', '1');
    try {
      expect(await m.repo.load(WORD_SESSION_ID)).toMatchObject({ sound: false, microphone: true });
    } finally { localStorage.removeItem('greprep.learn.noSound'); }
  });
  test('«сказать вслух»: «Дальше» проходит шаг, «Не могу говорить» — все оставшиеся; ответа на него нет; итог не меняется', async () => {
    const m = make(); await seed(m, { microphone: true }, voicedSession());
    const speak = voicedSession().steps.filter((s) => s.kind === 'speak').map((s) => s.position);
    await m.repo.see(WORD_SESSION_ID, speak[0]!);
    expect((await m.repo.get(WORD_SESSION_ID))!.seen).toContain(speak[0]);
    await expect(m.repo.answer(WORD_SESSION_ID, entry(speak[1]!), 'ephemeral')).rejects.toThrow('word answer does not fit the step');
    await m.repo.skipSpeak(WORD_SESSION_ID);
    const after = (await m.repo.get(WORD_SESSION_ID))!;
    expect(speak.every((position) => after.seen.includes(position))).toBe(true);
    expect(after.microphone).toBe(false);
    // Шаг, который не «сказать» и не знакомство, так не проходится.
    await m.repo.see(WORD_SESSION_ID, 1);
    expect((await m.repo.get(WORD_SESSION_ID))!.seen).not.toContain(1);
  });
  test('занятие с другого устройства: флаги — по шагам; сверка оставляет свои флаги', async () => {
    const stored = storedWordSession(voicedSession(), NOW);
    expect(stored).toMatchObject({ sound: true, microphone: true });
    expect(storedWordSession(wordSession(), NOW)).toMatchObject({ sound: false, microphone: false });
    const m = make(); await seed(m, { sound: false, microphone: false }, voicedSession());
    m.api.get.mockImplementationOnce(async () => voicedSession({ finishedAt: '2026-12-07T09:30:00Z' }));
    await m.repo.reconcile(WORD_SESSION_ID);
    expect(await m.repo.get(WORD_SESSION_ID)).toMatchObject({ sound: false, microphone: false });
  });
  test('уборка убирает озвучку, не нужную оставшимся занятиям; нужную оставляет', async () => {
    const m = make(); const { owner } = await seed(m, { sound: true }, voicedSession());
    await m.repo.fetchAudio(WORD_SESSION_ID);
    await m.repo.audioStore.put(owner, '9'.repeat(64), new ArrayBuffer(1));
    await m.repo.store.prune(owner);
    expect(await m.repo.audioStore.missing(owner, [...Object.values(AUDIO), '9'.repeat(64)])).toEqual(['9'.repeat(64)]);
  });
});
