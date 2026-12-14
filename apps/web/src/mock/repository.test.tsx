import { z } from 'zod';
import { ApiError, type MockAttempt } from '@greprep/api-client';
import { deleteDB, openDB } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { activePart, answer, ATTEMPT_ID, finishedPart, mockAttempt, pendingPart } from '../test/mock';
import { answerKey, storedMock } from './model';
import { MockOfflineError, MockPendingError, MockRepository, type MockApi } from './repository';
import { MockStore } from './store';

const opened: { name: string; store: MockStore }[] = [];
afterEach(async () => { for (const { store } of opened) await store.close(); for (const name of new Set(opened.map((s) => s.name))) await deleteDB(name); opened.length = 0; });
const fail = (status: number, kind: 'server' | 'network' | 'contract' = 'server', code = 'fixture') => new ApiError(kind, { status, code, message: 'fixture' });
/** Отказ с Retry-After (429, 503). */
const waitFor = (status: number, retryAfterMs: number) => new ApiError('server', { status, code: 'fixture', message: 'fixture', retryAfterMs });

/** Таймер повтора очереди для тестов: что и с какой задержкой запланировано, что отменено. */
type Later = (run: () => void, ms: number) => () => void;
function make(name = `mock-test-${crypto.randomUUID()}`, locks: LockManager | null = navigator.locks, later?: Later) {
  const report = vi.fn();
  const store = new MockStore(name, report); opened.push({ name, store });
  const sections = mockAttempt({ parts: [activePart('verbal1'), pendingPart('verbal2')], scope: 'verbal' });
  const api = {
    start: vi.fn(async () => mockAttempt({ parts: [pendingPart('verbal1'), pendingPart('verbal2')], scope: 'verbal' })),
    get: vi.fn(async () => sections), startPart: vi.fn(async () => sections), answers: vi.fn(async () => {}), essay: vi.fn(async () => {}),
    finish: vi.fn(async (): Promise<MockAttempt> => mockAttempt({ parts: [finishedPart('verbal1'), pendingPart('verbal2')], scope: 'verbal' })),
    abandon: vi.fn(async () => mockAttempt({ parts: [finishedPart('verbal1'), pendingPart('verbal2')], scope: 'verbal', finishedAt: new Date().toISOString(), abandoned: true })),
  } satisfies MockApi;
  const repo = new MockRepository(store, api, report, () => Date.now(), locks, later);
  const auto = vi.spyOn(repo, 'requestSync').mockImplementation(() => {});
  return { repo, store, api, report, auto, name };
}
async function seeded(attempt = mockAttempt({ parts: [activePart('verbal1'), pendingPart('verbal2')], scope: 'verbal' }), later?: Later) {
  const m = make(undefined, undefined, later);
  await m.repo.signedIn('a');
  const owner = (await m.store.currentOwner())!;
  await m.store.upsert(owner, attempt.id, () => storedMock(attempt, Date.now()));
  return { ...m, owner };
}

test('неотправленное пробника: ответы, концы частей и эссе — для «Выйти»; без входа — ничего', async () => {
  const m = await seeded();
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
  await m.store.upsert(m.owner, ATTEMPT_ID, (existing) => ({ ...existing!, answers: { [answerKey('verbal1', 0)]: answer(0), [answerKey('verbal1', 1)]: answer(1) }, unsent: [answerKey('verbal1', 0), answerKey('verbal1', 1)],
    finishes: { verbal1: { finishedAt: new Date().toISOString(), timedOut: false, sent: false }, verbal2: { finishedAt: new Date().toISOString(), timedOut: true, sent: true } },
    essay: { body: 'Unsent mock essay.', savedAt: new Date().toISOString(), unsent: true } }));
  expect(await m.repo.unsent()).toEqual({ answers: 2, results: 1, reports: 0, essays: 1 });
  await m.repo.signOut();
  expect(await m.repo.unsent()).toEqual({ answers: 0, results: 0, reports: 0, essays: 0 });
});

