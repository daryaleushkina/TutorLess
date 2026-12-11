import { afterEach, expect, test, vi } from 'vitest';
import { mockRepository } from '../mock/repository';
import { wordRepository } from '../learn/repository';
import { trainingRepository } from '../training/repository';
import { SEND_BEFORE_SIGN_OUT_MS, sendUnsent } from './beforeSignOut';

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
