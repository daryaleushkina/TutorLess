// Данные эссе с сервера: «Мои эссе» с остатком лимита (вкладка «Экзамен», письмо, оценка, итог пробника), одно эссе
// (письмо и оценка) и темы X8. Ключи начинаются с 'essays' и 'essay': после оценки и правки абзаца их перечитывают.
import { deleteEssay, getEssay, isApiError, listEssays, type Essay, type EssayList, type EssayQuota } from '@greprep/api-client';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Dict } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { onUnauthorized, useAccount } from '../session/session';
import type { Shell } from '../shell';
import { useShell } from '../shellContext';
import { bindTrainingSession, type DeviceRepository } from '../training/session';
import { essayDrafts } from './drafts';
import { deliverDrafts } from './save';
import { essayOnDevice } from './rules';

export const ESSAYS_KEY = 'essays';
export const ESSAY_KEY = 'essay';

/**
 * Черновики эссе следуют за входом, как хранилища тренировок и пробников: выход и другой аккаунт стирают их с
 * устройства. Зовёт App — поэтому этот модуль в первом пакете, и вкладка «Экзамен» из пакета разделов не тянет
 * отдельный кусок (sections.build.test.ts).
 */
export function useEssaySession(queryClient: QueryClient, shell: Shell): void {
  useEffect(() => bindTrainingSession(queryClient, shell, essayDraftSession(queryClient)), [queryClient, shell]);
}

/** Досылку черновиков ведёт одна вкладка: вход будит и соседние, а слать одно и то же из каждой незачем. */
export const ESSAY_DELIVERY_LOCK = 'greprep-essay-drafts-delivery';

/**
 * Хранилище черновиков для связи со входом, плюс досылка: вход того же человека (и открытие приложения с живой сессией)
 * отправляет черновики, оставленные «Выйти и сохранить» или не дошедшие с экрана эссе, — обещание окна выхода
 * «отправим, когда вы снова войдёте» верно и для эссе. Безнадёжные стираются, разошедшиеся ждут выбора версии на экране.
 */
export function essayDraftSession(client: QueryClient, locks: LockManager | null | undefined = globalThis.navigator?.locks): DeviceRepository {
  return {
    setUnauthorizedHandler: () => essayDrafts.setUnauthorizedHandler(),
    pause: () => essayDrafts.pause(),
    signOut: (options) => essayDrafts.signOut(options),
    signedIn: async (userId) => {
      await essayDrafts.signedIn(userId);
      // Нечего слать — ни блокировки, ни запросов: так открывается почти каждое приложение.
      if (essayDrafts.unsent(userId).length === 0) return;
      const deliver = async () => {
        if (!(await deliverDrafts(userId)).includes('sent')) return;
        // Открытые «Мои эссе» и эссе — с дошедшим текстом, а не с прочитанным до досылки.
        await Promise.all([client.invalidateQueries({ queryKey: [ESSAYS_KEY, userId] }), client.invalidateQueries({ queryKey: [ESSAY_KEY, userId] })]);
      };
      // ifAvailable: досылку уже ведёт соседняя вкладка — эта не ждёт и не повторяет её запросы.
      if (locks) await locks.request(ESSAY_DELIVERY_LOCK, { ifAvailable: true }, async (lock) => { if (lock) await deliver(); });
      else await deliver();
    },
  };
}

/** enabled — у TOEFL эссе Issue нет, список не нужен. */
export function useEssays(enabled = true) {
  const owner = useAccount().id;
  return useQuery({ queryKey: [ESSAYS_KEY, owner], queryFn: ({ signal }) => listEssays({ signal }), staleTime: 0, enabled });
}

