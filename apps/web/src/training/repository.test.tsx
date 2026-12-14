import { ApiError, type GivenAnswer, type QuestionReport, type TrainingRequest, type TrainingSession } from '@greprep/api-client';
import { deleteDB } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { givenAnswer, savedTraining, trainingOptions, trainingSession } from '../test/training';
import { TrainingOfflineError, TrainingRepository } from './repository';
import { storedTraining, type StoredTraining } from './model';
import { TrainingMissingError, TrainingOwnerChangedError, TrainingStore, TrainingStorageBlockedError } from './store';

const opened: { name: string; store: TrainingStore }[] = [];
const NOW = Date.parse('2026-10-06T09:00:00Z');
const request = { exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 3, mode: 'practice' } as const;
type Later = (run: () => void, ms: number) => () => void;
// Повтор после сбоя сервера в тестах не ставит настоящий таймер; свой планировщик — в тесте повтора.
const NO_LATER: Later = () => () => {};
const make = (name = `queue-test-${crypto.randomUUID()}`, locks: LockManager | null = navigator.locks, later: Later = NO_LATER) => {
  const report = vi.fn(); const store = new TrainingStore(name, report); opened.push({ name, store });
  const api = { options: vi.fn(async () => trainingOptions()), start: vi.fn(async (_request: TrainingRequest, _options?: RequestInit) => trainingSession()), get: vi.fn(async (_id: string) => trainingSession()), answers: vi.fn(async (_id: string, _body: unknown, _options?: RequestInit) => {}),
    finish: vi.fn(async () => ({ correct: 1, total: 3, unanswered: 2, durationSeconds: 90, review: [] })), report: vi.fn(async (_id: string, _body: QuestionReport) => {}) };
  const repo = new TrainingRepository(store, api, report, () => NOW, locks, undefined, later);
  const auto = vi.spyOn(repo, 'requestSync').mockImplementation(() => {});
  return { repo, store, api, report, auto, name };
};
const seed = async (m: ReturnType<typeof make>, id = trainingSession().id, finish = false) => {
  await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
  const t = { ...savedTraining(id, NOW), answers: { 0: givenAnswer() }, unsent: [0],
    ...(finish && { finish: { finishedAt: '2026-10-06T09:01:00Z', timedOut: false } }) };
  await m.store.put(owner, t); return { owner, t };
};
const fail = (status: number, kind: 'server' | 'network' | 'contract' = 'server') => new ApiError(kind, { status, code: 'fixture', message: 'fixture' });
/** Отказ с Retry-After (429, 503). */
const waitFor = (status: number, retryAfterMs: number) => new ApiError('server', { status, code: 'fixture', message: 'fixture', retryAfterMs });
const deferred = () => { let resolve = () => {}; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };

const complaint = { kind: 'explanation', text: 'synthetic private complaint', trainingId: trainingSession().id } as const;
const questionId = trainingSession().items[0]!.question.id;
test('потерянный ответ жалобы: повтор после открытия содержит тот же reportId и не создаёт дубль', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  const pending = (await m.store.reports(m.repo.reportOwner()!))[0]!;
  const committed = new Map<string, QuestionReport>();
  const accept = async (_id: string, body: QuestionReport) => {
    const id = body.reportId ?? crypto.randomUUID();
    const previous = committed.get(id);
    if (previous) expect(body).toEqual(previous);
    committed.set(id, body);
  };
  m.api.report.mockImplementationOnce(async (id, body) => { await accept(id, body); throw fail(0, 'network'); });
  await m.repo.sync();
  expect(committed.size).toBe(1); expect(await m.store.reports(m.repo.reportOwner()!)).toHaveLength(1);
  const next = make(m.name); next.api.report.mockImplementation(accept);
  await next.repo.signedIn('a'); await next.repo.sync(); await next.repo.sync();
  expect(next.api.report).toHaveBeenCalledExactlyOnceWith(questionId, { ...complaint, reportId: pending.id });
  expect(committed.size).toBe(1); expect(await next.store.reports(next.repo.reportOwner()!)).toEqual([]);
});

test('report_id_conflict — постоянная ошибка без повторов и без текста жалобы в диагностике', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  m.api.report.mockRejectedValueOnce(new ApiError('server', { status: 409, code: 'report_id_conflict', message: complaint.text }));
  await m.repo.sync(); await m.repo.sync();
  expect(m.api.report).toHaveBeenCalledTimes(1); expect(await m.store.reports(m.repo.reportOwner()!)).toEqual([]);
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training report rejected: 409' }));
});
test('жалоба сохраняется без сети, переживает открытие и отправляется позже', async () => {
  const m = make(); await m.repo.signedIn('a');
  await m.repo.recordReport(questionId, complaint);
  m.api.report.mockRejectedValueOnce(fail(0, 'network'));
  await m.repo.sync();
  const next = make(m.name); await next.repo.signedIn('a'); await next.repo.sync();
  expect(next.api.report).toHaveBeenCalledExactlyOnceWith(questionId, expect.objectContaining({ ...complaint, reportId: expect.any(String) }));
  await m.repo.sync(); expect(m.api.report).toHaveBeenCalledTimes(1);
  expect(m.report).not.toHaveBeenCalled();
});
for (const status of [400, 404, 409, 410, 422]) test(`жалоба: ${status} удаляется и сообщается без текста`, async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  m.api.report.mockRejectedValueOnce(new ApiError('server', { status, code: complaint.text, message: complaint.text }));
  await m.repo.sync(); await m.repo.sync();
  expect(m.api.report).toHaveBeenCalledTimes(1);
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: `training report rejected: ${status}` }));
});
for (const status of [403, 408, 429, 500, 503]) test(`жалоба: ${status} ждёт, следующая уходит`, async () => {
  const m = make(); await m.repo.signedIn('a');
  await m.repo.recordReport(questionId, complaint); await m.repo.recordReport(questionId, { kind: 'question' });
  m.api.report.mockRejectedValueOnce(fail(status)); await m.repo.sync();
  expect(m.api.report).toHaveBeenCalledTimes(2);
  await m.repo.sync(); expect(m.api.report).toHaveBeenCalledTimes(3);
  expect(m.api.report).toHaveBeenLastCalledWith(questionId, expect.objectContaining({ ...complaint, reportId: expect.any(String) }));
});
test('жалоба: 401 ждёт входа того же человека, выход стирает очередь', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  m.api.report.mockRejectedValueOnce(fail(401)); await m.repo.sync(); await m.repo.sync();
  expect(m.api.report).toHaveBeenCalledTimes(1);
  await m.repo.signedIn('a'); await m.repo.sync(); expect(m.api.report).toHaveBeenCalledTimes(2);
  await m.repo.recordReport(questionId, complaint); await m.repo.signOut();
  await m.repo.signedIn('a'); await m.repo.sync(); expect(m.api.report).toHaveBeenCalledTimes(2);
});
test('жалоба: другой аккаунт стирает старую очередь и сообщает только число', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  m.repo.pause(); await m.repo.signedIn('b'); await m.repo.sync();
  expect(m.api.report).not.toHaveBeenCalled();
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training account changed: 1 unsent reports lost' }));
});
test('жалоба: Web Locks двух вкладок не дублирует отправку', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.repo.recordReport(questionId, complaint);
  const next = make(m.name); await next.repo.signedIn('a');
  await Promise.all([m.repo.sync(), next.repo.sync()]);
  expect(m.api.report.mock.calls.length + next.api.report.mock.calls.length).toBe(1);
});

test('две очереди одной сессии удерживают отправку до последней записи, другие сессии уходят', async () => {
  const m = make(); const { t } = await seed(m);
  const other = await seed(m, '00000000-0000-4000-8000-000000000101');
  const first = m.repo.holdSync(t.session.id), second = m.repo.holdSync(t.session.id);
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenCalledExactlyOnceWith(other.t.session.id, { answers: [givenAnswer()] });
  first(); first();
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenCalledTimes(1);
  second(); await m.repo.sync();
  expect(m.api.answers).toHaveBeenNthCalledWith(2, t.session.id, { answers: [givenAnswer()] });
});
afterEach(async () => { for (const { store } of opened) await store.close(); for (const name of new Set(opened.map((s) => s.name))) await deleteDB(name); opened.length = 0; });

test('постоянный отказ пачки проверяет ответы отдельно и не теряет верный при временном отказе', async () => {
  const m = make(); const { owner, t } = await seed(m);
  const second = givenAnswer({ position: 1 });
  await m.store.put(owner, { ...t, answers: { 0: givenAnswer(), 1: second }, unsent: [0, 1] });
  m.api.answers.mockRejectedValueOnce(fail(400)).mockResolvedValueOnce(undefined).mockRejectedValueOnce(fail(429));
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenCalledTimes(3);
  expect((await m.repo.get(t.session.id))?.unsent).toEqual([1]);
  expect(m.report).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'training sync rejected: 400' }));
  m.api.answers.mockRejectedValueOnce(fail(422)); await m.repo.sync();
  expect((await m.repo.get(t.session.id))?.unsent).toEqual([]);
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training sync rejected: 422' }));
});

test('неверный ответ пачки отклоняется отдельно, а верный отправляется', async () => {
  const m = make(); const { owner, t } = await seed(m);
  await m.store.put(owner, { ...t, answers: { 0: givenAnswer(), 1: givenAnswer({ position: 1 }) }, unsent: [0, 1] });
  m.api.answers.mockRejectedValueOnce(fail(400)).mockRejectedValueOnce(fail(400)).mockResolvedValueOnce(undefined);
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenNthCalledWith(2, t.session.id, { answers: [givenAnswer()] });
  expect(m.api.answers).toHaveBeenNthCalledWith(3, t.session.id, { answers: [givenAnswer({ position: 1 })] });
  expect((await m.repo.get(t.session.id))?.unsent).toEqual([]);
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training sync rejected: 400' }));
});