test('«Выйти и сохранить»: остаётся попытка с неотправленным, остальные уходят; владелец прежний', async () => {
  const m = await seeded();
  const other = mockAttempt({ id: '00000000-0000-4000-8000-0000000000f2', parts: [finishedPart('verbal1'), pendingPart('verbal2')], scope: 'verbal' });
  await m.store.upsert(m.owner, other.id, () => storedMock(other, Date.now()));
  await m.store.upsert(m.owner, ATTEMPT_ID, (existing) => ({ ...existing!, answers: { [answerKey('verbal1', 0)]: answer(0) }, unsent: [answerKey('verbal1', 0)] }));
  await m.repo.signOut({ keepUnsent: true });
  expect(await m.store.currentOwner()).toBeUndefined();
  expect(await m.store.list(m.owner)).toEqual([]);
  await m.repo.signedIn('a');
  expect(await m.store.currentOwner()).toEqual(m.owner);
  expect((await m.store.list(m.owner)).map((a) => a.attempt.id)).toEqual([ATTEMPT_ID]);
  // Вход того же человека досылает ответ.
  await m.repo.sync();
  expect(m.api.answers).toHaveBeenCalledTimes(1);
});

test('«сохранить» в одной вкладке, «удалить» в другой: вторая видит сохранённую попытку и стирает её', async () => {
  const m = await seeded();
  await m.store.upsert(m.owner, ATTEMPT_ID, (existing) => ({ ...existing!, answers: { [answerKey('verbal1', 0)]: answer(0) }, unsent: [answerKey('verbal1', 0)] }));
  const other = make(m.name); await other.repo.signedIn('a');
  await m.repo.signOut({ keepUnsent: true });
  expect((await other.repo.unsent()).answers).toBe(1);
  await other.repo.signOut();
  expect(await other.store.ownerOf('a')).toBeUndefined();
});

