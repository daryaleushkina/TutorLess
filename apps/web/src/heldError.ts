import { useState } from 'react';

/** Поля результата useQuery и useInfiniteQuery, по которым виден отказ без данных и его перезапрос. */
interface QueryState {
  status: 'pending' | 'error' | 'success';
  fetchStatus: 'fetching' | 'paused' | 'idle';
  error: unknown;
  errorUpdatedAt: number;
  dataUpdatedAt: number;
}

/**
 * Отказ запроса без данных держится на экране, пока перезапрос не ответит (#110, решение Даши 14.12.2026). TanStack Query
 * v5 на время перезапроса возвращает такой запрос в pending и стирает ошибку: экран мигал скелетом и рисовал отказ заново —
 * «Попробовать снова» пересоздавалась, фокус с клавиатуры терялся, диктор перечитывал загрузку. Перезапрос бывает и без
 * человека: возврат в окно, появление сети, сигнал другой вкладки. Здесь запрос, пока идёт перезапрос после отказа, —
 * в том же отказе и с той же ошибкой: «Нет сети» не сменится на «Не получилось», а isRetrying скажет кнопке «Загружаем…».
 * Ошибка помнится по errorUpdatedAt своего запроса: новый ключ (другой фильтр, экзамен) чужой отказ не унаследует.
 */
export function useHeldError<Q extends QueryState>(query: Q): Q {
  const [held, setHeld] = useState<{ at: number; error: unknown }>();
  // Запомнить отказ — в отрисовке, а не в эффекте: перезапрос может начаться в том же кадре, и эффект его уже не застал бы.
  if (query.error != null && held?.at !== query.errorUpdatedAt) setHeld({ at: query.errorUpdatedAt, error: query.error });
  if (held === undefined || query.status !== 'pending' || query.fetchStatus === 'idle'
    || held.at !== query.errorUpdatedAt || query.dataUpdatedAt >= held.at) return query;
  // Вид отказа без данных, как у самого TanStack Query: экраны ветвятся по isError, «Нет сети» читает error.
  return { ...query, status: 'error', error: held.error, isError: true, isPending: false, isLoading: false, isLoadingError: true } as Q;
}

/** Отказ на экране, а запрос уже идёт снова: кнопка повтора — «Загружаем…» и второй раз его не шлёт. Без сети запрос ждёт
 *  её на паузе — тогда кнопка прежняя: обещать загрузку, которой нет, незачем. */
export function isRetrying(query: { isError: boolean; fetchStatus: 'fetching' | 'paused' | 'idle' }): boolean {
  return query.isError && query.fetchStatus === 'fetching';
}