test('чтение недоступного устройства сообщается; остальное приложение может работать', async () => {
  const m = make(); await seed(m);
  vi.spyOn(m.store, 'list').mockRejectedValueOnce(new DOMException('private', 'SecurityError'));
  expect(await m.repo.list()).toEqual([]); expect(m.repo.storageStatus()).toBe('unavailable');
  expect(await m.repo.options('gre')).toEqual(trainingOptions());
  await m.repo.signedIn('a'); vi.spyOn(m.store, 'get').mockRejectedValueOnce(new DOMException('private', 'QuotaExceededError'));
  expect(await m.repo.get(trainingSession().id)).toBeUndefined(); expect(m.repo.storageStatus()).toBe('unavailable');
  expect(m.report).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('private') }));
});

test('«Продолжить» перечитывает изменённую запись, а остальные тренировки повторно не разбирает', async () => {
  const m = make(); await seed(m); const list = vi.spyOn(m.store, 'list');
  expect((await m.repo.active())?.position).toBe(0);
  await m.repo.moveTo(trainingSession().id, 2); expect((await m.repo.active())?.position).toBe(2);
  expect(list).toHaveBeenCalledTimes(1);
  await m.repo.finish(trainingSession().id, false); expect(await m.repo.active()).toBeUndefined();
  expect(await m.repo.active()).toBeUndefined(); expect(list).toHaveBeenCalledTimes(2);
});

test('после выхода и входа того же аккаунта в другой вкладке принимается новая ревизия', async () => {
  const m = make(); const { owner } = await seed(m);
  const other = make(m.name); await other.repo.signedIn('a'); await other.repo.signOut(); await other.repo.signedIn('a');
  const next = await other.store.signIn('a'); expect(next.revision).toBeGreaterThan(owner.revision);
  await other.store.put(next, savedTraining(trainingSession().id, NOW));
  await expect.poll(async () => {
    try { await m.repo.moveTo(trainingSession().id, 2); return (await m.repo.get(trainingSession().id))?.position; }
    catch { return undefined; } // Сигнал второй вкладки ещё может идти; ожидаем принятия ревизии.
  }).toBe(2);
  await m.repo.answer(trainingSession().id, givenAnswer()); await m.repo.finish(trainingSession().id, false);
  expect(await other.store.get(next, trainingSession().id)).toMatchObject({ position: 2, unsent: [0], finish: { timedOut: false } });
});

test('запись прежнего владельца, завершённая после смены владельца, не делает хранилище недоступным', async () => {
  // Касание пришлось на миг, когда другая вкладка вышла и вошла тем же аккаунтом: запись шла от прежней ревизии и
  // не прошла уже после того, как вкладка приняла новую. Раньше это помечало хранилище недоступным насовсем: экран
  // «Хранилище недоступно», а get отдавал пустоту, хотя база исправна (так падал тест выше в CI 09.12.2026).
  const m = make(); const { owner } = await seed(m);
  const gate = deferred(); const update = m.store.update.bind(m.store);
  vi.spyOn(m.store, 'update').mockImplementationOnce(async (...args) => { await gate.promise; return update(...args); });
  const stale = m.repo.moveTo(trainingSession().id, 1);
  const other = make(m.name); await other.repo.signedIn('a'); await other.repo.signOut(); await other.repo.signedIn('a');
  const next = await other.store.signIn('a'); expect(next.revision).toBeGreaterThan(owner.revision);
  await other.store.put(next, savedTraining(trainingSession().id, NOW));
  await expect.poll(() => m.repo.reportOwner()?.revision).toBe(next.revision);
  gate.resolve();
  await expect(stale).rejects.toBeInstanceOf(TrainingOwnerChangedError);
  expect(m.repo.storageStatus()).toBe('ready');
  await m.repo.moveTo(trainingSession().id, 2);
  expect((await m.repo.get(trainingSession().id))?.position).toBe(2);
  expect(m.report).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('training write not saved') }));
});

test('ранний сигнал другой вкладки не вытесняет поздний: после выхода и входа тем же аккаунтом вкладка принимает вход', async () => {
  const m = make(); await seed(m);
  // Чтение по сигналу выхода видит «никого» и отвечает, когда сигналы входа и записи уже пришли, а их чтения —
  // только после него: так на медленной машине ранний ответ опережает поздний.
  const real = m.store.currentOwner.bind(m.store); const gate = deferred(); const firstDone = deferred(); let calls = 0;
  vi.spyOn(m.store, 'currentOwner').mockImplementation(async () => {
    if (++calls === 1) { const stale = await real(); await gate.promise; firstDone.resolve(); return stale; }
    await firstDone.promise; await new Promise((resolve) => setTimeout(resolve, 0)); return real();
  });
  const other = make(m.name); await other.repo.signedIn('a'); await other.repo.signOut();
  await expect.poll(() => calls).toBe(1);
  await other.repo.signedIn('a'); const next = await other.store.signIn('a');
  await other.store.put(next, savedTraining(trainingSession().id, NOW));
  await new Promise((resolve) => setTimeout(resolve, 50));
  gate.resolve();
  await expect.poll(async () => {
    try { await m.repo.moveTo(trainingSession().id, 2); return (await m.repo.get(trainingSession().id))?.position; }
    catch { return undefined; }
  }).toBe(2);
  expect(m.repo.storageStatus()).toBe('ready');
});

test('непринятая запись из-за другой ревизии бросает ошибку, но хранилище исправно', async () => {
  // Запись не теряется молча: экран покажет, что действие не сохранилось. Это смена владельца, а не сбой базы:
  // потерю неотправленного другой вкладке уже сообщил вход ('training account changed').
  const m = make(); await seed(m); const other = make(m.name);
  await other.repo.signedIn('b');
  await expect(m.repo.moveTo(trainingSession().id, 1)).rejects.toBeInstanceOf(TrainingOwnerChangedError);
  expect(m.repo.storageStatus()).not.toBe('unavailable');
  expect(m.report).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('training write not saved') }));
});

test('запись, пока вкладка перечитывает владельца после выхода в другой вкладке, — смена владельца, а не сбой', async () => {
  const m = make(); await seed(m); const other = make(m.name);
  await other.repo.signedIn('a'); await other.repo.signOut();
  await expect.poll(() => m.repo.reportOwner()).toBeNull();
  await expect(m.repo.moveTo(trainingSession().id, 1)).rejects.toBeInstanceOf(TrainingOwnerChangedError);
  expect(m.repo.storageStatus()).toBe('loading');
  expect(m.report).not.toHaveBeenCalled();
});

// Обзор 10.12.2026 (4а, п. 4): исчезнувшую запись чаще всего убрала уборка соседней вкладки — это «тренировки нет на
// устройстве», а не сбой хранилища, выключающий все тренировки. Отчёт остаётся: так видно и вытеснение данных браузером.
test('запись в исчезнувшую тренировку — «нет на устройстве» с отчётом, остальные тренировки работают', async () => {
  const m = make(); await seed(m);
  await expect(m.repo.moveTo('00000000-0000-4000-8000-0000000000ff', 1)).rejects.toBeInstanceOf(TrainingMissingError);
  expect(m.repo.storageStatus()).toBe('ready');
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training record missing on write' }));
});

test('новый вход того же человека ждёт очистки после явного выхода', async () => {
  const m = make(); await seed(m); const held = deferred();
  const clear = m.store.signOut.bind(m.store);
  const signOut = vi.spyOn(m.store, 'signOut').mockImplementationOnce(async (owner) => { await held.promise; await clear(owner); });
  const leaving = m.repo.signOut();
  await expect.poll(() => signOut.mock.calls.length).toBe(1);
  const entering = m.repo.signedIn('a');
  held.resolve(); await Promise.all([leaving, entering]);
  await expect(m.repo.start({ ...request, questionTypes: [...request.questionTypes] })).resolves.toBe(trainingSession().id);
});

