import { ApiError } from '@greprep/api-client';
import { expect, test, vi } from 'vitest';
import { QueueRetry, retryDelay, RETRY_MAX_MS } from './retry';

const fail = (status: number, retryAfterMs?: number) => new ApiError('server', { status, code: 'fixture', message: 'fixture', ...(retryAfterMs !== undefined && { retryAfterMs }) });

test('задержка: сбой — 2 с, 4 с… до минуты; 403 — без таймера; 429 и 503 — по Retry-After, не дольше минуты', () => {
  expect([0, 1, 2, 5, 6, 10].map((n) => retryDelay(fail(500), n))).toEqual([2_000, 4_000, 8_000, RETRY_MAX_MS, RETRY_MAX_MS, RETRY_MAX_MS]);
  expect(retryDelay(new ApiError('contract', { status: 200, message: 'bad body' }), 1)).toBe(4_000);
  expect(retryDelay(undefined, 0)).toBe(2_000);
  expect(retryDelay(fail(403), 0)).toBeUndefined();
  expect(retryDelay(fail(429, 17_000), 0)).toBe(17_000);
  expect(retryDelay(fail(503, 1_000), 4)).toBe(1_000);
  expect(retryDelay(fail(503, 3_600_000), 0)).toBe(RETRY_MAX_MS);
  // «Retry-After: 0» или дата в прошлом (прокси) — не подряд, а через секунду.
  expect(retryDelay(fail(429, 0), 3)).toBe(1_000);
  // Без заголовка и у других кодов Retry-After не главный — обычная задержка.
  expect(retryDelay(fail(503), 1)).toBe(4_000);
  expect(retryDelay(fail(502, 30_000), 0)).toBe(2_000);
});

test('круг: самая поздняя задержка из ставящих таймер; одни 403 — без таймера и без роста задержки; успех и стоп сбрасывают', () => {
  const planned: number[] = [], cancelled: number[] = [];
  const run = vi.fn();
  let fire = () => {};
  const retry = new QueueRetry(run, (go, ms) => { planned.push(ms); fire = go; return () => { cancelled.push(ms); }; });
  retry.defer(fail(500));
  retry.defer(fail(503, 30_000));
  retry.plan('later');
  expect(planned).toEqual([30_000]);
  fire();
  expect(run).toHaveBeenCalledTimes(1);
  // Права кончились у всех записей круга: повтора нет, и следующий сбой — снова со второй ступени, а не с минуты.
  retry.defer(fail(403));
  retry.plan('later');
  expect(planned).toEqual([30_000]);
  retry.defer(fail(403));
  retry.defer(fail(500));
  retry.plan('later');
  expect(planned).toEqual([30_000, 4_000]);
  retry.plan('later');
  expect(planned).toEqual([30_000, 4_000, 8_000]);
  expect(cancelled).toEqual([4_000]);
  retry.stop();
  expect(cancelled).toEqual([4_000, 8_000]);
  retry.defer(fail(500));
  retry.plan('later');
  expect(planned.at(-1)).toBe(2_000);
  retry.plan('done');
  retry.defer(fail(502));
  retry.plan('later');
  expect(planned.at(-1)).toBe(2_000);
});
