import { afterEach, expect, test, vi } from 'vitest';
import { mockRepository } from '../mock/repository';
import { wordRepository } from '../learn/repository';
import { trainingRepository } from '../training/repository';
import { SEND_BEFORE_SIGN_OUT_MS, sendUnsent, unsentOnDevice } from './beforeSignOut';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test('отправка перед выходом ждёт не дольше срока: зависший запрос не держит кнопку', async () => {
  vi.useFakeTimers();
  const never = new Promise<void>(() => {});
  vi.spyOn(trainingRepository, 'sync').mockReturnValue(never);
  vi.spyOn(wordRepository, 'releaseKnown').mockResolvedValue();
  vi.spyOn(wordRepository, 'sync').mockReturnValue(never);
  vi.spyOn(mockRepository, 'sync').mockResolvedValue();
  let done = false;
  const sending = sendUnsent().then(() => { done = true; });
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
  await sendUnsent();
  expect(performance.now() - started).toBeLessThan(SEND_BEFORE_SIGN_OUT_MS);
});

test('подсчёт перед выходом тоже ждёт не дольше срока: IndexedDB, которая не отвечает, не занимает «Выйти» навсегда', async () => {
  vi.useFakeTimers();
  vi.spyOn(trainingRepository, 'unsent').mockReturnValue(new Promise(() => {}));
  vi.spyOn(wordRepository, 'unsent').mockResolvedValue({ answers: 0, results: 0, reports: 0, essays: 0 });
  vi.spyOn(mockRepository, 'unsent').mockResolvedValue({ answers: 0, results: 0, reports: 0, essays: 0 });
  let result: unknown = 'pending';
  const counting = unsentOnDevice('00000000-0000-4000-8000-000000000001').then((value) => { result = value; });
  await vi.advanceTimersByTimeAsync(SEND_BEFORE_SIGN_OUT_MS - 1);
  expect(result).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  await counting;
  expect(result).toBeUndefined();
});