test('опции объявляют реализованные типы и passage; старт скачивает всё и сохраняет до открытия', async () => {
  const m = make(); await m.repo.signedIn('a'); expect(await m.repo.options('gre')).toEqual(trainingOptions());
  expect(m.api.options).toHaveBeenCalledWith({ exam: 'gre', types: ['text_completion', 'sentence_equivalence', 'quantitative_comparison', 'multiple_choice', 'multiple_choice_multi', 'numeric_entry', 'select_in_passage'] }, { signal: undefined });
  const id = await m.repo.start({ ...request, questionTypes: [...request.questionTypes] });
  expect(await m.repo.get(id)).toEqual(savedTraining(id, NOW));
  expect((await m.repo.active())?.session.id).toBe(id);
});
test('до входа и после выхода нет тренировок и отправки', async () => {
  const m = make(); expect(await m.repo.list()).toEqual([]); expect(await m.repo.get('none')).toBeUndefined();
  await expect(m.repo.start({ ...request, questionTypes: [...request.questionTypes] })).rejects.toThrow('without session');
  // Без владельца несохранённое действие тоже отклоняется, а очередь ничего не отправляет.
  await expect(m.repo.moveTo('none', 0)).rejects.toThrow();
  await m.repo.sync(); await m.repo.signOut(); expect(m.api.answers).not.toHaveBeenCalled();
});
test('сбой сервера — повтор с нарастающей задержкой до потолка; успех сбрасывает; без сети и после выхода — нет', async () => {
  // Иначе после 502/503 итог показывал бы «Отправляем…», пока человек не переключит вкладку (#67).
  const planned: number[] = [], cancelled: number[] = [];
  let retry: (() => void) | undefined;
  const m = make(undefined, undefined, (run, ms) => { planned.push(ms); retry = run; return () => { cancelled.push(ms); }; });
  const { owner } = await seed(m);
  m.api.answers.mockRejectedValue(fail(503));
  await m.repo.sync();
  expect(planned).toEqual([2_000]);
  const syncs = m.auto.mock.calls.length;
  retry!();
  expect(m.auto).toHaveBeenCalledTimes(syncs + 1);
  for (let round = 0; round < 6; round++) await m.repo.sync();
  expect(planned).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  // Новый круг до срока отменяет прежний повтор.
  expect(cancelled).toEqual([4_000, 8_000, 16_000, 32_000, 60_000]);
  m.api.answers.mockResolvedValue(undefined);
  await m.repo.sync();
  expect((await m.store.get(owner, trainingSession().id))!.unsent).toEqual([]);
  expect(planned).toHaveLength(7);
  expect(cancelled).toHaveLength(6);
  // Конец и жалоба после сбоя сервера тоже повторяются сами.
  await m.store.update(owner, trainingSession().id, (t) => ({ ...t, finish: { finishedAt: '2026-10-06T09:01:00Z', timedOut: false } }));
  m.api.finish.mockRejectedValueOnce(fail(502));
  await m.repo.sync();
  expect(planned.at(-1)).toBe(2_000);
  await m.repo.sync();
  expect((await m.store.get(owner, trainingSession().id))!.finishSent).toBe(true);
  await m.repo.recordReport(questionId, complaint);
  m.api.report.mockRejectedValueOnce(fail(500));
  await m.repo.sync();
  expect(planned).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 2_000, 2_000]);
  // Без сети повтора по таймеру нет — круг запустит событие online.
  m.api.report.mockRejectedValueOnce(fail(0, 'network'));
  await m.repo.sync();
  expect(planned).toHaveLength(9);
  // Выход отменяет запланированный повтор.
  m.api.report.mockRejectedValueOnce(fail(503));
  await m.repo.sync();
  expect(planned).toHaveLength(10);
  const before = cancelled.length;
  await m.repo.signOut();
  expect(cancelled).toHaveLength(before + 1);
});
test('403 (права кончились) — повтора по таймеру нет, ответы ждут; 429 и 503 — через Retry-After, не дольше минуты (#67)', async () => {
  const planned: number[] = [];
  const m = make(undefined, undefined, (_run, ms) => { planned.push(ms); return () => {}; });
  const { owner } = await seed(m);
  m.api.answers.mockRejectedValue(fail(403));
  await m.repo.sync();
  await m.repo.sync();
  expect(planned).toEqual([]);
  expect((await m.store.get(owner, trainingSession().id))!.unsent).not.toEqual([]);
  m.api.answers.mockRejectedValueOnce(waitFor(429, 17_000));
  await m.repo.sync();
  m.api.answers.mockRejectedValueOnce(waitFor(503, 3_600_000));
  await m.repo.sync();
  expect(planned).toEqual([17_000, 60_000]);
});
test('ответы отправляются перед концом, подтверждённое не повторяется', async () => {
  const m = make(); const { owner, t } = await seed(m, undefined, true);
  await m.repo.sync(); await m.repo.sync(); expect(m.api.answers).toHaveBeenCalledTimes(1); expect(m.api.finish).toHaveBeenCalledTimes(1);
  expect(m.api.answers.mock.invocationCallOrder[0]).toBeLessThan(m.api.finish.mock.invocationCallOrder[0] ?? 0);
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [], finishSent: true });
  expect(await m.repo.active()).toBeUndefined();
});
for (const status of [400, 404, 409, 410, 422]) for (const what of ['answers', 'finish'] as const) test(`${what}: ${status} удаляется из очереди и сообщает отказ`, async () => {
  const m = make(); const { owner, t } = await seed(m, undefined, true);
  m.api[what].mockRejectedValueOnce(fail(status)); await m.repo.sync(); await m.repo.sync();
  expect(m.api[what]).toHaveBeenCalledTimes(1); expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: `training sync rejected: ${status}` }));
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [], finishSent: true });
});
for (const status of [403, 408, 429, 500, 503]) for (const what of ['answers', 'finish'] as const) test(`${what}: ${status} ждёт, остальные тренировки уходят`, async () => {
  const m = make(); const { owner, t } = await seed(m, undefined, true);
  const second = { ...t, session: { ...t.session, id: '00000000-0000-4000-8000-000000000101' }, startedAtMillis: NOW + 1 };
  await m.store.put(owner, second); m.api[what].mockRejectedValueOnce(fail(status)); await m.repo.sync();
  expect(await m.store.get(owner, second.session.id)).toMatchObject({ unsent: [], finishSent: true });
  expect(await m.store.get(owner, t.session.id)).toMatchObject(what === 'answers' ? { unsent: [0], finishSent: false } : { unsent: [], finishSent: false });
  await m.repo.sync(); expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [], finishSent: true });
});
for (const what of ['answers', 'finish'] as const) test(`${what}: потеря сети прерывает круг`, async () => {
  const m = make(); const { owner, t } = await seed(m, undefined, true);
  await m.store.put(owner, { ...t, session: { ...t.session, id: '00000000-0000-4000-8000-000000000101' }, startedAtMillis: NOW + 1 });
  m.api[what].mockRejectedValueOnce(fail(0, 'network')); await m.repo.sync(); expect(m.api[what]).toHaveBeenCalledTimes(1);
});
test('401 сохраняет очередь; повторный вход того же человека отправляет её', async () => {
  const m = make(); const { owner, t } = await seed(m); const unauthorized = vi.fn(); m.repo.setUnauthorizedHandler(unauthorized);
  m.api.answers.mockRejectedValueOnce(fail(401)); await m.repo.sync(); expect(unauthorized).toHaveBeenCalledTimes(1);
  await m.repo.sync(); expect(m.api.answers).toHaveBeenCalledTimes(1); expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [0] });
  await m.repo.signedIn('a'); await m.repo.sync(); expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [] });
});
test('401, который сессия пропустила (поздний ответ старого входа), не оставляет очередь на паузе', async () => {
  const m = make(); const { owner, t } = await seed(m); m.repo.setUnauthorizedHandler(() => false);
  m.api.answers.mockRejectedValueOnce(fail(401)); await m.repo.sync();
  await m.repo.sync(); expect(m.api.answers).toHaveBeenCalledTimes(2); expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [] });
});
test('после 401 вход другого человека удаляет очередь и сообщает потерянные ответы', async () => {
  const m = make(); await seed(m); m.api.answers.mockRejectedValueOnce(fail(401)); await m.repo.sync();
  await m.repo.signedIn('b'); await m.repo.sync(); expect(await m.repo.list()).toEqual([]); expect(m.api.answers).toHaveBeenCalledTimes(1);
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training account changed: 1 unsent answers lost' }));
});
test('две вкладки используют настоящий Web Locks и отправляют один ответ один раз', async () => {
  const first = make(); await seed(first); const second = make(first.name); await second.repo.signedIn('a');
  await Promise.all([first.repo.sync(), second.repo.sync()]); expect(first.api.answers.mock.calls.length + second.api.answers.mock.calls.length).toBe(1);
});
test('новый выбор во время запроса остаётся в очереди', async () => {
  const m = make(); const { owner, t } = await seed(m); const held = deferred(), entered = deferred();
  m.api.answers.mockImplementationOnce(async () => { entered.resolve(); await held.promise; });
  const sending = m.repo.sync(); await entered.promise;
  await m.repo.answer(t.session.id, givenAnswer({ optionIds: ['B'] })); held.resolve(); await sending;
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ answers: { 0: { optionIds: ['B'] } }, unsent: [0] });
  await m.repo.sync(); expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [] });
});
test('запрос повторной отправки во время круга запускает следующий круг', async () => {
  const m = make(); const { t } = await seed(m); const held = deferred(), entered = deferred(); m.auto.mockRestore();
  m.api.answers.mockImplementationOnce(async () => { entered.resolve(); await held.promise; });
  const first = m.repo.sync(); await entered.promise; await m.repo.answer(t.session.id, givenAnswer({ optionIds: ['B'] }));
  const second = m.repo.sync(); held.resolve(); await Promise.all([first, second]); expect(m.api.answers).toHaveBeenCalledTimes(2);
});
test('срок «Проверки» заканчивается на её сроке ближайшей отправкой', async () => {
  const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
  const t = { ...savedTraining(), session: trainingSession({ mode: 'check', timeLimitSeconds: 90 }), startedAtMillis: NOW - 100_000 };
  await m.store.put(owner, t); expect(await m.repo.active()).toBeUndefined(); await m.repo.sync();
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ finish: { finishedAt: new Date(NOW - 10_000).toISOString(), timedOut: true }, finishSent: true });
});
test('позиция и ответы сохраняются; конец нельзя переписать', async () => {
  const m = make(); const { t } = await seed(m);
  await m.repo.moveTo(t.session.id, 2); await m.repo.moveTo(t.session.id, -1); await m.repo.moveTo(t.session.id, 100);
  expect((await m.repo.get(t.session.id))?.position).toBe(2);
  await m.repo.finish(t.session.id, false); await m.repo.answer(t.session.id, givenAnswer({ optionIds: ['B'] })); await m.repo.finish(t.session.id, true);
  expect(await m.repo.get(t.session.id)).toMatchObject({ answers: { 0: { optionIds: ['A'] } }, finish: { timedOut: false } });
});
test('ответ вне сессии не добавляется, повторный выбор не дублирует позицию', async () => {
  const m = make(); const { t } = await seed(m); await m.repo.answer(t.session.id, givenAnswer({ position: 10 }));
  await m.repo.answer(t.session.id, givenAnswer()); expect((await m.repo.get(t.session.id))?.unsent).toEqual([0]);
});
test('выход во время старта и поздний 401 не затрагивают новый вход', async () => {
  const m = make(); await m.repo.signedIn('a'); const held = deferred();
  m.api.start.mockImplementationOnce(async () => { await held.promise; return trainingSession(); });
  const starting = m.repo.start({ ...request, questionTypes: [...request.questionTypes] }); await m.repo.signOut(); held.resolve();
  await expect(starting).rejects.toThrow('session changed'); expect(await m.repo.list()).toEqual([]);
  await m.repo.signedIn('a'); const heldError = deferred(); const unauthorized = vi.fn(); m.repo.setUnauthorizedHandler(unauthorized);
  m.api.options.mockImplementationOnce(async () => { await heldError.promise; throw fail(401); });
  const options = m.repo.options('gre'); await m.repo.signedIn('b'); heldError.resolve(); await expect(options).rejects.toMatchObject({ status: 401 }); expect(unauthorized).not.toHaveBeenCalled();
});
test('смена владельца другой вкладкой во время запроса останавливает старую очередь', async () => {
  const m = make(); const { owner, t } = await seed(m); await m.store.put(owner, { ...t, session: { ...t.session, id: '00000000-0000-4000-8000-000000000101' } });
  const second = make(m.name); m.api.answers.mockImplementationOnce(async () => { await second.repo.signedIn('b'); });
  await m.repo.sync(); expect(m.api.answers).toHaveBeenCalledTimes(1); expect(await m.repo.list()).toEqual([]);
});
test('выход во время отправки не возвращает ответы', async () => {
  const m = make(); await seed(m); m.api.answers.mockImplementationOnce(async () => { await m.repo.signOut(); });
  await m.repo.sync(); await m.repo.signedIn('a'); expect(await m.repo.list()).toEqual([]);
});
test('ошибка записи при старте показывается вызывающему и сообщается без личных данных', async () => {
  const m = make(); await m.repo.signedIn('a'); vi.spyOn(m.store, 'add').mockRejectedValueOnce(new DOMException('private', 'QuotaExceededError'));
  await expect(m.repo.start({ ...request, questionTypes: [...request.questionTypes] })).rejects.toThrow('private');
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training storage failed: QuotaExceededError' }));
});
test('ошибка сохранения действия не проглатывается', async () => {
  const m = make(); await seed(m); vi.spyOn(m.store, 'update').mockRejectedValueOnce(new Error('private'));
  await expect(m.repo.moveTo(trainingSession().id, 1)).rejects.toThrow('private');
});
test('неизвестный сбой и ответ не по договору оставляют тренировку, отправляя остальные', async () => {
  const m = make(); await seed(m); m.api.answers.mockRejectedValueOnce(new Error('private')); await m.repo.sync();
  m.api.answers.mockRejectedValueOnce(fail(200, 'contract')); await m.repo.sync();
  expect((await m.repo.get(trainingSession().id))?.unsent).toEqual([0]);
  m.api.options.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError')); await expect(m.repo.options('gre')).rejects.toThrow('cancelled');
});
test('401 опций и отказ старта доходят до обработчика сессии', async () => {
  const m = make(); await m.repo.signedIn('a'); const unauthorized = vi.fn(); m.repo.setUnauthorizedHandler(unauthorized);
  m.api.options.mockRejectedValueOnce(fail(401)); await expect(m.repo.options('gre')).rejects.toMatchObject({ status: 401 }); expect(unauthorized).toHaveBeenCalledTimes(1);
  await m.repo.signedIn('a'); m.api.start.mockRejectedValueOnce(fail(500)); await expect(m.repo.start({ ...request, questionTypes: [...request.questionTypes] })).rejects.toMatchObject({ status: 500 });
});

