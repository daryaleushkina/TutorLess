import { ApiError } from '@greprep/api-client';
import { expect, it } from 'vitest';
import { isNetworkError, isOffline } from './offline';

const network = new ApiError('network', { message: 'GET /x: network error' });
const server = new ApiError('server', { status: 500, code: 'internal', message: 'GET /x: 500' });
const query = (over: Partial<{ fetchStatus: 'fetching' | 'paused' | 'idle'; error: unknown; failureReason: unknown }> = {}) =>
  ({ fetchStatus: 'idle' as const, error: null, failureReason: null, ...over });

it('отказ сети — только ApiError вида network', () => {
  expect(isNetworkError(network)).toBe(true);
  expect(isNetworkError(server)).toBe(false);
  expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(false);
});

it('«нет сети»: сеть пропала, запрос на паузе, ошибка или первая неудача сети у любого из запросов', () => {
  expect(isOffline(false, query())).toBe(true);
  expect(isOffline(true, query({ fetchStatus: 'paused' }))).toBe(true);
  expect(isOffline(true, query({ error: network }))).toBe(true);
  // Повтор ещё идёт, а первая попытка уже не дошла: failureReason.
  expect(isOffline(true, query({ fetchStatus: 'fetching', failureReason: network }))).toBe(true);
  expect(isOffline(true, query(), query({ failureReason: network }))).toBe(true);
  expect(isOffline(true, query({ error: server }))).toBe(false);
  expect(isOffline(true, query({ failureReason: server }))).toBe(false);
  expect(isOffline(true, query(), query())).toBe(false);
  expect(isOffline(true)).toBe(false);
});
