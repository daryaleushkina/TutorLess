// «Прогресс» (G1 в стиле B): насколько человек готов (точность Verbal и Quant и её ход), где проседает (с
// «Потренировать») и что занимается регулярно (календарь, короткая история). Примерного балла до пробников нет.
import { getProgress, getProgressCalendar, getTrainingHistory, isApiError, type Progress, type ProgressSection, type TrainingHistoryItem } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { AlertIcon, ChevronRightIcon, OfflineIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import { useAccount } from '../../session/session';
import { TYPE_LABELS } from '../../training/builder';
import { TRAINING_HEADERS } from '../../training/capabilities';
import { useActiveExam } from '../../training/exam';
import { SUPPORTED_TYPES } from '../../training/repository';
import { useOnline } from '../../useOnline';
import { accuracyPercent } from '../home/home';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';
import { AccuracyTrend } from './AccuracyTrend';
import { calendarKey, MonthCalendar } from './MonthCalendar';
import { answeredSections, historyMeta, historyTitle, monthOf, sectionDelta, sectionNameLang } from './progress';

/** Короткая история G1; вся — экран G7 (вторая часть). */
const HISTORY_LIMIT = 3;
const networkFailure = (error: unknown) => isApiError(error) && error.kind === 'network';

/**
 * Местная дата меняется в полночь и при возврате на экран на следующий день (вкладку оставили на ночь, мини-апп
 * свернули): иначе календарь выделял бы вчерашний день, а после конца месяца не пускал бы в новый.
 */
function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setToday((current) => { const now = new Date(); return now.toDateString() === current.toDateString() ? current : now; });
    const midnight = new Date(today); midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(refresh, midnight.getTime() - Date.now() + 1000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); };
  }, [today]);
  return today;
}

export function ProgressScreen() {
  const { t } = useI18n();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  // «Сегодня» экрана: от него текущий месяц, выделенный день и «Сегодня, 14:20» — одно значение до смены суток.
  const today = useToday();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const month = monthOf(today);
  // Свежие данные при каждом входе на вкладку, как на главной: после тренировки цифры уже другие.
  const progress = useQuery({ queryKey: ['progress', owner, exam], staleTime: 0,
    queryFn: ({ signal }) => getProgress({ exam, tz, types: SUPPORTED_TYPES }, { signal, headers: TRAINING_HEADERS }) });
  const calendar = useQuery({ queryKey: calendarKey(owner, exam, month), staleTime: 0,
    queryFn: ({ signal }) => getProgressCalendar({ exam, tz, month }, { signal }) });
  const history = useQuery({ queryKey: ['history', owner, exam, HISTORY_LIMIT], staleTime: 0,
    queryFn: ({ signal }) => getTrainingHistory({ exam, limit: HISTORY_LIMIT }, { signal }) });
  const queries = [progress, calendar, history];
  const empty = progress.data !== undefined && answeredSections(progress.data.sections).length === 0;
  const offline = !online || queries.some((query) => query.fetchStatus === 'paused' || networkFailure(query.error ?? query.failureReason));
  const unavailable = queries.some((query) => query.isError);
  const ready = empty || Boolean(progress.data && calendar.data && history.data);
  const retry = () => { for (const query of queries) if (query.isError || !query.data) void query.refetch(); };
  return <section className={`${styles.screen} ${styles.progress}`} aria-busy={!ready && !offline && !unavailable}>
    <h1 className={styles.title}>{t.tabs.progress}</h1>
    {ready && !empty && (offline || unavailable) && <p role="status" className={home.notice}>{offline ? <OfflineIcon /> : <AlertIcon />}{offline ? t.progress.staleOffline : t.progress.staleFailed}</p>}
    {ready ? empty ? <ProgressEmpty /> : <div className={styles.progressGrid} data-two-columns>
      <div className={styles.progressColumn}><AccuracyCard progress={progress.data!} /></div>
      <div className={styles.progressColumn}>
        {progress.data!.weakTopic && <WeakTopic topic={progress.data!.weakTopic} />}
        {/* Смена экзамена или месяца за полночь — календарь заново с текущего месяца, а не с пролистанного. */}
        <MonthCalendar key={`${exam}:${calendar.data!.month}`} owner={owner} exam={exam} tz={tz} today={today} current={calendar.data!} />
        {history.data!.items.length > 0 && <HistoryCard items={history.data!.items} today={today} />}
      </div>
    </div> : offline || unavailable ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.progress.failedTitle}</h2>
      <p>{offline ? t.progress.offlineText : t.home.failedText}</p>
      <button className={home.retry} type="button" onClick={retry}>{t.home.retry}</button>
    </div> : <ProgressSkeleton />}
  </section>;
}

function AccuracyCard({ progress }: { progress: Progress }) {
  const { t } = useI18n();
  const heading = useId();
  const sections = answeredSections(progress.sections);
  const groups = sections.map((section) => ({ section: section.section, types: progress.types.filter((type) => type.section === section.section) }))
    .filter((group) => group.types.length > 0);
  return <section className={styles.progressCard} aria-labelledby={heading}>
    <h2 id={heading}>{t.progress.accuracy}</h2>
    <dl className={styles.progressMetrics}>{sections.map((section, index) => <SectionMetric key={section.section} section={section} series={index} />)}</dl>
    <AccuracyTrend sections={sections} />
    {groups.length > 0 && <div className={styles.progressTypes}>{groups.map((group) =>
      <ul key={group.section} aria-label={t.progress.sectionTypes(t.sections[group.section])} data-section={group.section}>
        {group.types.map((type) => {
          const value = accuracyPercent(type.correct, type.total) ?? 0;
          return <li key={type.questionType}>
            <span lang="en">{TYPE_LABELS[type.questionType]}</span>
            <span className={styles.progressBar} aria-hidden="true"><span style={{ width: `${value}%` }} /></span>
            <b>{t.progress.percent(value)}</b>
          </li>;
        })}
      </ul>)}</div>}
  </section>;
}