test('повтор старта после обрыва идёт с тем же Idempotency-Key и тем же телом, ответ сервера освобождает ключ (HANDOFF «Повтор старта»)', async () => {
  const m = make(); await m.repo.signedIn('a');
  const body = { ...request, questionTypes: [...request.questionTypes] };
  m.api.start.mockRejectedValueOnce(fail(0, 'network'));
  await expect(m.repo.start(body)).rejects.toMatchObject({ kind: 'network' });
  await m.repo.start(body);
  await m.repo.start(body);
  const keys = m.api.start.mock.calls.map(([, options]) => new Headers(options?.headers).get('Idempotency-Key'));
  expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(m.api.start.mock.calls.map(([sent]) => sent)).toEqual([body, body, body]);
});


test('повтор старта вернул тренировку, которая уже на устройстве (открыли из истории и отвечали), — ответы, очередь и таймер на месте', async () => {
  const m = make();
  const { owner, t } = await seed(m);
  // Открыли минуту назад: часы репозитория (NOW) дали бы другое начало, если бы старт затёр копию.
  await m.store.put(owner, { ...t, startedAtMillis: NOW - 60_000 });
  const body = { ...request, questionTypes: [...request.questionTypes] };
  expect(await m.repo.start(body)).toBe(t.session.id);
  expect(await m.repo.get(t.session.id)).toMatchObject({ unsent: [0], answers: { 0: givenAnswer() }, startedAtMillis: NOW - 60_000 });
});
test('уборка после старта не удалась — ключ остаётся: следующее нажатие получит ту же сессию', async () => {
  const m = make(); await m.repo.signedIn('a');
  const body = { ...request, questionTypes: [...request.questionTypes] };
  vi.spyOn(m.store, 'prune').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
  await expect(m.repo.start(body)).rejects.toThrow('connection lost');
  await m.repo.start(body);
  const keys = m.api.start.mock.calls.map(([, options]) => new Headers(options?.headers).get('Idempotency-Key'));
  expect(keys[1]).toBe(keys[0]);
});
test('ответ старта пришёл, но не записался на устройство, — следующее нажатие с тем же ключом получит созданное, а не второе', async () => {
  const m = make(); await m.repo.signedIn('a');
  const body = { ...request, questionTypes: [...request.questionTypes] };
  vi.spyOn(m.store, 'add').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
  await expect(m.repo.start(body)).rejects.toThrow('connection lost');
  await m.repo.start(body);
  const keys = m.api.start.mock.calls.map(([, options]) => new Headers(options?.headers).get('Idempotency-Key'));
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});
test('неотправленное тренировок: ответы, концы и сообщения об ошибке — для «Выйти»; после выхода — ничего', async () => {
  const m = make();
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
  const { owner } = await seed(m);
  await m.store.put(owner, { ...savedTraining('00000000-0000-4000-8000-00000000b009', NOW), answers: { 0: givenAnswer(), 1: givenAnswer({ position: 1 }) }, unsent: [0, 1],
    finish: { finishedAt: '2026-10-06T09:01:00Z', timedOut: false } });
  await m.repo.recordReport(questionId, complaint);
  expect(await m.repo.unsent()).toEqual({ answers: 3, results: 1, reports: 1, essays: 0 });
  await m.repo.signOut();
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
});

test('«Выйти и сохранить»: остаётся только неотправленное, за тем же владельцем; вход того же человека его отправляет, другого — стирает', async () => {
  const m = make();
  const { owner } = await seed(m);
  const done = '00000000-0000-4000-8000-00000000b010';
  await m.store.put(owner, { ...savedTraining(done, NOW), finish: { finishedAt: '2026-10-06T09:01:00Z', timedOut: false }, finishSent: true });
  await m.repo.recordReport(questionId, complaint);
  await m.repo.signOut({ keepUnsent: true });
  // До входа сохранённое не читает и не пишет ни одна вкладка (пометка signedOut у владельца).
  expect(await m.store.currentOwner()).toBeUndefined();
  expect(await m.store.list(owner)).toEqual([]);
  await m.repo.signedIn('a');
  expect(await m.store.currentOwner()).toEqual(owner);
  expect((await m.store.list(owner)).map((t) => t.session.id)).toEqual([trainingSession().id]);
  expect(await m.repo.unsent()).toEqual({ answers: 1, results: 0, reports: 1, essays: 0 });
  await m.repo.sync();
  expect(m.api.answers.mock.calls.map(([id, body]) => [id, body])).toEqual([[trainingSession().id, expect.objectContaining({ answers: [expect.objectContaining({ position: 0 })] })]]);
  expect(m.api.report).toHaveBeenCalledTimes(1);
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
  await m.store.put(owner, { ...savedTraining(done, NOW), answers: { 0: givenAnswer() }, unsent: [0] });
  await m.repo.signOut({ keepUnsent: true });
  await m.repo.signedIn('b');
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training account changed: 1 unsent answers lost' }));
});

test('подсчёт неотправленного видит базу и после сбоя хранилища, и пока вход её читает; не прочиталась — ошибка, а не ноль', async () => {
  const m = make();
  await seed(m);
  vi.spyOn(m.store, 'list').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
  expect(await m.repo.list()).toEqual([]);
  expect(m.repo.storageStatus()).toBe('unavailable');
  expect((await m.repo.unsent()).answers).toBe(1);
  const loading = m.repo.signedIn('a');
  expect((await m.repo.unsent()).answers).toBe(1);
  await loading;
  vi.spyOn(m.store, 'list').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
  await expect(m.repo.unsent()).rejects.toThrow('connection lost');
});
test('ответ «Проверки», оставшийся только в журнале ухода, считается неотправленным и переживает «Выйти и сохранить»', async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!, session = trainingSession({ mode: 'check' });
  await m.store.put(owner, storedTraining(session, NOW));
  const ids = [session.items[0]!.question.groups[0]!.options[0]!.id];
  m.repo.checkpointDraft(session.id, { savedAt: NOW, position: 0, ids, answer: givenAnswer({ optionIds: ids }) });
  expect((await m.repo.unsent()).answers).toBe(1);
  await m.repo.signOut({ keepUnsent: true });
  await m.repo.signedIn('a');
  expect((await m.repo.get(session.id))?.unsent).toEqual([0]);
});

