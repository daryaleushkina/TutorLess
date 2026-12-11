import { afterEach, expect, test, vi } from 'vitest';
import { draftKey, essayDrafts } from '../essay/drafts';
import { mockRepository } from '../mock/repository';
import { wordRepository } from '../learn/repository';
import { trainingRepository } from '../training/repository';
import { fakeServer, user } from '../test/app';
import { essay, ESSAY_ID, essayServer } from '../test/essay';
import { SEND_BEFORE_SIGN_OUT_MS, sendUnsent, unsentOnDevice } from './beforeSignOut';

const OWNER = user().id;

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test('отправка перед выходом ждёт не дольше срока: зависший запрос не держит кнопку', async () => {
  vi.useFakeTimers();
  const never = new Promise<void>(() => {});
  vi.spyOn(trainingRepository, 'sync').mockReturnValue(never);
  vi.spyOn(wordRepository, 'releaseKnown').mockResolvedValue();
  vi.spyOn(wordRepository, 'sync').mockReturnValue(never);
  vi.spyOn(mockRepository, 'sync').mockResolvedValue();
  let done = false;
  const sending = sendUnsent(OWNER).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(SEND_BEFORE_SIGN_OUT_MS - 1);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await sending;
  expect(done).toBe(true);
  expect(trainingRepository.sync).toHaveBeenCalledTimes(1);
  expect(wordRepository.releaseKnown).toHaveBeenCalledTimes(1);
});

test('все очереди ушли раньше срока — не ждём остаток', async () => {
  vi.spyOn(trainingRepository, 'sync').mockResolvedValue();
  vi.spyOn(wordRepository, 'releaseKnown').mockResolvedValue();
  vi.spyOn(wordRepository, 'sync').mockRejectedValue(new Error('words failed'));
  vi.spyOn(mockRepository, 'sync').mockResolvedValue();
  const started = performance.now();
  await sendUnsent(OWNER);
  expect(performance.now() - started).toBeLessThan(SEND_BEFORE_SIGN_OUT_MS);
});

test('подсчёт перед выходом тоже ждёт не дольше срока: IndexedDB, которая не отвечает, не занимает «Выйти» навсегда', async () => {
  vi.useFakeTimers();
  vi.spyOn(trainingRepository, 'unsent').mockReturnValue(new Promise(() => {}));
  vi.spyOn(wordRepository, 'unsent').mockResolvedValue({ answers: 0, results: 0, reports: 0, essays: 0 });
  vi.spyOn(mockRepository, 'unsent').mockResolvedValue({ answers: 0, results: 0, reports: 0, essays: 0 });
  let result: unknown = 'pending';
  const counting = unsentOnDevice(OWNER).then((value) => { result = value; });
  await vi.advanceTimersByTimeAsync(SEND_BEFORE_SIGN_OUT_MS - 1);
  expect(result).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  await counting;
  expect(result).toBeUndefined();
});

test('черновики эссе уходят перед выходом по правилам версий: дошедший больше не считается, разошедшийся остаётся до выбора', async () => {
  const other = '00000000-0000-4000-8000-0000000000e2';
  const fresh = essayServer(essay({ body: 'Start.', revision: 4 }));
  const diverged = essayServer(essay({ id: other, body: 'Start.', revision: 4 }));
  fakeServer({ ...fresh.handlers, ...diverged.handlers });
  diverged.elsewhere('Written on the phone.');
  vi.spyOn(trainingRepository, 'sync').mockResolvedValue();
  vi.spyOn(wordRepository, 'releaseKnown').mockResolvedValue();
  vi.spyOn(wordRepository, 'sync').mockResolvedValue();
  vi.spyOn(mockRepository, 'sync').mockResolvedValue();
  const nothing = { answers: 0, results: 0, reports: 0, essays: 0 };
  for (const repository of [trainingRepository, wordRepository, mockRepository]) vi.spyOn(repository, 'unsent').mockResolvedValue(nothing);
  await essayDrafts.signedIn(OWNER);
  const savedAt = new Date().toISOString();
  expect(essayDrafts.save(OWNER, ESSAY_ID, { body: 'Start. Unsent.', savedAt, sent: false, base: 4 })).toBe(true);
  expect(essayDrafts.save(OWNER, other, { body: 'Start. Mine.', savedAt, sent: false, base: 4 })).toBe(true);
  expect(await unsentOnDevice(OWNER)).toMatchObject({ essays: 2 });
  await sendUnsent(OWNER);
  // keepalive: «Выйти» не ждёт дольше срока, а ответ должен дойти и после закрытой вкладки.
  expect(fresh.sent.saves).toEqual([{ body: 'Start. Unsent.', savedAt, keepalive: true, ifMatch: '"4"' }]);
  expect(diverged.sent.saves).toEqual([]);
  expect(await unsentOnDevice(OWNER)).toMatchObject({ essays: 1 });
  expect(JSON.parse(localStorage.getItem(draftKey(other)) ?? '{}')).toMatchObject({ body: 'Start. Mine.', sent: false });
});
