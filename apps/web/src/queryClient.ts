import { QueryCache, QueryClient } from '@tanstack/react-query';
import { onUnauthorized, SESSION_KEY } from './session/session';
import type { Shell } from './shell';
import { isNetworkError } from './offline';

/** Кэш запросов: сессия кончилась посреди работы (401 на запрос данных) — onUnauthorized решает, что делать. */
export function makeQueryClient(shell: Shell): QueryClient {
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.queryKey[0] !== SESSION_KEY[0]) onUnauthorized(queryClient, error, shell === 'telegram');
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // Повтор лечит только сеть; отказ сервера (401, 403, 400) повтором не лечится — сразу к обработке. Не больше двух
        // повторов: у запроса срок 15 с, и на замёрзшей сети третий повтор тянул загрузку до минуты (обзор 10.12.2026);
        // «Нет сети» экран показывает уже после первой неудачи (offline.ts).
        retry: (count, e) => isNetworkError(e) && count < 2,
      },
    },
  });
  return queryClient;
}