test('«сохранить» в одной вкладке, «удалить» в другой: вторая видит сохранённое в подсчёте и стирает его', async () => {
  const a = make();
  await seed(a);
  const b = make(a.name); await b.repo.signedIn('a');
  await a.repo.signOut({ keepUnsent: true });
  expect((await b.repo.unsent()).answers).toBe(1);
  await b.repo.signOut();
  expect(await b.store.ownerOf('a')).toBeUndefined();
  const again = make(a.name); await again.repo.signedIn('a');
  expect(await again.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
});
test('вход того же человека после «сохранить» будит соседнюю вкладку: она снова видит и пишет его данные', async () => {
  const a = make();
  await seed(a);
  const b = make(a.name); await b.repo.signedIn('a');
  await a.repo.signOut({ keepUnsent: true });
  await expect.poll(() => b.repo.storageStatus()).toBe('loading');
  await a.repo.signedIn('a');
  await expect.poll(() => b.repo.storageStatus()).toBe('ready');
  expect((await b.repo.get(trainingSession().id))?.unsent).toEqual([0]);
});

test('без Web Locks очередь остаётся на устройстве и сообщает причину', async () => {
  const m = make(undefined, null); await seed(m); await m.repo.sync();
  expect(m.api.answers).not.toHaveBeenCalled(); expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training sync unavailable: Web Locks missing' }));
});
test('отказ записи из-за смены владельца не открывает тренировку', async () => {
  const m = make(); await m.repo.signedIn('a'); vi.spyOn(m.store, 'add').mockResolvedValueOnce(undefined);
  await expect(m.repo.start({ ...request, questionTypes: [...request.questionTypes] })).rejects.toThrow('owner changed');
});
test('неудача фоновой отправки сообщается, включая не-Error из внешнего вызова', async () => {
  const m = make(); await seed(m); m.auto.mockRestore(); vi.spyOn(m.store, 'list').mockRejectedValueOnce('external');
  m.repo.requestSync(); await expect.poll(() => m.report.mock.calls.length).toBe(1);
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training storage failed: unknown' }));
});
test('из нескольких незавершённых «Продолжить» выбирает самую свежую', async () => {
  const m = make(); const { owner, t } = await seed(m);
  const newer = { ...t, session: { ...t.session, id: '00000000-0000-4000-8000-000000000101' }, startedAtMillis: NOW + 1 };
  await m.store.put(owner, newer); expect((await m.repo.active())?.session.id).toBe(newer.session.id);
});

test('неудача очистки не мешает выходу, а другой вход удаляет оставшееся', async () => {
  const m = make(); const { owner } = await seed(m); vi.spyOn(m.store, 'signOut').mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(m.repo.signOut()).resolves.toBeUndefined();
  expect(await m.repo.list()).toEqual([]);
  await m.repo.signedIn('b'); expect(await m.store.owns(owner)).toBe(false);
  expect(await m.repo.list()).toEqual([]);
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training account changed: 1 unsent answers lost' }));
});

test('ответ между последним кругом и снятием Web Lock отправляется следующим кругом', async () => {
  let afterRound = async () => {};
  const locks: LockManager = {
    query: () => navigator.locks.query(),
    request: async <T,>(name: string, optionsOrCallback: LockOptions | LockGrantedCallback<T>, callback?: LockGrantedCallback<T>): Promise<T> => {
      if (typeof optionsOrCallback !== 'function') {
        if (!callback) throw new Error('missing lock callback');
        return navigator.locks.request(name, optionsOrCallback, callback);
      }
      return navigator.locks.request(name, async (lock) => {
        const result = await optionsOrCallback(lock);
        // IPC освобождения Web Lock ещё не закончилось, но обработчик последнего круга уже вернулся.
        await afterRound();
        return result;
      });
    },
  };
  const m = make(undefined, locks); const { t } = await seed(m); m.auto.mockRestore();
  afterRound = async () => { afterRound = async () => {}; await m.repo.answer(t.session.id, givenAnswer({ optionIds: ['B'] })); };
  await m.repo.sync();
  await expect.poll(() => m.api.answers.mock.calls.length).toBe(2);
  await expect.poll(async () => (await m.repo.get(t.session.id))?.unsent).toEqual([]);
});

test('черновик практики сохраняется; проверенный ответ, итог и проверка не перезаписываются черновиком', async () => {
  const { repo, store } = make(); await repo.signedIn('one');
  const owner = await store.currentOwner(); if (!owner) throw new Error('fixture owner');
  await store.put(owner, savedTraining());
  await repo.draft(trainingSession().id, 0, ['B']);
  expect((await repo.get(trainingSession().id))?.drafts?.['0']).toEqual(['B']);
  await repo.draft(trainingSession().id, 100, ['A']);
  await repo.answer(trainingSession().id, givenAnswer());
  await repo.draft(trainingSession().id, 0, ['A']);
  expect((await repo.get(trainingSession().id))?.drafts?.['0']).toEqual(['B']);
  await repo.finish(trainingSession().id, false);
  await repo.draft(trainingSession().id, 1, ['A']);
  expect((await repo.get(trainingSession().id))?.drafts?.['1']).toBeUndefined();
  await store.put(owner, { ...savedTraining(), session: trainingSession({ mode: 'check', timeLimitSeconds: 270 }) });
  await repo.draft(trainingSession().id, 0, ['A']);
  expect((await repo.get(trainingSession().id))?.drafts).toBeUndefined();
});

test('жалоба: ошибка устройства не теряет форму, выход во время запроса не возвращает очередь', async () => {
  const m = make(); await m.repo.signedIn('a');
  vi.spyOn(m.store, 'putReport').mockRejectedValueOnce(new DOMException(complaint.text, 'QuotaExceededError'));
  await expect(m.repo.recordReport(questionId, complaint)).rejects.toThrow();
  expect(m.repo.storageStatus()).toBe('ready');
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training storage failed: QuotaExceededError' }));
  await m.repo.recordReport(questionId, complaint);
  const entered = deferred(), held = deferred();
  m.api.report.mockImplementationOnce(async () => { entered.resolve(); await held.promise; });
  const sending = m.repo.sync(); await entered.promise; await m.repo.signOut(); held.resolve(); await sending;
  await m.repo.signedIn('a'); await m.repo.sync(); expect(m.api.report).toHaveBeenCalledTimes(1);
  await m.repo.signOut(); await expect(m.repo.recordReport(questionId, complaint)).rejects.toThrow('owner changed');
});


test('после фонового 401 жалоба записывается прежнему владельцу и ждёт повторного входа', async () => {
  const m = make(); const { owner } = await seed(m);
  m.api.answers.mockRejectedValueOnce(fail(401)); await m.repo.sync();
  await m.repo.recordReport(questionId, complaint, owner);
  expect(await m.store.reports(owner)).toHaveLength(1);
  await m.repo.sync(); expect(m.api.report).not.toHaveBeenCalled();
  expect(m.report).not.toHaveBeenCalled();
  await m.repo.signedIn('a'); await m.repo.sync(); expect(m.api.report).toHaveBeenCalledExactlyOnceWith(questionId, expect.objectContaining({ ...complaint, reportId: expect.any(String) }));
});

test('смена владельца жалобы не выдаёт ошибку хранилища и не пишет чужую очередь', async () => {
  const m = make(); await m.repo.signedIn('a'); await m.store.signIn('b');
  await expect(m.repo.recordReport(questionId, complaint)).rejects.toHaveProperty('name', 'TrainingOwnerChangedError');
  expect(m.report).not.toHaveBeenCalled();
  expect(await m.store.reports(await m.store.signIn('b'))).toEqual([]);
});


test('черновик сохраняется и удаляется синхронно, без запросов и уведомлений тренировки', async () => {
  const m = make(); expect(m.repo.reportOwner()).toBeNull(); expect(m.repo.getReportDraft(trainingSession().id, 0)).toBeUndefined();
  expect(m.repo.reportDraft(trainingSession().id, 0, { text: 'Synthetic' })).toBe(false);
  m.repo.discardReportDraft(trainingSession().id, 0);
  await seed(m); const changed = vi.fn(); m.store.subscribe(changed);
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
  expect(m.repo.reportDraft(trainingSession().id, 0, { kind: 'other', text: 'Synthetic' })).toBe(true);
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toEqual({ kind: 'other', text: 'Synthetic' });
  m.repo.discardReportDraft(trainingSession().id, 0);
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toBeUndefined();
  m.repo.reportDraft(trainingSession().id, 0, { text: '' });
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toBeUndefined();
  expect(changed).not.toHaveBeenCalled(); expect(transaction).not.toHaveBeenCalled();
});

for (const method of ['getItem', 'setItem', 'removeItem'] as const) test(`сбой localStorage ${method} не отключает тренировки и сообщается без текста один раз`, async () => {
  const m = make(); await seed(m);
  vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new DOMException('Synthetic private text', 'SecurityError'); });
  m.repo.reportDraft(trainingSession().id, 0, { text: 'Synthetic' });
  m.repo.getReportDraft(trainingSession().id, 0);
  m.repo.discardReportDraft(trainingSession().id, 0);
  m.repo.reportDraft(trainingSession().id, 0, { text: '' });
  expect(m.repo.storageStatus()).toBe('ready');
  expect(m.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'training report draft storage unavailable' }));
  await m.repo.recordReport(questionId, complaint);
  expect(await m.store.reports(m.repo.reportOwner()!)).toHaveLength(1);
});

test('заблокированное хранилище очереди показывает общий экран с повтором', async () => {
  const m = make(); await seed(m);
  vi.spyOn(m.store, 'putReport').mockRejectedValueOnce(new TrainingStorageBlockedError());
  await expect(m.repo.recordReport(questionId, complaint)).rejects.toHaveProperty('name', 'TrainingStorageBlockedError');
  expect(m.repo.storageStatus()).toBe('blocked'); expect(m.report).not.toHaveBeenCalled();
});

test('401 сохраняет черновик и позволяет записать жалобу прежнему владельцу очереди', async () => {
  const m = make(); await seed(m);
  m.repo.reportDraft(trainingSession().id, 0, { text: 'Synthetic draft' });
  m.repo.pause();
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toEqual({ text: 'Synthetic draft' });
  await m.repo.recordReport(questionId, complaint); await m.repo.sync();
  expect(m.api.report).not.toHaveBeenCalled();
  expect(await m.store.reports(m.repo.reportOwner()!)).toHaveLength(1);
});

test('отложенная жалоба прежнего владельца не записывается новому аккаунту', async () => {
  const m = make(); const { owner } = await seed(m); await m.repo.signedIn('b');
  await expect(m.repo.recordReport(questionId, complaint, owner)).rejects.toHaveProperty('name', 'TrainingOwnerChangedError');
  expect(await m.store.reports(await m.store.signIn('b'))).toEqual([]);
});

test('старый владелец не восстанавливает и не стирает новый черновик после повторного входа', async () => {
  const m = make(); const { owner } = await seed(m); await m.repo.signOut(); await m.repo.signedIn('a');
  const current = await m.store.signIn('a'); await m.store.put(current, savedTraining());
  expect(m.repo.reportDraft(trainingSession().id, 0, { text: 'Synthetic stale' }, owner)).toBe(false);
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toBeUndefined();
  m.repo.reportDraft(trainingSession().id, 0, { text: 'Synthetic new' });
  m.repo.discardReportDraft(trainingSession().id, 0, owner);
  expect(m.repo.getReportDraft(trainingSession().id, 0)).toEqual({ text: 'Synthetic new' });
});

test('запись сессии старого формата без exam читается репозиторием', async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = await m.store.currentOwner();
  if (!owner) throw new Error('fixture owner missing');
  const session = trainingSession(); delete session.exam;
  await m.store.put(owner, storedTraining(session, NOW));
  const loaded = await m.repo.get(session.id);
  expect(loaded?.session).toEqual(session);
  expect(loaded?.session).not.toHaveProperty('exam');
});

