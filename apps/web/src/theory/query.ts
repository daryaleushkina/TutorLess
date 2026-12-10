import { getTheory, isApiError, type TheoryArticle } from '@greprep/api-client';
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { useAccount } from '../session/session';
import { TRAINING_HEADERS } from '../training/capabilities';

/** Статья меняется редко: открытая раз за сессию страницы не перезапрашивается при каждом переходе. */
const THEORY_STALE_MS = 10 * 60_000;
// Последняя открытая статья читается без сети, пока страница приложения открыта (офлайн «по силам», R18): кэш
// запросов живёт в памяти, а сервис-воркера у веба нет — после перезагрузки без сети не откроется и само приложение.
const THEORY_KEEP_MS = 24 * 60 * 60_000;

/**
 * Статья теории темы. Ключ — человек и тема: смена аккаунта не показывает чужое. Заголовок возможностей — как у
 * тренировок: мини-проверки видов, которых клиент не умеет, сервер не отдаёт (docs/HANDOFF.md, «Теория по темам»).
 */
export function theoryQuery(owner: string, topicId: string) {
  return queryOptions({
    queryKey: ['theory', owner, topicId],
    // Тема из адреса — внешний ввод: сгенерированный клиент кодирует её (urlEncodeParameters), а «.» и «..»
    // encodeURIComponent не кодирует — браузер схлопнул бы их в соседний путь, и http.ts их отвергает. Таких тем не
    // бывает: это «статьи нет», а не сбой.
    // Без signal: уход со страницы до ответа не обрывает запрос — статья всё равно ляжет в кэш и потом откроется без
    // сети, а оборванный запрос React Query откатил бы в «не загружено».
    // Статьи нет (404, 400) или прав нет (403) — это ответ, а не сбой: он замещает статью в кэше. Ошибка легла бы рядом
    // со старыми данными, и следующий сетевой сбой вернул бы на экран снятую или закрытую статью как «копию без сети».
    queryFn: async (): Promise<TheoryArticle | TheoryGone> => {
      if (topicId === '.' || topicId === '..') return { gone: 'missing' };
      try {
        return await getTheory(topicId, { headers: TRAINING_HEADERS });
      } catch (error) {
        if (theoryMissing(error)) return { gone: 'missing' };
        if (theoryForbidden(error)) return { gone: 'forbidden' };
        throw error;
      }
    },
    staleTime: THEORY_STALE_MS,
    gcTime: THEORY_KEEP_MS,
  });
}

/**
 * Каждое открытие спрашивает сервер (`refetchOnMount: 'always'`): статью из памяти экран показывает только без сети, а
 * не вместо ответа — её могли снять или закрыть (как Apple и Android, решение по обзору безопасности 07.12.2026).
 */
export function useTheory(topicId: string, enabled = true) {
  const owner = useAccount().id;
  return useQuery({ ...theoryQuery(owner, topicId), enabled, refetchOnMount: 'always' });
}

/** Ответ «статьи нет» или «прав нет» вместо статьи (theoryQuery). */
export interface TheoryGone { gone: 'missing' | 'forbidden' }

export function theoryGone(data: TheoryArticle | TheoryGone | undefined): TheoryGone['gone'] | undefined {
  return data && 'gone' in data ? data.gone : undefined;
}

/** 403 — прав на платное нет у всего аккаунта (сервер отвечает им из проверки роли): статьи других тем тоже из памяти. */
export function forgetOtherTheory(client: QueryClient, owner: string, topicId: string) {
  client.removeQueries({ queryKey: ['theory', owner], predicate: (query) => query.queryKey[2] !== topicId });
}

function theoryForbidden(error: unknown): boolean {
  return isApiError(error) && error.kind === 'server' && error.status === 403;
}

/**
 * Статьи нет (тему сняли, статью убрали, в адресе не тема) — повтором не лечится; остальное — сеть или сбой с
 * повтором. 400 — тема длиннее договора в глубокой ссылке.
 */
function theoryMissing(error: unknown): boolean {
  return isApiError(error) && error.kind === 'server' && (error.status === 404 || error.status === 400);
}