export function useEssay(id: string) {
  const owner = useAccount().id;
  return useQuery({ queryKey: [ESSAY_KEY, owner, id], queryFn: ({ signal }) => getEssay(id, { signal }).then((essay) => essayOnDevice(essay, Date.now())), staleTime: 0 });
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
    case 'essay_meta_text': return error.fragment ? t.essay.metaTextOf(error.fragment) : text.metaText;
    case 'essay_limit_reached': return text.limit(resetsAt && day(resetsAt, locale));
    case 'essay_scoring_unavailable': return text.unavailable;
    case 'essay_scoring_failed': return text.failed;
    // У человека уже идут две оценки других эссе (#80): оценка этого не начата — ждать нечего, а «не удалось» неправда.
    case 'essay_evaluations_busy': return text.busy;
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

/**
 * Эссе нет на сервере — удалено здесь или на другом устройстве (#78). Только 404 с кодом not_found: другой отказ (сеть,
 * сбой, ответ не по договору) ничего не говорит о том, есть ли эссе, и текст человека из-за него не стирается.
 */
export const isEssayGone = (error: unknown): boolean => isApiError(error) && error.code === 'not_found';

/**
 * Действие экрана (сохранение, оценка, правка абзаца) узнало, что эссе удалено: перечитать его — 404 переведёт экран в
 * «Эссе не найдено», а тот сотрёт черновик устройства; «Мои эссе» — перечитать без него.
 */
export function essayVanished(client: QueryClient, owner: string, id: string): void {
  void client.invalidateQueries({ queryKey: [ESSAY_KEY, owner, id], exact: true });
  void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
}

/**
 * Сколько ответов с эссе легло в кэш. Новый ответ узнаётся по счётчику, а не по dataUpdatedAt: у того миллисекунды, и два
 * ответа подряд в одну миллисекунду выглядят одним — экран открытия ждал второй ответ, уже пришедший, вечно (#143).
 */
export const essayResponses = (client: QueryClient, owner: string, id: string): number =>
  client.getQueryState([ESSAY_KEY, owner, id])?.dataUpdateCount ?? 0;

/** Последний ответ сервера об этом эссе — «его нет» (кэш запроса эссе). */
export const essayGoneInCache = (client: QueryClient, owner: string, id: string): boolean =>
  isEssayGone(client.getQueryState([ESSAY_KEY, owner, id])?.error);

/**
 * Удалить эссе тренировки насовсем (#78): на сервере, затем черновик устройства и кэш. Эссе, которого на сервере уже нет
 * (404 — удалено с другого устройства), считается удалённым. Отказ (нет сети, идёт оценка) — исключение, черновик и кэш
 * на месте.
 */
export async function removeEssay(client: QueryClient, owner: string, id: string): Promise<void> {
  try {
    await deleteEssay(id);
  } catch (error) {
    if (!isEssayGone(error)) throw error;
  }
  essayDrafts.remove(owner, id);
  client.removeQueries({ queryKey: [ESSAY_KEY, owner, id], exact: true });
  client.setQueryData<EssayList>([ESSAYS_KEY, owner], (list) => list && { ...list, items: list.items.filter((item) => item.id !== id) });
  void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
}

/** Оценка и проверка абзаца на сервере идут до 3 минут; эссе во время них перезапрашиваем раз в 3 с. */
export const WAIT_POLL_MS = 3000;
export const WAIT_LIMIT_MS = 180_000;

/**
 * Отказ, после которого неизвестно, идёт ли оценка: сеть, ответ не по договору, сбой сервера, «оценка уже идёт»
 * (essay_evaluation_pending). Повторная отправка тогда списала бы вторую оценку, поэтому экран ждёт ответа getEssay.
 * Отказы по коду (мало слов, пометки, лимит, оценка выключена или не удалась) — окончательные: оценки нет.
 */
export function uncertainFailure(error: unknown): boolean {
  if (!isApiError(error) || error.kind !== 'server' || error.code === 'essay_evaluation_pending') return true;
  return error.status >= 500 && error.code !== 'essay_scoring_failed' && error.code !== 'essay_scoring_unavailable';
}

/**
 * Ожидание идущей оценки: эссе перезапрашивается сразу и потом раз в 3 с, пока сервер не скажет, что оценка
 * закончилась, но не дольше 3 минут. onSettled — эссе без идущей оценки (кэш уже обновлён) или undefined, если время
 * вышло. Пока ждём, оценка заново не отправляется (решение после обзора Android, 10.12.2026).
 */
/** Эссе с сервера сейчас, мимо кэша (и в кэш): решение «ждать или отправлять» — только по свежему ответу. */
export const fetchEssay = (client: QueryClient, owner: string, id: string) =>
  client.fetchQuery({ queryKey: [ESSAY_KEY, owner, id], queryFn: ({ signal }) => getEssay(id, { signal }).then((essay) => essayOnDevice(essay, Date.now())), staleTime: 0, retry: false });

export function useEssayWait(id: string, active: boolean, onSettled: (essay: Essay | undefined) => void): void {
  const client = useQueryClient();
  const owner = useAccount().id;
  const settled = useRef(onSettled);
  useLayoutEffect(() => { settled.current = onSettled; });
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const finish = (essay: Essay | undefined) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      clearTimeout(limit);
      settled.current(essay);
    };
    // Свой срок: без сети опрос стоит на паузе (onlineManager) и сам до проверки времени не дойдёт.
    const limit = setTimeout(() => finish(undefined), WAIT_LIMIT_MS);
    const poll = async () => {
      const essay = await fetchEssay(client, owner, id)
        // Сеть или сбой одного опроса — не конец ожидания: следующий опрос через 3 с (401 обработает кэш запросов).
        .catch(() => undefined);
      if (stopped) return;
      if (essay && !essay.evaluating) {
        void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
        finish(essay);
      } else if (Date.now() - started >= WAIT_LIMIT_MS) finish(undefined);
      else timer = setTimeout(() => void poll(), WAIT_POLL_MS);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); clearTimeout(limit); };
  }, [active, client, owner, id]);
}

/** Сеть недоступна (отказ или запрос стоит на паузе) — экран говорит «Нет сети», а не «Не получилось». */