for (const mode of ['practice', 'check'] as const) test(`журнал ухода восстанавливает ${mode} до отправки, не раскрывая неполную форму`, async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!, session = trainingSession({ mode });
  await m.store.put(owner, storedTraining(session, NOW));
  const ids = [session.items[0]!.question.groups[0]!.options[0]!.id];
  const draft = { savedAt: NOW, position: 0, ids, ...(mode === 'check' && { answer: givenAnswer({ optionIds: ids }) }) };
  m.repo.checkpointDraft(session.id, draft);
  const next = make(m.name); await next.repo.signedIn('a');
  expect((await next.repo.get(session.id))?.drafts?.['0']).toEqual(ids);
  expect((await next.repo.get(session.id))?.unsent).toEqual(mode === 'check' ? [0] : []);
  expect(m.store.leavingDrafts.take(owner)).toEqual([]);
  await next.repo.sync();
  expect(next.api.answers).toHaveBeenCalledTimes(mode === 'check' ? 1 : 0);
});

test('журнал ухода не возвращает ответы законченной сессии, отсутствующие вопросы и чужой аккаунт', async () => {
  const m = make(); const { owner, t } = await seed(m, trainingSession().id, true);
  m.repo.checkpointDraft(t.session.id, { savedAt: NOW, position: 0, ids: ['B'] });
  await m.repo.signedIn('a');
  expect((await m.repo.get(t.session.id))?.answers['0']?.optionIds).toEqual(['A']);
  m.repo.checkpointDraft(t.session.id, { savedAt: NOW, position: 100, ids: ['B'] });
  await m.repo.signedIn('a');
  m.repo.checkpointDraft('00000000-0000-4000-8000-000000000099', { savedAt: NOW, position: 0, ids: ['B'] });
  await m.repo.signedIn('a');
  m.repo.checkpointDraft(t.session.id, { savedAt: NOW, position: 0, ids: ['B'] });
  await m.repo.signedIn('b');
  expect(await m.repo.list()).toEqual([]); expect(m.store.leavingDrafts.take(owner)).toEqual([]);
  await m.repo.signOut();
  expect(() => m.repo.checkpointDraft(t.session.id, { savedAt: NOW, position: 0, ids: [] })).toThrow();
  m.repo.clearCheckpoint(t.session.id, { savedAt: NOW, position: 0, ids: [] });
});

test('отказ журнала не блокирует основной IndexedDB и не раскрывает текст ошибки', async () => {
  const m = make(); vi.spyOn(m.store.leavingDrafts, 'take').mockImplementation(() => { throw new Error('synthetic private input'); });
  await m.repo.signedIn('a'); expect(m.repo.storageStatus()).toBe('ready');
  expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'training storage failed: Error' }));
  vi.spyOn(m.store.leavingDrafts, 'clear').mockImplementation(() => { throw new Error('synthetic private input'); });
  await m.repo.signOut(); expect(m.repo.reportOwner()).toBeNull();
});

test('журнал: неполный ввод не восстанавливает устаревший числовой ответ, отметка сохраняется', async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!;
  const question = { ...trainingSession().items[0]!.question, questionType: 'numeric_entry' as const, groups: [], selectCount: 0, answer: [], numericEntry: { format: 'fraction' as const }, numericAnswer: { numerator: '3', denominator: '5' } };
  const session = trainingSession({ mode: 'check', items: [{ position: 0, question }] });
  await m.store.put(owner, storedTraining(session, NOW));
  // Схема журнала допускает оба поля, но ответ на сервер определяется последним вводом, а не старой записью.
  m.repo.checkpointDraft(session.id, { savedAt: NOW, position: 0, ids: ['9', ''], answer: givenAnswer({ optionIds: [], numericAnswer: { numerator: '9', denominator: '15' }, flagged: true }) });
  await m.repo.signedIn('a');
  const answer = (await m.repo.get(session.id))?.answers['0'];
  expect(answer).toMatchObject({ optionIds: [], flagged: true });
  expect(answer).not.toHaveProperty('numericAnswer');
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenCalledWith(session.id, { answers: [answer] });
});

test('репозиторий использует текущие часы, даже если они подменены после создания', async () => {
  const m = make();
  const repo = new TrainingRepository(m.store, m.api, m.report);
  vi.spyOn(repo, 'requestSync').mockImplementation(() => {});
  await repo.signedIn('a');
  const now = Date.parse('2026-10-13T09:00:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const id = await repo.start({ ...request, questionTypes: [...request.questionTypes] });
  expect((await repo.get(id))?.startedAtMillis).toBe(now);
});

for (const mode of ['check', 'practice'] as const) test(`старый журнал не перекрывает свежий ${mode} из другой вкладки`, async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!, session = trainingSession({ mode });
  await m.store.put(owner, storedTraining(session, NOW));
  const other = make(m.name); await other.repo.signedIn('a');
  m.repo.checkpointDraft(session.id, { savedAt: NOW, position: 0, ids: ['A'], ...(mode === 'check' && { answer: givenAnswer() }) });
  if (mode === 'check') await other.repo.answer(session.id, givenAnswer({ optionIds: ['B'] }), ['B']);
  else await other.repo.draft(session.id, 0, ['B']);
  const next = make(m.name); await next.repo.signedIn('a');
  expect((await next.repo.get(session.id))?.drafts?.['0']).toEqual(['B']);
  if (mode === 'check') expect((await next.repo.get(session.id))?.answers['0']?.optionIds).toEqual(['B']);
});

test('журнал сверяет свежесть внутри транзакции, включая старый ответ без отметки', async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!, session = trainingSession({ mode: 'check' });
  await m.store.put(owner, { ...storedTraining(session, NOW), answers: { 0: givenAnswer({ optionIds: ['B'], answeredAt: new Date(NOW + 1).toISOString() }) } });
  const old = { savedAt: NOW, position: 0, ids: ['A'], answer: givenAnswer() };
  m.repo.checkpointDraft(session.id, old);
  await m.repo.signedIn('a');
  expect((await m.repo.get(session.id))?.answers['0']?.optionIds).toEqual(['B']);
  expect((await m.repo.get(session.id))?.drafts).toBeUndefined();
  const other = make(m.name); await other.repo.signedIn('a');
  const next = make(m.name);
  m.repo.checkpointDraft(session.id, { ...old, savedAt: NOW + 2 });
  const update = next.store.update.bind(next.store);
  vi.spyOn(next.store, 'update').mockImplementationOnce(async (...args) => {
    await other.repo.answer(session.id, givenAnswer({ optionIds: ['C'] }), ['C'], NOW + 3);
    return update(...args);
  });
  await next.repo.signedIn('a');
  expect((await next.repo.get(session.id))?.answers['0']?.optionIds).toEqual(['C']);
});

test('позднее завершение записи старого экрана не перекрывает новый выбор', async () => {
  const m = make(); await m.repo.signedIn('a');
  const owner = m.repo.reportOwner()!, session = trainingSession({ mode: 'check' });
  await m.store.put(owner, storedTraining(session, NOW));
  await m.repo.answer(session.id, givenAnswer({ optionIds: ['B'] }), ['B'], NOW + 2);
  await m.repo.answer(session.id, givenAnswer(), ['A'], NOW + 1);
  expect((await m.repo.get(session.id))?.answers['0']?.optionIds).toEqual(['B']);
  const practice = trainingSession({ id: '00000000-0000-4000-8000-000000000099' });
  await m.store.put(owner, storedTraining(practice, NOW));
  await m.repo.draft(practice.id, 0, ['B'], NOW + 2);
  await m.repo.draft(practice.id, 0, ['A'], NOW + 1);
  expect((await m.repo.get(practice.id))?.drafts?.['0']).toEqual(['B']);
});

test('тренировки нет на устройстве: история открывает её с сервера с уже отправленными ответами и концом', async () => {
  const m = make(); await m.repo.signedIn('a');
  const id = '00000000-0000-4000-8000-000000000777';
  const remote = trainingSession({ id, startedAt: '2026-09-01T08:00:00Z', finishedAt: '2026-09-01T08:12:00Z' });
  remote.items[0] = { ...remote.items[0]!, answer: givenAnswer({ answeredAt: '2026-09-01T08:01:00Z' }) };
  m.api.get.mockResolvedValueOnce(remote);
  expect(await m.repo.get(id)).toBeUndefined();
  const loaded = await m.repo.load(id);
  expect(m.api.get).toHaveBeenCalledWith(id);
  expect(loaded).toMatchObject({ startedAtMillis: Date.parse('2026-09-01T08:00:00Z'), openedAtMillis: NOW, unsent: [], finishSent: true,
    finish: { finishedAt: '2026-09-01T08:12:00Z' }, answers: { 0: { optionIds: ['A'] } } });
  expect(await m.repo.get(id)).toEqual(loaded);
});

test('незаконченная с сервера: начало — по часам устройства с поправкой serverNow, без неё — startedAt как есть', async () => {
  const m = make(); await m.repo.signedIn('a');
  // Часы устройства (NOW = 09:00) отстают от сервера на 5 минут: сессии на сервере уже 15 минут.
  const late = trainingSession({ id: '00000000-0000-4000-8000-000000000778', startedAt: '2026-10-06T08:50:00Z', serverNow: '2026-10-06T09:05:00Z' });
  m.api.get.mockResolvedValueOnce(late);
  expect((await m.repo.load(late.id))?.startedAtMillis).toBe(NOW - 15 * 60_000);
  const old = trainingSession({ id: '00000000-0000-4000-8000-000000000779', startedAt: '2026-10-06T08:50:00Z' });
  m.api.get.mockResolvedValueOnce(old);
  expect((await m.repo.load(old.id))?.startedAtMillis).toBe(Date.parse('2026-10-06T08:50:00Z'));
});
test('загрузка с сервера: своя запись, появившаяся во время запроса, главнее', async () => {
  const m = make(); const { t } = await seed(m);
  m.api.get.mockResolvedValueOnce(trainingSession());
  expect(await m.repo.load(t.session.id)).toMatchObject({ unsent: [0] });
});