function SectionMetric({ section, series }: { section: ProgressSection; series: number }) {
  const { t } = useI18n();
  const delta = sectionDelta(section);
  return <div className={styles.progressMetric} data-section={section.section}>
    <dt><span className={styles.progressSwatch} data-series={series} aria-hidden="true" /><span lang={sectionNameLang(section.section)}>{t.sections[section.section]}</span></dt>
    <dd className={styles.progressNumber}>{t.progress.percent(accuracyPercent(section.correct, section.total) ?? 0)}</dd>
    {delta !== null && <dd className={styles.progressDelta} data-trend={delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'}>{t.progress.delta(delta)}</dd>}
  </div>;
}

function WeakTopic({ topic }: { topic: NonNullable<Progress['weakTopic']> }) {
  const { t, locale } = useI18n();
  const heading = useId();
  const note = useId();
  return <section className={`${styles.progressCard} ${styles.progressWeak}`} aria-labelledby={heading}>
    <div><h2 id={heading}>{t.progress.weakest(topic.title[locale])}</h2><p id={note}>{t.progress.weakNote(Math.floor(topic.accuracy))}</p></div>
    {/* Тренировка по этой теме: конструктор выбирает её из topic (решение Даши 04.12.2026). */}
    <Link to="/training/new" search={{ section: topic.section, type: topic.questionType, topic: topic.topicId }} className={styles.progressAction}
      aria-describedby={heading}>{t.progress.practice}</Link>
  </section>;
}

function HistoryCard({ items, today }: { items: readonly TrainingHistoryItem[]; today: Date }) {
  const { t, locale } = useI18n();
  const heading = useId();
  return <section className={`${styles.progressCard} ${styles.progressHistory}`} aria-labelledby={heading}>
    <h2 id={heading}>{t.progress.history}</h2>
    <ul>{items.map((item) => {
      const single = item.questionTypes.length === 1;
      const body: ReactNode = <>
        <span className={styles.progressDot} aria-hidden="true" />
        <span><b lang={single ? 'en' : sectionNameLang(item.section)}>{historyTitle(item, t)}</b><small>{historyMeta(item, today, locale, t)}</small></span>
        {/* У незаконченной счёта нет: ход уже в подписи, а «3/10» рядом с «4 из 10» читалось бы как итог. */}
        {item.finishedAt && <span className={styles.progressResult}><span aria-hidden="true">{item.correct}/{item.size}</span><span className="visually-hidden">{t.progress.result(item.correct, item.size)}</span></span>}
        <ChevronRightIcon />
      </>;
      // Незаконченная открывается сессией (решение Даши 17.11.2026): ещё можно продолжить — продолжение, у «Проверки»
      // вышло время — экран сессии сам закроет её по лимиту и покажет итог. Разбор есть только у законченной.
      return <li key={item.id} data-section={item.section}>{!item.finishedAt
        ? <Link to="/training/$trainingId" params={{ trainingId: item.id }} className={styles.progressRow}>{body}</Link>
        : <Link to="/training/$trainingId/review" params={{ trainingId: item.id }} className={styles.progressRow}>{body}</Link>}</li>;
    })}</ul>
  </section>;
}

/** Ответов ещё нет: заголовок и одна строка (G6) и путь в первую тренировку, если на главной есть что начать. */
// Пустая вкладка — заголовок и одна строка, без кнопок (решение Даши 12.10.2026, пояснение к G6): путь в
// тренировку — соседняя вкладка «Тренировка».
function ProgressEmpty() {
  const { t } = useI18n();
  return <p className={styles.lead}>{t.progress.emptyText}</p>;
}

function ProgressSkeleton() {
  const { t } = useI18n();
  const sk = (className: string | undefined, key?: number) => <span key={key} className={`${styles.progressSk} ${className}`} />;
  const rows = [0, 1, 2];
  // Те же карточки, что у готового экрана: точность, месяц из шести недель и три строки истории.
  return <>
    <p role="status" className="visually-hidden">{t.progress.loading}</p>
    <div className={styles.progressGrid} data-two-columns aria-hidden="true">
      <div className={styles.progressColumn}><div className={styles.progressCard}>
        {sk(styles.progressSkTitle)}
        <div className={styles.progressMetrics}>{[0, 1].map((index) => <div key={index} className={styles.progressMetric}>{sk(styles.progressSkLine)}{sk(styles.progressSkNumber)}</div>)}</div>
        {sk(styles.progressSkPlot)}
        {rows.map((index) => sk(styles.progressSkLine, index))}
      </div></div>
      <div className={styles.progressColumn}>
        <div className={styles.progressCard}>{sk(styles.progressSkTitle)}<div className={styles.progressSkMonth}>{Array.from({ length: 42 }, (_, index) => sk(undefined, index))}</div></div>
        <div className={styles.progressCard}>{sk(styles.progressSkTitle)}{rows.map((index) => <div key={index} className={styles.progressMetric}>{sk(styles.progressSkTitle)}{sk(styles.progressSkLine)}</div>)}</div>
      </div>
    </div>
  </>;
}
