// «Вся история» (G7): все тренировки активного экзамена по дням, новые сверху, с фильтром по разделу. Старые
// догружаются кнопкой «Показать ещё» по 20 (решение Даши 05.12.2026): лента без конца прятала бы конец списка, а
// кнопка оставляет его видимым и управляемым. Строка ведёт туда же, куда на «Прогрессе» (G1).
import { getTrainingHistory, listMocks, type Section } from '@greprep/api-client';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { AlertIcon, BackIcon, OfflineIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import { useAccount } from '../../session/session';
import { useShell } from '../../shellContext';
import { useBackButton } from '../../telegram/hooks';
import { useActiveExam } from '../../training/exam';
import { trainingRepository } from '../../training/repository';
import { useOnline } from '../../useOnline';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';
import { HistoryRow } from './HistoryRow';
import { historyDays, historyFilters, historyRowMeta, sectionNameLang } from './progress';
import { useToday } from './useToday';
import { isOffline } from '../../offline';
import { isRetrying, useHeldError } from '../../heldError';
import { RetryButton } from '../../components/RetryButton';
import { MOCKS_KEY } from '../../mock/hooks';
import { finishedAttempts, mockFormTitle, PastAttempt } from '../exam/PastAttempt';

/** Страница «Показать ещё» (решение Даши 05.12.2026). */
export const HISTORY_PAGE = 20;

export function HistoryScreen() {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  const today = useToday();
  const heading = useId();
  const { section } = useSearch({ from: '/app/tabs/progress/history' });
  // Родная кнопка Telegram ведёт к родителю маршрута, а не по истории: мини-апп открывают и глубокой ссылкой.
  useBackButton(shell === 'telegram' ? () => void navigate({ to: '/progress' }) : null);
  // Разделы фильтра — из того же каталога тренировок, что на главной (общий кэш): только где есть задания.
  const options = useQuery({ queryKey: ['training-options', owner, exam], queryFn: ({ signal }) => trainingRepository.options(exam, signal) });
  // Ключ начинается с 'history': очередь ответов, ушедшая на сервер, помечает устаревшей и эту историю (useTrainingUpdates).
  // Отказ без списка держится до ответа перезапроса (#110): сигнал другой вкладки не мигает скелетом.
  const history = useHeldError(useInfiniteQuery({
    queryKey: ['history', owner, exam, 'pages', section ?? 'all'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => getTrainingHistory({ exam, limit: HISTORY_PAGE, ...(section && { section }), ...(pageParam && { cursor: pageParam }) }, { signal }),
    getNextPageParam: (page) => page.next ?? undefined,
    // Смена фильтра не мигает скелетом: прежний список остаётся под aria-busy, пока грузится новый. Без сети новый не
    // придёт — тогда не показываем строки прежнего фильтра под новой кнопкой, а говорим «Нет сети».
    placeholderData: (previous) => online ? keepPreviousData(previous) : undefined,
  }));
  const offline = isOffline(online, history);
  // Пробники (#65): законченные попытки — отдельным блоком над тренировками, только без фильтра раздела (попытка — не
  // тренировка одного раздела). Из того же каталога, что вкладка «Экзамен»; список тренировок его не ждёт.
  const gre = exam !== 'toefl';
  const mocks = useQuery({ queryKey: [MOCKS_KEY, owner, exam], queryFn: ({ signal }) => listMocks({ exam }, { signal }), enabled: gre && !section });
  const attempts = gre && !section ? finishedAttempts(mocks.data) : [];
  // Фильтр не появляется после списка: ждём каталог, пока он грузится с первой попытки. Отказал, повторяет из-за
  // сети или стоит на паузе — список его не ждёт (повторы занимают секунды).
  const ready = Boolean(history.data) && (!options.isPending || offline || options.failureCount > 0 || options.fetchStatus === 'paused');
  const items = history.data?.pages.flatMap((page) => page.items) ?? [];
  const filters = historyFilters(options.data, section);
  // У placeholderData курсор — от прежнего фильтра: кнопка ждёт свою первую страницу.
  const more = Boolean(history.data?.pages.at(-1)?.next);
  // Без сети запрос страницы стоит на паузе, а не падает: помним, какую страницу какого фильтра человек попросил.
  const page = `${section ?? 'all'}:${history.data?.pages.length ?? 0}`;
  const [waiting, setWaiting] = useState<string>();
  const stalled = offline && waiting === page;
  const select = (next: Section | undefined) => void navigate({ to: '/progress/history', search: next ? { section: next } : {}, replace: true, resetScroll: false });
  return <section className={`${styles.screen} ${styles.progress} ${styles.history}`} aria-busy={!ready && !offline && !history.isError || history.isPlaceholderData}>
    {shell === 'site' && <Link to="/progress" className={styles.wordsBack}><BackIcon />{t.back}</Link>}
    <h1 id={heading} className={styles.title}>{t.progress.history}</h1>
    {/* Применённый фильтр видно всегда, даже без каталога, без сети и после отказа страницы раздела: иначе его нельзя
        было бы снять и вернуться к уже загруженному списку. Пока грузится первый раз — не появляется после списка. */}
    {(ready || offline || history.isError) && (section || filters.length > 1) && <div className={`${styles.segment} ${styles.historyFilter}`} role="group" aria-label={t.progress.filter}>
      <button type="button" aria-pressed={!section} onClick={() => select(undefined)}>{t.progress.filterAll}</button>
      {filters.map((entry) => <button type="button" key={entry} lang={sectionNameLang(entry)} aria-pressed={section === entry} onClick={() => select(entry)}>{t.sections[entry]}</button>)}
    </div>}
    {/* Как на G1: без сети или после неудачного обновления загруженное остаётся, сверху — тихая строка. */}
    {ready && (offline || history.isRefetchError) && <p role="status" className={home.notice}>{offline ? <OfflineIcon /> : <AlertIcon />}{offline ? t.progress.staleOffline : t.progress.staleFailed}</p>}
    {ready && attempts.length > 0 && <div className={styles.historyDay}>
      <h2 id={`${heading}-mocks`}>{t.mock.historyTitle}</h2>
      <ul className={styles.historyList} aria-labelledby={`${heading}-mocks`}>
        {attempts.map((attempt) => <li key={attempt.id}><PastAttempt attempt={attempt} title={mockFormTitle(mocks.data, attempt.formId, attempt.title, t)} /></li>)}
      </ul>
    </div>}
    {ready ? items.length === 0 ? <p className={styles.lead}>{section ? <>{t.progress.historyEmptySection.before}<span lang={sectionNameLang(section)}>{t.sections[section]}</span>{t.progress.historyEmptySection.after}</>
      : t.progress.historyEmpty}</p> : <>
      {historyDays(items, today, locale, t).map((day) => <div key={day.key} className={styles.historyDay}>
        <h2 id={`${heading}-${day.key}`}>{day.title}</h2>
        <ul className={styles.historyList} aria-labelledby={`${heading}-${day.key}`}>
          {day.items.map((item) => <HistoryRow key={item.id} item={item} meta={historyRowMeta(item, locale, t)} origin={section ? { section } : {}} />)}
        </ul>
      </div>)}
      {more && <div className={styles.historyMore}>
        {/* Загруженное остаётся на экране. Без сети запрос страницы ждёт её сам (TanStack ставит его на паузу),
            кнопка повторяет сразу. */}
        {(history.isFetchNextPageError || stalled) && <p role="status">{offline ? t.progress.moreOffline : t.progress.moreFailed}</p>}
        <button type="button" className={styles.wordsMore} disabled={history.isFetchingNextPage || history.isPlaceholderData}
          aria-busy={history.isFetchingNextPage} onClick={() => { setWaiting(page); void history.fetchNextPage(); }}>
          {history.isFetchingNextPage ? t.progress.moreLoading : history.isFetchNextPageError || stalled ? t.home.retry : t.words.more}
        </button>
      </div>}
    </> : offline || history.isError ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.progress.historyFailedTitle}</h2>
      <p>{offline ? t.progress.historyOfflineText : t.home.failedText}</p>
      <RetryButton className={home.retry} retrying={isRetrying(history)} onRetry={() => void history.refetch()} />
    </div> : <HistorySkeleton />}
  </section>;
}

function HistorySkeleton() {
  const { t } = useI18n();
  const sk = (className: string | undefined) => <span className={`${styles.progressSk} ${className}`} />;
  // Те же дни и строки, что у готового списка: подмена данными ничего не сдвигает.
  return <>
    <p role="status" className="visually-hidden">{t.progress.historyLoading}</p>
    <div className={styles.historySkeleton} aria-hidden="true">{[2, 3].map((rows, day) => <div key={day} className={styles.historyDay}>
      {sk(styles.progressSkLine)}
      <div className={styles.historyList}>{Array.from({ length: rows }, (_, index) => <div key={index} className={styles.progressRow}>
        {sk(styles.historySkDot)}<span>{sk(styles.progressSkTitle)}{sk(styles.progressSkLine)}</span>
      </div>)}</div>
    </div>)}</div>
  </>;
}