for (const status of [404, 409]) test(`загрузка с сервера: ${status} — тренировки нет, без отчёта об ошибке`, async () => {
  const m = make(); await m.repo.signedIn('a');
  m.api.get.mockRejectedValueOnce(fail(status));
  expect(await m.repo.load(trainingSession().id)).toBeUndefined();
  expect(m.report).not.toHaveBeenCalled();
});

test('загрузка с сервера: 500 и ответ не по договору — ошибка с отчётом, не «тренировки нет»; без сети — TrainingOfflineError без отчёта', async () => {
  const m = make(); await m.repo.signedIn('a');
  const server = fail(500);
  m.api.get.mockRejectedValueOnce(server);
  await expect(m.repo.load(trainingSession().id)).rejects.toBe(server);
  expect(m.report).toHaveBeenCalledTimes(1);
  m.api.get.mockRejectedValueOnce(fail(200, 'contract'));
  await expect(m.repo.load(trainingSession().id)).rejects.toBeInstanceOf(ApiError);
  expect(m.report).toHaveBeenCalledTimes(2);
  m.api.get.mockRejectedValueOnce(fail(0, 'network'));
  await expect(m.repo.load(trainingSession().id)).rejects.toBeInstanceOf(TrainingOfflineError);
  expect(m.report).toHaveBeenCalledTimes(2);
});

test('загрузка с сервера продолжает с первого вопроса без ответа; все отвечены — с последнего', async () => {
  const m = make(); await m.repo.signedIn('a');
  const partial = trainingSession({ id: '00000000-0000-4000-8000-000000000778' });
  partial.items[0] = { ...partial.items[0]!, answer: givenAnswer() };
  partial.items[1] = { ...partial.items[1]!, answer: givenAnswer({ position: 1 }) };
  m.api.get.mockResolvedValueOnce(partial);
  expect((await m.repo.load(partial.id))?.position).toBe(2);
  const done = trainingSession({ id: '00000000-0000-4000-8000-000000000779' });
  done.items = done.items.map((item) => ({ ...item, answer: givenAnswer({ position: item.position }) }));
  m.api.get.mockResolvedValueOnce(done);
  expect((await m.repo.load(done.id))?.position).toBe(2);
});

test('add не затирает запись, сохранённую соседней вкладкой между запросом и записью', async () => {
  const m = make(); const { owner, t } = await seed(m);
  const server = storedTraining(trainingSession(), NOW);
  expect(await m.store.add(owner, server)).toMatchObject({ unsent: [0] });
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [0], answers: { 0: { optionIds: ['A'] } } });
});

test('загрузка с сервера без входа ничего не запрашивает', async () => {
  const m = make();
  expect(await m.repo.load(trainingSession().id)).toBeUndefined();
  expect(m.api.get).not.toHaveBeenCalled();
});

test('законченная по таймеру с другого устройства: причина конца приходит с сессией — итог считает «не успел»', async () => {
  const m = make(); await m.repo.signedIn('a');
  const id = '00000000-0000-4000-8000-000000000780';
  m.api.get.mockResolvedValueOnce(trainingSession({ id, mode: 'check', timeLimitSeconds: 270, finishedAt: '2026-10-06T09:04:30Z', timedOut: true }));
  expect((await m.repo.load(id))?.finish).toEqual({ finishedAt: '2026-10-06T09:04:30Z', timedOut: true });
});

test('разбор из истории: копию здесь не закончили, а на другом устройстве закончили — берём конец и ответы сервера', async () => {
  const m = make(); const { owner, t } = await seed(m);
  const remote = trainingSession({ finishedAt: '2026-10-06T09:05:00Z', timedOut: false });
  remote.items[1] = { ...remote.items[1]!, answer: givenAnswer({ position: 1 }) };
  m.api.get.mockResolvedValueOnce(remote);
  const refreshed = await m.repo.refresh(t.session.id);
  expect(refreshed).toMatchObject({ startedAtMillis: Date.parse(remote.startedAt), finish: { finishedAt: '2026-10-06T09:05:00Z' }, unsent: [], answers: { 1: { position: 1 } } });
  expect(await m.store.get(owner, t.session.id)).toEqual(refreshed);
});

test('разбор из истории: и на сервере не закончена — своя копия остаётся как была', async () => {
  const m = make(); const { owner, t } = await seed(m);
  m.api.get.mockResolvedValueOnce(trainingSession());
  expect(await m.repo.refresh(t.session.id)).toBeUndefined();
  expect(await m.store.get(owner, t.session.id)).toMatchObject({ unsent: [0] });
});

