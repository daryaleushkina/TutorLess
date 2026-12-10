import { isApiError } from '@greprep/api-client';

/** Запрос не дошёл или оборвался (нет сети, срок, обрыв) — в отличие от ответа сервера и ответа не по договору. */
export function isNetworkError(error: unknown): boolean {
  return isApiError(error) && error.kind === 'network';
}

/** Состояние запроса TanStack Query, которого достаточно, чтобы решить «нет сети». */
interface QueryNetworkState {
  fetchStatus: 'fetching' | 'paused' | 'idle';
  error: unknown;
  failureReason: unknown;
}

/**
 * «Нет сети» для экрана с данными — одно правило на все экраны (обзор 10.12.2026; копии разошлись): сеть пропала,
 * запрос на паузе (TanStack ждёт сети) или уже первая попытка не дошла. failureReason виден, пока идут повторы, поэтому
 * человек видит «Нет сети» после первой неудачи, а не после всех повторов — на замёрзшей сети это минута загрузки.
 */
export function isOffline(online: boolean, ...queries: QueryNetworkState[]): boolean {
  return !online || queries.some((query) => query.fetchStatus === 'paused' || isNetworkError(query.error ?? query.failureReason));
}