describe('хранилище', () => {
  test('владелец и попытка переживают перезапуск; другой человек стирает всё с отчётом без содержимого', async () => {
    const { store, report, name } = make();
    const owner = await store.signIn('a');
    const stored = { ...storedMock(mockAttempt(), Date.now()), answers: { 'verbal1/0': answer(0) }, unsent: ['verbal1/0'] };
    await store.upsert(owner, ATTEMPT_ID, () => stored);
    const restarted = make(name).store;
    expect(await restarted.signIn('a')).toEqual(owner);
    expect(await restarted.get(owner, ATTEMPT_ID)).toEqual(stored);
    const other = await restarted.signIn('b');
    expect(await restarted.list(other)).toEqual([]);
    expect(await store.get(owner, ATTEMPT_ID)).toBeUndefined();
    expect(await store.upsert(owner, ATTEMPT_ID, () => stored)).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    const db = await openDB(name); expect(await db.count('attempts')).toBe(0); db.close();
  });
  test('смена человека сообщает о потерянной очереди; нечитаемый владелец — новая ревизия', async () => {
    const report = vi.fn(); const name = `mock-test-${crypto.randomUUID()}`; const store = new MockStore(name, report); opened.push({ name, store });
    const owner = await store.signIn('a');
    await store.upsert(owner, ATTEMPT_ID, () => ({ ...storedMock(mockAttempt(), Date.now()), answers: { 'essay/0': answer(0) }, unsent: ['essay/0'] }));
    await store.signIn('b');
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'mock account changed: 1 attempts with unsent answers lost' }));
    const db = await openDB(name); await db.put('meta', 'broken', 'owner'); db.close();
    const next = await store.signIn('b');
    expect(next.revision).toBeGreaterThan(1000);
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'mock owner unreadable' }));
  });
  test('нечитаемая запись — в карантин с отчётом; выход стирает всё', async () => {
    const { store, report, name } = make();
    const owner = await store.signIn('a');
    await store.upsert(owner, ATTEMPT_ID, () => storedMock(mockAttempt(), Date.now()));
    const db = await openDB(name); await db.put('attempts', { secret: 'не в отчёт' }, 'a/broken'); await db.put('attempts', { broken: true }, `a/${ATTEMPT_ID}-2`); db.close();
    expect(await store.list(owner)).toHaveLength(1);
    expect(await store.get(owner, 'broken')).toBeUndefined();
    const raw = await openDB(name); await raw.put('attempts', 'broken again', 'a/again'); raw.close();
    expect(await store.get(owner, 'again')).toBeUndefined();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock record unreadable: 2 quarantined' }));
    expect(JSON.stringify(report.mock.calls)).not.toContain('не в отчёт');
    await store.signOut(owner);
    expect(await store.owns(owner)).toBe(false); expect(await store.currentOwner()).toBeUndefined();
    const inspected = await openDB(name); expect(await inspected.count('quarantine')).toBe(0); inspected.close();
    await store.signOut(owner);
  });
  test('уборка оставляет незаконченные, неотправленные и три последних законченных', async () => {
    const { store } = make();
    const owner = await store.signIn('a');
    const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-00000000010${i}`);
    for (const [i, id] of ids.entries()) {
      const finished = i < 5;
      await store.upsert(owner, id, () => ({ ...storedMock(mockAttempt({ id, ...(finished && { finishedAt: new Date().toISOString() }) }), 1000 + i),
        ...(i === 0 && { essay: { body: 'x', savedAt: new Date().toISOString(), unsent: true } }) }));
    }
    await store.prune(owner);
    expect((await store.list(owner)).map((m) => m.attempt.id).sort()).toEqual([ids[0], ids[2], ids[3], ids[4], ids[5]]);
    await store.prune(owner);
  });
  test('новая версия базы в другой вкладке закрывает соединение, следующая операция открывает заново', async () => {
    const { store, name } = make();
    const owner = await store.signIn('a');
    const newer = await openDB(name, 2); newer.close();
    // База уже версии 2: открыть версию 1 нельзя — операция сообщает об ошибке, а не висит.
    await expect(store.get(owner, ATTEMPT_ID)).rejects.toThrow();
  });
});

describe('попытка', () => {
  test('старт создаёт попытку и запускает первую часть; уже идущую не трогает', async () => {
    const m = make(); await m.repo.signedIn('a');
    expect(await m.repo.start('dev-practice-1', 'verbal')).toBe(ATTEMPT_ID);
    expect(m.api.startPart).toHaveBeenCalledExactlyOnceWith(ATTEMPT_ID, 'verbal1');
    expect((await m.repo.get(ATTEMPT_ID))?.attempt.parts[0]?.status).toBe('active');
    m.api.start.mockResolvedValueOnce(mockAttempt({ parts: [activePart('essay')] }));
    await m.repo.start('dev-practice-1', 'essay');
    expect(m.api.startPart).toHaveBeenCalledTimes(1);
  });
  test('отказ старта: без сети — та же ошибка; 401 — выход на вход и пауза', async () => {
    const m = make(); await m.repo.signedIn('a');
    const unauthorized = vi.fn(); m.repo.setUnauthorizedHandler(unauthorized);
    m.api.start.mockRejectedValueOnce(fail(0, 'network'));
    await expect(m.repo.start('f', 'full')).rejects.toMatchObject({ kind: 'network' });
    m.api.start.mockRejectedValueOnce(fail(500));
    await expect(m.repo.start('f', 'full')).rejects.toMatchObject({ status: 500 });
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock API failed: 500' }));
    m.api.start.mockRejectedValueOnce(fail(401));
    await expect(m.repo.start('f', 'full')).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).toHaveBeenCalledOnce(); expect(m.repo.storageStatus()).toBe('loading');
    await expect(m.repo.start('f', 'full')).rejects.toThrow('mock action without session');
  });
  test('401, который сессия пропустила (поздний ответ старого входа), не ставит пробник на паузу', async () => {
    const m = make(); await m.repo.signedIn('a'); m.repo.setUnauthorizedHandler(() => false);
    m.api.start.mockRejectedValueOnce(fail(401));
    await expect(m.repo.start('f', 'full')).rejects.toMatchObject({ status: 401 });
    expect(m.repo.storageStatus()).not.toBe('loading');
  });
  test('загрузка: своя копия, с сервера, без сети, чужая и сбой сервера', async () => {
    const m = make(); await m.repo.signedIn('a');
    m.api.get.mockRejectedValueOnce(fail(0, 'network'));
    await expect(m.repo.load(ATTEMPT_ID)).rejects.toBeInstanceOf(MockOfflineError);
    expect((await m.repo.load(ATTEMPT_ID))?.attempt.id).toBe(ATTEMPT_ID);
    expect(m.api.get).toHaveBeenCalledTimes(2);
    await m.repo.load(ATTEMPT_ID);
    expect(m.api.get).toHaveBeenCalledTimes(2);
    m.api.get.mockRejectedValueOnce(fail(0, 'network'));
    expect(await m.repo.load(ATTEMPT_ID, true)).toBeDefined();
    m.api.get.mockRejectedValueOnce(fail(404));
    expect(await m.repo.load('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
    m.api.get.mockRejectedValueOnce(fail(502));
    expect(await m.repo.load(ATTEMPT_ID, true)).toBeDefined();
    m.api.get.mockRejectedValueOnce(fail(502));
    await expect(m.repo.load('00000000-0000-4000-8000-0000000000fe')).rejects.toMatchObject({ status: 502 });
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock API failed: 502' }));
  });
  test('сверка с сервером — только без очереди: с неотправленным своя копия без чтения; после доставки — чтение', async () => {
    // Чтение после дедлайна закрывает часть на сервере: ответы из очереди должны успеть раньше. Очередь доставляет
    // экран (useMockRefresh) до сверки, а не load: load зовёт и сам круг отправки.
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    expect((await m.repo.load(ATTEMPT_ID, true))?.unsent).toEqual(['verbal1/0']);
    expect(m.api.get).not.toHaveBeenCalled();
    expect(m.api.answers).not.toHaveBeenCalled();
    await m.repo.sync();
    await m.repo.load(ATTEMPT_ID, true);
    expect(m.api.get).toHaveBeenCalledTimes(1);
    expect(m.api.answers.mock.invocationCallOrder.at(-1)!).toBeLessThan(m.api.get.mock.invocationCallOrder[0]!);
  });
  test('сверка при открытии — под замком очереди: очередь, потом чтение; ответ во время чтения уходит после', async () => {
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    let during: Promise<void> | undefined;
    m.api.get.mockImplementationOnce(async () => {
      // Человек ответил, пока шло чтение: отправка ждёт замок, а снимок сервера этого ответа не знает.
      await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1, { optionIds: ['B'] }));
      during = m.repo.sync();
      return mockAttempt({ parts: [activePart('verbal1'), pendingPart('verbal2')], scope: 'verbal' });
    });
    expect(await m.repo.refresh(ATTEMPT_ID)).toBe(true);
    expect(m.api.answers.mock.invocationCallOrder[0]!).toBeLessThan(m.api.get.mock.invocationCallOrder[0]!);
    expect(m.api.answers).toHaveBeenCalledOnce();
    await during;
    expect(m.api.answers).toHaveBeenLastCalledWith(ATTEMPT_ID, 'verbal1', [expect.objectContaining({ position: 1 })]);
    // Снимок без ответа лёг в копию, пока ответ был в очереди, — и не стёр его.
    const stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.answers['verbal1/1']).toMatchObject({ optionIds: ['B'] });
    expect(stored.unsent).toEqual([]);
  });
  test('сверка без Web Locks: очередь не уходит, отчёт; без очереди чтение есть', async () => {
    const n = make(undefined, null); await n.repo.signedIn('a');
    const owner = (await n.store.currentOwner())!;
    await n.store.upsert(owner, ATTEMPT_ID, () => storedMock(mockAttempt({ parts: [activePart('verbal1'), pendingPart('verbal2')], scope: 'verbal' }), Date.now()));
    expect(await n.repo.refresh(ATTEMPT_ID)).toBe(true);
    expect(n.api.get).toHaveBeenCalledOnce();
    expect(n.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock sync unavailable: Web Locks missing' }));
    await n.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    expect(await n.repo.refresh(ATTEMPT_ID)).toBe(false);
    expect((await n.repo.get(ATTEMPT_ID))!.unsent).toEqual(['verbal1/0']);
    expect(n.api.answers).not.toHaveBeenCalled();
    expect(n.api.get).toHaveBeenCalledOnce();
  });
  test('сверка сделана, только если чтение дошло до сервера: ответ и окончательный отказ — да; сеть и 5xx — нет', async () => {
    const m = await seeded();
    m.api.get.mockRejectedValueOnce(fail(0, 'network'));
    expect(await m.repo.refresh(ATTEMPT_ID)).toBe(false);
    m.api.get.mockRejectedValueOnce(fail(502));
    expect(await m.repo.refresh(ATTEMPT_ID)).toBe(false);
    m.api.get.mockRejectedValueOnce(fail(404));
    expect(await m.repo.refresh(ATTEMPT_ID)).toBe(true);
    expect(await m.repo.refresh(ATTEMPT_ID)).toBe(true);
    expect(m.api.get).toHaveBeenCalledTimes(4);
  });
  test('время на вопросе при уходе: ответ получает всё время и снова в очереди, answeredAt тот же', async () => {
    // Ответил быстро, подумал и нажал Next: иначе сервер получит слишком короткое время, а медиана меньше 15 с
    // прячет балл честной попытки как небрежной.
    const m = await seeded();
    const given = answer(0, { elapsedMs: 5_000 });
    await m.repo.answer(ATTEMPT_ID, 'verbal1', given);
    await m.repo.sync();
    const syncs = m.auto.mock.calls.length;
    await m.repo.move(ATTEMPT_ID, 'verbal1', 1, { position: 0, ms: 42_000 });
    let stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.answers['verbal1/0']).toEqual({ ...given, elapsedMs: 42_000 });
    expect(stored.unsent).toEqual(['verbal1/0']);
    expect(m.auto).toHaveBeenCalledTimes(syncs + 1);
    // Вопрос без ответа — только время; меньше записанного — ответ не трогается.
    await m.repo.move(ATTEMPT_ID, 'verbal1', 0, { position: 1, ms: 3_000 });
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenLastCalledWith(ATTEMPT_ID, 'verbal1', [{ ...given, elapsedMs: 42_000 }]);
    await m.repo.move(ATTEMPT_ID, 'verbal1', 1, { position: 0, ms: 30_000 });
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual([]);
    expect(m.auto).toHaveBeenCalledTimes(syncs + 1);
    // Конец секции на вопросе: его время — в ответе, и ответ в очереди раньше конца части.
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1, { elapsedMs: 2_000 }));
    await m.repo.sync();
    await m.repo.finish(ATTEMPT_ID, 'verbal1', false, { position: 1, ms: 9_000 });
    stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.answers['verbal1/1']?.elapsedMs).toBe(9_000);
    expect(stored.elapsed['verbal1/1']).toBe(9_000);
    expect(stored.unsent).toEqual(['verbal1/1']);
    // После конца части ответ не меняется: сервер их уже не примет.
    await m.repo.move(ATTEMPT_ID, 'verbal1', 1, { position: 1, ms: 60_000 });
    expect((await m.repo.get(ATTEMPT_ID))!.answers['verbal1/1']?.elapsedMs).toBe(9_000);
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenLastCalledWith(ATTEMPT_ID, 'verbal1', [expect.objectContaining({ position: 1, elapsedMs: 9_000 })]);
    expect(m.api.answers.mock.invocationCallOrder.at(-1)!).toBeLessThan(m.api.finish.mock.invocationCallOrder[0]!);
  });
  test('эссе длиннее предела — отказ записи, но пробники на устройстве не выключаются', async () => {
    const m = await seeded(mockAttempt({ parts: [activePart('essay')], scope: 'essay' }));
    await expect(m.repo.essay(ATTEMPT_ID, 'x'.repeat(20_001))).rejects.toBeInstanceOf(z.ZodError);
    expect(m.repo.storageStatus()).toBe('ready');
    await m.repo.essay(ATTEMPT_ID, 'x'.repeat(20_000));
    expect((await m.repo.get(ATTEMPT_ID))?.essay?.body).toHaveLength(20_000);
  });
  test('ответ, позиция, эссе и конец пишутся на устройство; после конца ответ не записывается', async () => {
    const m = await seeded();
    const first = answer(0);
    await m.repo.answer(ATTEMPT_ID, 'verbal1', first);
    await m.repo.move(ATTEMPT_ID, 'verbal1', 3, { position: 0, ms: 4200 });
    await m.repo.move(ATTEMPT_ID, 'verbal1', 2);
    await m.repo.finish(ATTEMPT_ID, 'verbal1', false);
    await m.repo.finish(ATTEMPT_ID, 'verbal1', true);
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1));
    await m.repo.essay(ATTEMPT_ID, 'not in scope');
    const stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.answers).toEqual({ 'verbal1/0': first });
    expect(stored.unsent).toEqual(['verbal1/0']);
    expect(stored.positions).toEqual({ verbal1: 2 }); expect(stored.elapsed).toEqual({ 'verbal1/0': 4200 });
    expect(stored.finishes.verbal1).toMatchObject({ timedOut: false, sent: false });
    expect(stored.essay).toBeUndefined();
    await m.repo.move('missing', 'verbal1', 1);
    await expect(m.repo.answer('missing', 'verbal1', answer(0))).rejects.toThrow('mock write not saved');
  });
  test('конец по таймеру — на дедлайне; вышедшее время закрывает часть «по таймеру» и без флага', async () => {
    const m = await seeded(mockAttempt({ parts: [activePart('essay', { remainingSeconds: 0 })] }));
    await m.repo.essay(ATTEMPT_ID, 'Late text');
    await m.repo.finish(ATTEMPT_ID, 'essay', false);
    const stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.finishes.essay).toEqual({ finishedAt: stored.attempt.parts[0]!.deadline, timedOut: true, sent: false });
    await m.repo.essay(ATTEMPT_ID, 'after the end');
    expect((await m.repo.get(ATTEMPT_ID))!.essay?.body).toBe('Late text');
  });
  test('незаконченная попытка на устройстве — самая свежая', async () => {
    const m = await seeded();
    expect((await m.repo.active())?.attempt.id).toBe(ATTEMPT_ID);
    await m.repo.finish(ATTEMPT_ID, 'verbal1', false);
    expect((await m.repo.active())?.attempt.id).toBe(ATTEMPT_ID);
    const owner = m.owner;
    await m.store.upsert(owner, ATTEMPT_ID, (s) => s && { ...s, attempt: { ...s.attempt, finishedAt: new Date().toISOString() } });
    expect(await m.repo.active()).toBeUndefined();
  });
});

describe('очередь', () => {
  test('порядок: текст эссе → ответы → конец части; подтверждается только неизменённое', async () => {
    const m = await seeded(mockAttempt({ parts: [activePart('essay'), pendingPart('verbal1')] }));
    const calls: string[] = [];
    m.api.essay.mockImplementation(async () => { calls.push('essay'); await m.repo.essay(ATTEMPT_ID, 'changed while sending'); });
    m.api.finish.mockImplementation(async () => { calls.push('finish');
      return mockAttempt({ parts: [finishedPart('essay', { essay: { claim: 'c', instructions: 'i', body: 'changed while sending', savedAt: new Date().toISOString(), revision: 2 } }), pendingPart('verbal1')] }); });
    await m.repo.essay(ATTEMPT_ID, 'First draft');
    await m.repo.sync();
    expect(calls).toEqual(['essay']);
    expect((await m.repo.get(ATTEMPT_ID))!.essay).toMatchObject({ body: 'changed while sending', unsent: true });
    m.api.essay.mockImplementation(async () => { calls.push('essay'); });
    await m.repo.finish(ATTEMPT_ID, 'essay', false);
    await m.repo.sync();
    expect(calls).toEqual(['essay', 'essay', 'finish']);
    expect(m.api.finish).toHaveBeenCalledWith(ATTEMPT_ID, 'essay', expect.any(String), false);
    const stored = (await m.repo.get(ATTEMPT_ID))!;
    expect(stored.finishes.essay?.sent).toBe(true); expect(stored.essay?.unsent).toBe(false);
  });
  test('ответ, изменённый во время отправки, остаётся в очереди; пачка с неверным ответом делится', async () => {
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1));
    m.api.answers.mockImplementationOnce(async () => { await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1, { optionIds: ['C'] })); });
    await m.repo.sync();
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual([answerKey('verbal1', 1)]);
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(2));
    m.api.answers.mockRejectedValueOnce(fail(400)).mockResolvedValueOnce(undefined).mockRejectedValueOnce(fail(400));
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(4);
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual([]);
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock sync rejected: 400 fixture' }));
    // Отклонённое — повод сверить попытку с сервером.
    expect(m.api.get).toHaveBeenCalled();
  });
  test('отказ сервера, пока ответ меняли, — круг заканчивается, а следующие ответы уходят', async () => {
    // После отказа круг сверяет попытку (load), а в очереди ещё новый выбор: сверка не должна ждать сам этот круг.
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    m.api.answers.mockImplementationOnce(async () => { await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0, { optionIds: ['C'] })); throw fail(400); });
    let finished = false;
    void m.repo.sync().then(() => { finished = true; });
    await vi.waitFor(() => expect(finished).toBe(true));
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual(['verbal1/0']);
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenLastCalledWith(ATTEMPT_ID, 'verbal1', [expect.objectContaining({ optionIds: ['C'] })]);
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual([]);
  });
  test('сбой сервера — повтор с нарастающей задержкой до потолка; успех сбрасывает; без сети — ждём online', async () => {
    // Иначе очередь висит до перезагрузки, а итог вечно «Отправляем ответы…».
    const planned: number[] = [], cancelled: number[] = [];
    let retry: (() => void) | undefined;
    const m = await seeded(undefined, (run, ms) => { planned.push(ms); retry = run; return () => { cancelled.push(ms); }; });
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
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
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toEqual([]);
    expect(planned).toHaveLength(7);
    expect(cancelled).toHaveLength(6);
    // Без сети повтора по таймеру нет — круг запустит событие online; после успеха задержка снова с начала.
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(1));
    m.api.answers.mockRejectedValueOnce(fail(0, 'network'));
    await m.repo.sync();
    expect(planned).toHaveLength(7);
    m.api.answers.mockRejectedValueOnce(fail(502));
    await m.repo.sync();
    expect(planned.at(-1)).toBe(2_000);
    // Выход отменяет запланированный повтор.
    await m.repo.signOut();
    expect(cancelled).toHaveLength(7);
  });
  test('403 (права кончились) — повтора по таймеру нет, ответы ждут; 429 и 503 — через Retry-After, не дольше минуты (#67)', async () => {
    const planned: number[] = [];
    const m = await seeded(undefined, (_run, ms) => { planned.push(ms); return () => {}; });
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    m.api.answers.mockRejectedValue(fail(403));
    await m.repo.sync();
    await m.repo.sync();
    expect(planned).toEqual([]);
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).not.toEqual([]);
    m.api.answers.mockRejectedValueOnce(waitFor(429, 17_000));
    await m.repo.sync();
    m.api.answers.mockRejectedValueOnce(waitFor(503, 3_600_000));
    await m.repo.sync();
    expect(planned).toEqual([17_000, 60_000]);
  });
  test('без сети и при 401 круг прерывается; сбой сервера откладывает только эту попытку', async () => {
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    m.api.answers.mockRejectedValueOnce(fail(0, 'network'));
    await m.repo.sync();
    m.api.answers.mockRejectedValueOnce(fail(503));
    await m.repo.finish(ATTEMPT_ID, 'verbal1', false);
    await m.repo.sync();
    expect(m.api.finish).not.toHaveBeenCalled();
    expect((await m.repo.get(ATTEMPT_ID))!.unsent).toHaveLength(1);
    const unauthorized = vi.fn(); m.repo.setUnauthorizedHandler(unauthorized);
    m.api.answers.mockRejectedValueOnce(fail(401));
    await m.repo.sync();
    expect(unauthorized).toHaveBeenCalledOnce();
    await m.repo.sync();
    expect(m.api.answers).toHaveBeenCalledTimes(3);
  });
  test('сервер отказал в конце части — конец снимается с очереди, попытка сверяется', async () => {
    const m = await seeded();
    await m.repo.finish(ATTEMPT_ID, 'verbal1', true);
    m.api.finish.mockRejectedValueOnce(fail(409, 'server', 'mock_finished'));
    await m.repo.sync();
    expect(m.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock sync rejected: 409 mock_finished' }));
    expect(m.api.get).toHaveBeenCalledOnce();
  });
  test('старт следующей части и «End test» — только после доставки очереди', async () => {
    const m = await seeded();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    await m.repo.finish(ATTEMPT_ID, 'verbal1', false);
    m.api.answers.mockRejectedValueOnce(fail(0, 'network'));
    await expect(m.repo.startPart(ATTEMPT_ID, 'verbal2')).rejects.toBeInstanceOf(MockPendingError);
    expect(m.api.startPart).not.toHaveBeenCalled();
    m.api.startPart.mockResolvedValueOnce(mockAttempt({ parts: [finishedPart('verbal1'), activePart('verbal2')], scope: 'verbal' }));
    await m.repo.startPart(ATTEMPT_ID, 'verbal2');
    expect((await m.repo.get(ATTEMPT_ID))!.attempt.parts[1]?.status).toBe('active');
    m.api.abandon.mockRejectedValueOnce(fail(500));
    await expect(m.repo.abandon(ATTEMPT_ID)).rejects.toMatchObject({ status: 500 });
    await m.repo.abandon(ATTEMPT_ID);
    expect((await m.repo.get(ATTEMPT_ID))!.attempt.abandoned).toBe(true);
  });
  test('один круг на вызовы подряд; без Web Locks отправки нет и есть отчёт', async () => {
    const m = await seeded();
    m.auto.mockRestore();
    await m.repo.answer(ATTEMPT_ID, 'verbal1', answer(0));
    await Promise.all([m.repo.sync(), m.repo.sync()]);
    await vi.waitFor(() => expect(m.api.answers).toHaveBeenCalledOnce());
    const n = make(undefined, null); await n.repo.signedIn('a'); n.auto.mockRestore();
    await n.repo.sync();
    expect(n.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock sync unavailable: Web Locks missing' }));
  });
  test('выход стирает попытки; сбой хранилища — недоступно с отчётом без содержимого', async () => {
    const m = await seeded();
    await m.repo.signOut();
    expect(await m.repo.get(ATTEMPT_ID)).toBeUndefined();
    expect(await m.repo.active()).toBeUndefined();
    const n = make(); await n.repo.signedIn('a');
    vi.spyOn(n.store, 'list').mockRejectedValue(new Error('broken'));
    expect(await n.repo.active()).toBeUndefined();
    expect(n.repo.storageStatus()).toBe('unavailable');
    vi.spyOn(n.store, 'upsert').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await expect(n.repo.answer(ATTEMPT_ID, 'verbal1', answer(0))).rejects.toThrow();
    expect(n.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock storage failed: QuotaExceededError' }));
    vi.spyOn(n.store, 'signIn').mockRejectedValue(new Error('broken'));
    await n.repo.signedIn('b');
    expect(n.repo.storageStatus()).toBe('unavailable');
  });
  test('другая вкладка: другой человек — эта ждёт входа; тот же человек заново — новая ревизия', async () => {
    const m = make(); await m.repo.signedIn('a');
    const other = make(m.name); await other.repo.signedIn('b');
    await vi.waitFor(() => expect(m.repo.storageStatus()).toBe('loading'));
    expect(await m.store.currentOwner()).toMatchObject({ userId: 'b' });
    await other.repo.signOut(); await other.repo.signedIn('a');
    await vi.waitFor(() => expect(m.repo.storageStatus()).toBe('ready'));
    expect(m.auto).toHaveBeenCalled();
  });
});

describe('отказы хранилища и сервера', () => {
  test('401 без обработчика только ставит паузу; не ApiError — отчёт хранилища без содержимого', async () => {
    const m = make(); await m.repo.signedIn('a');
    m.api.start.mockRejectedValueOnce(fail(401));
    await expect(m.repo.start('f', 'full')).rejects.toMatchObject({ status: 401 });
    expect(m.repo.storageStatus()).toBe('loading');
    const n = make(); await n.repo.signedIn('a');
    n.api.start.mockRejectedValueOnce(new Error('secret text'));
    await expect(n.repo.start('f', 'full')).rejects.toThrow('secret text');
    expect(n.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock storage failed: Error' }));
    n.api.start.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    await expect(n.repo.start('f', 'full')).rejects.toThrow('aborted');
  });
  test('сбой записи ответа сервера, чтения и выхода — недоступно, с отчётом', async () => {
    const m = make(); await m.repo.signedIn('a');
    vi.spyOn(m.store, 'upsert').mockRejectedValueOnce(new Error('broken'));
    await expect(m.repo.start('f', 'verbal')).rejects.toThrow('broken');
    expect(m.repo.storageStatus()).toBe('unavailable');
    const n = make(); await n.repo.signedIn('a');
    vi.spyOn(n.store, 'get').mockRejectedValueOnce(new Error('broken'));
    expect(await n.repo.get(ATTEMPT_ID)).toBeUndefined();
    expect(n.repo.storageStatus()).toBe('unavailable');
    const o = make(); await o.repo.signedIn('a');
    vi.spyOn(o.store, 'ownerOf').mockRejectedValueOnce(new Error('broken'));
    await o.repo.signOut();
    expect(o.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'mock storage failed: Error' }));
  });
  test('хранилище: неверная запись откатывает транзакцию; чужой владелец не читает список; чужие сообщения канала не слушаются', async () => {
    const { store, name } = make();
    const owner = await store.signIn('a');
    // Неотправленный ответ без самого ответа — схема не пропустит.
    await expect(store.upsert(owner, ATTEMPT_ID, () => ({ ...storedMock(mockAttempt(), Date.now()), unsent: ['verbal1/0'] }))).rejects.toThrow();
    expect(await store.get(owner, ATTEMPT_ID)).toBeUndefined();
    expect(await store.list({ userId: 'b', revision: owner.revision })).toEqual([]);
    const heard = vi.fn(); store.subscribe(heard);
    const channel = new BroadcastChannel(name); channel.postMessage({ kind: 'nonsense' }); channel.postMessage({ kind: 'attempt', ids: ['x'] }); channel.close();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledExactlyOnceWith({ kind: 'attempt', ids: ['x'], remote: true }));
  });
});
