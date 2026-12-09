// Данные эссе с сервера: «Мои эссе» с остатком лимита (вкладка «Экзамен», письмо, оценка, итог пробника), одно эссе
// (письмо и оценка) и темы X8. Ключи начинаются с 'essays' и 'essay': после оценки и правки абзаца их перечитывают.
import { getEssay, isApiError, listEssays, type Essay, type EssayList, type EssayQuota } from '@greprep/api-client';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { Dict } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { onUnauthorized, useAccount } from '../session/session';
import type { Shell } from '../shell';
import { useShell } from '../shellContext';
import { bindTrainingSession } from '../training/session';
import { essayDrafts } from './drafts';

export const ESSAYS_KEY = 'essays';
export const ESSAY_KEY = 'essay';

/**
 * Черновики эссе следуют за входом, как хранилища тренировок и пробников: выход и другой аккаунт стирают их с
 * устройства. Зовёт App — поэтому этот модуль в первом пакете, и вкладка «Экзамен» из пакета разделов не тянет
 * отдельный кусок (sections.build.test.ts).
 */
export function useEssaySession(queryClient: QueryClient, shell: Shell): void {
  useEffect(() => bindTrainingSession(queryClient, shell, essayDrafts), [queryClient, shell]);
}

/** enabled — у TOEFL эссе Issue нет, список не нужен. */
export function useEssays(enabled = true) {
  const owner = useAccount().id;
  return useQuery({ queryKey: [ESSAYS_KEY, owner], queryFn: ({ signal }) => listEssays({ signal }), staleTime: 0, enabled });
}

export function useEssay(id: string) {
  const owner = useAccount().id;
  return useQuery({ queryKey: [ESSAY_KEY, owner, id], queryFn: ({ signal }) => getEssay(id, { signal }), staleTime: 0 });
}

/** День сброса лимита — «14 января». */
export const day = (iso: string, locale: Locale) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(iso));

/**
 * Ответ сервера после оценки или правки: эссе — сразу в кэш (экран не ждёт перечитывания), остаток лимита — в «Мои
 * эссе»; сам список перечитывается, когда понадобится.
 */
export function applyEssay(client: QueryClient, owner: string, essay: Essay, quota: EssayQuota) {
  client.setQueryData<Essay>([ESSAY_KEY, owner, essay.id], essay);
  client.setQueryData<EssayList>([ESSAYS_KEY, owner], (list) => list && { ...list, quota });
  void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
}

/**
 * Отказ действия — текст по коду договора, а не по message (задание, «API»). fallback — свои слова экрана для сети и
 * неизвестного отказа (у старта эссе текст ещё не написан); resetsAt — дата новых оценок для «лимит исчерпан».
 */
export function essayErrorText(error: unknown, t: Dict, locale: Locale, resetsAt: string | undefined, fallback: { offline: string; other: string } = t.essay.errors): string {
  const text = t.essay.errors;
  if (!isApiError(error)) return fallback.other;
  if (error.kind === 'network') return fallback.offline;
  switch (error.code) {
    case 'essay_too_short': return text.tooShort;
    case 'essay_meta_text': return text.metaText;
    case 'essay_limit_reached': return text.limit(resetsAt && day(resetsAt, locale));
    case 'essay_scoring_unavailable': return text.unavailable;
    case 'essay_scoring_failed': return text.failed;
    case 'essay_read_only': return text.readOnly;
    case 'no_essay_topics': return t.essay.noTopics;
    default: return fallback.other;
  }
}

/** Текст отказа для экрана; 401 — тихий повторный вход, как у запросов данных. */
export function useEssayError() {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const client = useQueryClient();
  const owner = useAccount().id;
  return (error: unknown, fallback?: { offline: string; other: string }): string => {
    onUnauthorized(client, error, shell === 'telegram');
    return essayErrorText(error, t, locale, client.getQueryData<EssayList>([ESSAYS_KEY, owner])?.quota.resetsAt, fallback);
  };
}

/** Сеть недоступна (отказ или запрос стоит на паузе) — экран говорит «Нет сети», а не «Не получилось». */
export const networkFailure = (error: unknown) => isApiError(error) && error.kind === 'network';