describe('#50: сверка копии на устройстве с сервером при открытии', () => {
  const at = (minute: number) => `2026-10-06T09:${String(minute).padStart(2, '0')}:00Z`;
  const remoteWith = (answers: GivenAnswer[], over: Partial<TrainingSession> = {}) => {
    const remote = trainingSession(over);
    for (const answer of answers) remote.items[answer.position] = { ...remote.items[answer.position]!, answer };
    return remote;
  };

  test('тренировки нет на устройстве или она закончена здесь — сервер не спрашиваем', async () => {
    const m = make(); const { t } = await seed(m, trainingSession().id, true);
    expect(await m.repo.reconcile('00000000-0000-4000-8000-000000000901')).toBeUndefined();
    expect(await m.repo.reconcile(t.session.id)).toBeUndefined();
    expect(m.api.get).not.toHaveBeenCalled();
  });

  test('«Практика»: ответ сервера побеждает (keep_first), своё неотправленное на другие вопросы остаётся; позиция — первый вопрос без ответа', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const local: StoredTraining = { ...savedTraining(undefined, NOW), position: 1, practiceReturnPosition: 0, unsent: [0, 1],
      answers: { 0: givenAnswer({ optionIds: ['B'] }), 1: givenAnswer({ position: 1, optionIds: ['B'], answeredAt: at(5) }) },
      drafts: { 2: ['B'] }, editedAt: { 1: NOW - 1, 2: NOW - 1 } };
    await m.store.put(owner, local);
    // На другом устройстве на второй вопрос ответили раньше — сервер хранит тот ответ, наш он уже не примет.
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ position: 1, answeredAt: at(2) })]));
    const merged = await m.repo.reconcile(local.session.id);
    expect(merged).toMatchObject({ answers: { 0: { optionIds: ['B'] }, 1: { optionIds: ['A'], answeredAt: at(2) } }, unsent: [0], position: 2,
      openedAtMillis: NOW, drafts: { 2: ['B'] }, editedAt: { 2: NOW - 1 } });
    expect(merged?.editedAt).not.toHaveProperty('1');
    expect(merged?.practiceReturnPosition).toBeUndefined();
    expect(await m.store.get(owner, local.session.id)).toEqual(merged);
    expect(m.report).not.toHaveBeenCalled();
  });

  test('«Проверка»: побеждает более поздний по answeredAt — в обе стороны; заменённый черновик уходит вместе с ответом', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    const local: StoredTraining = { ...storedTraining(session, NOW), unsent: [0],
      answers: { 0: givenAnswer({ answeredAt: at(5) }), 1: givenAnswer({ position: 1, answeredAt: at(1) }) }, drafts: { 0: ['A'], 1: ['A'] } };
    await m.store.put(owner, local);
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ optionIds: ['B'], answeredAt: at(2) }), givenAnswer({ position: 1, optionIds: ['B'], answeredAt: at(3) })], { mode: 'check', timeLimitSeconds: 3600 }));
    const merged = await m.repo.reconcile(session.id);
    expect(merged).toMatchObject({ answers: { 0: { optionIds: ['A'], answeredAt: at(5) }, 1: { optionIds: ['B'], answeredAt: at(3) } }, unsent: [0], drafts: { 0: ['A'] }, position: 2 });
    expect(merged?.drafts).not.toHaveProperty('1');
  });

  test('сервер не принёс нового — позиция и запись как были; «Проверка»: тот же ответ уходит из очереди, только если у сервера версия новее', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const answers = [0, 1].map((position) => givenAnswer({ position }));
    // Продолжение на этом же устройстве: оставили на первом вопросе «Проверки», ответы уже ушли на сервер.
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    const local: StoredTraining = { ...storedTraining(session, NOW), answers: Object.fromEntries(answers.map((answer) => [String(answer.position), answer])),
      drafts: { 0: ['A'] }, unsent: [1] };
    await m.store.put(owner, local);
    m.api.get.mockResolvedValueOnce(remoteWith(answers.slice(0, 1), { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toEqual(local);
    // «Проверка» хранит последнюю версию по времени: тот же выбор в ту же секунду уходит снова — сервер перепишет время,
    // а из очереди уходит, только если у сервера версия новее.
    m.api.get.mockResolvedValueOnce(remoteWith(answers, { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toEqual(local);
    m.api.get.mockResolvedValueOnce(remoteWith([answers[0]!, { ...answers[1]!, answeredAt: '2099-01-01T00:00:00Z' }], { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toEqual({ ...local, unsent: [] });
    expect(await m.store.get(owner, session.id)).toEqual({ ...local, unsent: [] });
  });

  test('«Проверка»: тот же выбор, но здесь его дали позже, — версия не на сервере, ответ остаётся в очереди', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    const local: StoredTraining = { ...storedTraining(session, NOW), unsent: [0], answers: { 0: givenAnswer({ answeredAt: '2026-10-06T09:03:00Z' }) } };
    await m.store.put(owner, local);
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ answeredAt: '2026-10-06T09:01:00Z' })], { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toEqual(local);
  });

  test('«Практика»: тот же ответ уже на сервере — уходит из очереди (сервер хранит первый)', async () => {
    const m = make(); const { owner, t } = await seed(m);
    m.api.get.mockResolvedValueOnce(remoteWith([{ ...t.answers['0']!, answeredAt: '2026-10-06T09:00:00Z' }]));
    expect(await m.repo.reconcile(t.session.id)).toEqual({ ...t, unsent: [] });
    expect(await m.store.get(owner, t.session.id)).toEqual({ ...t, unsent: [] });
  });

  test('сервер отдаёт время без миллисекунд: тот же ответ — не новый, позиция и черновики на месте, записи нет', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    // На устройстве время с миллисекундами, сервер (RFC3339) — до секунд; варианты SE — в другом порядке.
    const own = givenAnswer({ optionIds: ['B', 'A'], answeredAt: '2026-10-06T09:01:00.537Z', elapsedMs: 1537 });
    const local: StoredTraining = { ...savedTraining(undefined, NOW), answers: { 0: own }, unsent: [], position: 0, drafts: { 1: ['B'] }, editedAt: { 1: NOW - 1 } };
    await m.store.put(owner, local);
    const changes: unknown[] = [];
    m.store.subscribe((change) => changes.push(change));
    m.api.get.mockResolvedValueOnce(remoteWith([{ ...own, optionIds: ['A', 'B'], answeredAt: '2026-10-06T09:01:00Z', elapsedMs: 1000 }]));
    expect(await m.repo.reconcile(local.session.id)).toEqual(local);
    expect(await m.store.get(owner, local.session.id)).toEqual(local);
    expect(changes).toEqual([]);
  });

  test('«Проверка»: сервер отдаёт время до секунды — свой неотправленный ответ в ту же секунду или позже остаётся, рассудит сервер', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    // Сервер сравнивает время целиком: ответ в 09:02:00.900 позже его 09:02:00.100, хотя отдаёт он «09:02:00».
    const local: StoredTraining = { ...storedTraining(session, NOW), unsent: [0, 1], drafts: { 0: ['A'] },
      answers: { 0: givenAnswer({ answeredAt: '2026-10-06T09:02:00.900Z' }), 1: givenAnswer({ position: 1, answeredAt: '2026-10-06T09:03:01.100Z' }) } };
    await m.store.put(owner, local);
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ optionIds: ['B'], answeredAt: '2026-10-06T09:02:00Z' }),
      givenAnswer({ position: 1, optionIds: ['B'], answeredAt: '2026-10-06T09:03:00Z' })], { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toEqual(local);
  });

  test('«Проверка»: отправленный ответ сервер уже рассудил — другой ответ сервера побеждает, даже если по часам устройства он раньше', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    // Часы устройства спешат: сервер сохранил ответ, ограничив время своим «сейчас», и принял более поздний с другого.
    const local: StoredTraining = { ...storedTraining(session, NOW), unsent: [],
      answers: { 0: givenAnswer({ answeredAt: '2026-10-06T09:02:00.900Z' }), 1: givenAnswer({ position: 1, answeredAt: '2026-10-06T09:09:00Z' }) } };
    await m.store.put(owner, local);
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ optionIds: ['B'], answeredAt: '2026-10-06T09:02:00Z' }),
      givenAnswer({ position: 1, optionIds: ['B'], answeredAt: '2026-10-06T09:04:00Z' })], { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await m.repo.reconcile(session.id)).toMatchObject({ answers: { 0: { optionIds: ['B'] }, 1: { optionIds: ['B'] } }, unsent: [] });
  });

  test('«Проверка»: ответ ушёл на сервер, пока шёл запрос сверки, — снимок сервера его не видел, свой ответ остаётся', async () => {
    const m = make(); await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
    const session = trainingSession({ mode: 'check', timeLimitSeconds: 3600 });
    const local: StoredTraining = { ...storedTraining(session, NOW), unsent: [0], drafts: { 0: ['A'] },
      answers: { 0: givenAnswer({ answeredAt: '2026-10-06T09:02:00.900Z' }) } };
    await m.store.put(owner, local);
    let release: (session: TrainingSession) => void = () => {};
    m.api.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = m.repo.reconcile(session.id);
    await vi.waitFor(() => expect(m.api.get).toHaveBeenCalledTimes(1));
    // Очередь доставила ответ после того, как сервер отдал снимок со старым ответом другого устройства.
    await m.store.update(owner, session.id, (training) => ({ ...training, unsent: [] }));
    release(remoteWith([givenAnswer({ optionIds: ['B'], answeredAt: '2026-10-06T09:02:00Z' })], { mode: 'check', timeLimitSeconds: 3600 }));
    expect(await pending).toEqual({ ...local, unsent: [] });
  });

  test('фоновая отправка очереди во время запроса не отменяет перенос позиции: сравнивается только то, что меняет человек', async () => {
    const m = make(); const { owner, t } = await seed(m);
    let release: (session: TrainingSession) => void = () => {};
    m.api.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = m.repo.reconcile(t.session.id);
    await vi.waitFor(() => expect(m.api.get).toHaveBeenCalledTimes(1));
    await m.store.update(owner, t.session.id, (training) => ({ ...training, unsent: [] }));
    release(remoteWith([givenAnswer({ position: 1 })]));
    expect(await pending).toMatchObject({ position: 2, unsent: [] });
  });

  test('человек вводит ответ, ещё не сохранённый, пока шёл запрос, — позиция не переносится', async () => {
    const m = make(); const { t } = await seed(m);
    let release: (session: TrainingSession) => void = () => {};
    m.api.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = m.repo.reconcile(t.session.id);
    await vi.waitFor(() => expect(m.api.get).toHaveBeenCalledTimes(1));
    // Набор числа: первые мгновения ввода живут в хуке сессии и держат синхронизацию, в хранилище их ещё нет.
    const done = m.repo.holdSync(t.session.id);
    release(remoteWith([givenAnswer({ position: 1 })]));
    expect(await pending).toMatchObject({ position: t.position, answers: { 1: { position: 1 } } });
    done();
  });

  test('все вопросы отвечены после слияния — позиция на последнем', async () => {
    const m = make(); const { t } = await seed(m);
    m.api.get.mockResolvedValueOnce(remoteWith([1, 2].map((position) => givenAnswer({ position }))));
    expect(await m.repo.reconcile(t.session.id)).toMatchObject({ position: 2, unsent: [0] });
  });

  test('копию изменили, пока шёл запрос: ответы сливаются, а позиция остаётся там, где человек отвечает', async () => {
    const m = make(); const { t } = await seed(m);
    let release: (session: TrainingSession) => void = () => {};
    m.api.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = m.repo.reconcile(t.session.id);
    await vi.waitFor(() => expect(m.api.get).toHaveBeenCalledTimes(1));
    await m.repo.moveTo(t.session.id, 1);
    // Первый вопрос без ответа после слияния — третий, но человек уже на втором: экран не прыгает.
    release(remoteWith([givenAnswer({ position: 1 })]));
    expect(await pending).toMatchObject({ position: 1, unsent: [0], answers: { 0: { position: 0 }, 1: { position: 1 } } });
  });

  test('на сервере закончена — как refresh: конец и ответы сервера, неотправленное здесь он уже не примет', async () => {
    const m = make(); const { owner, t } = await seed(m);
    const remote = remoteWith([givenAnswer({ position: 1 })], { finishedAt: at(7), timedOut: false });
    m.api.get.mockResolvedValueOnce(remote);
    const merged = await m.repo.reconcile(t.session.id);
    expect(merged).toEqual(storedTraining(remote, Date.parse(remote.startedAt)));
    expect(await m.store.get(owner, t.session.id)).toEqual(merged);
  });

  test('без сети, 404 и сбой сервера — копия как была; о сбое сервера — отчёт, о сети и 404 — нет', async () => {
    const m = make(); const { owner, t } = await seed(m);
    for (const failure of [fail(0, 'network'), fail(404), fail(409)]) {
      m.api.get.mockRejectedValueOnce(failure);
      expect(await m.repo.reconcile(t.session.id)).toBeUndefined();
    }
    expect(m.report).not.toHaveBeenCalled();
    m.api.get.mockRejectedValueOnce(fail(500));
    expect(await m.repo.reconcile(t.session.id)).toBeUndefined();
    expect(m.report).toHaveBeenCalledTimes(1);
    expect(await m.store.get(owner, t.session.id)).toEqual(t);
  });

  test('вход сменился, пока шёл запрос, — ничего не пишем; сбой записи отключает тренировки с отчётом', async () => {
    const m = make(); const { owner, t } = await seed(m);
    let release: (session: TrainingSession) => void = () => {};
    m.api.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = m.repo.reconcile(t.session.id);
    await vi.waitFor(() => expect(m.api.get).toHaveBeenCalledTimes(1));
    m.repo.pause();
    release(remoteWith([givenAnswer({ position: 1 })]));
    expect(await pending).toBeUndefined();
    expect(await m.store.get(owner, t.session.id)).toEqual(t);
    await m.repo.signedIn('a');
    vi.spyOn(m.store, 'update').mockRejectedValueOnce(new DOMException('fixture', 'UnknownError'));
    m.api.get.mockResolvedValueOnce(remoteWith([givenAnswer({ position: 1 })]));
    expect(await m.repo.reconcile(t.session.id)).toBeUndefined();
    expect(m.repo.storageStatus()).toBe('unavailable');
    expect(m.report).toHaveBeenCalledWith(new Error('training storage failed: UnknownError'));
  });
});

// Обзор 10.12.2026 (4а, п. 4): вкладка Б начала новую тренировку — уборка не стирает ту, что открыта во вкладке А.
test('открытая на экране тренировка переживает уборку соседней вкладки; запись в стёртую — «нет на устройстве»', async () => {
  const m = make();
  await m.repo.signedIn('a'); const owner = await m.store.signIn('a');
  const open = trainingSession({ id: '00000000-0000-4000-8000-00000000b001' });
  await m.store.put(owner, storedTraining(open, NOW - 60_000));
  const release = m.repo.hold(open.id);
  m.api.start.mockResolvedValueOnce(trainingSession({ id: '00000000-0000-4000-8000-00000000b002' }));
  await m.repo.start({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 3, mode: 'practice' });
  expect(await m.store.get(owner, open.id)).toBeDefined();
  release();
  // Без удержания уборка вправе её стереть; тогда запись — «тренировки нет», а не сбой хранилища для всех тренировок.
  m.api.start.mockResolvedValueOnce(trainingSession({ id: '00000000-0000-4000-8000-00000000b003' }));
  await expect.poll(async () => (await navigator.locks.query()).held?.some((lock) => lock.name?.endsWith(open.id)) ?? false).toBe(false);
  await m.repo.start({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 3, mode: 'practice' });
  expect(await m.store.get(owner, open.id)).toBeUndefined();
  await expect(m.repo.draft(open.id, 0, ['A'])).rejects.toBeInstanceOf(TrainingMissingError);
  expect(m.repo.storageStatus()).toBe('ready');
});
