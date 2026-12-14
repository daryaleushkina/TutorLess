// «Прогресс» (G1 в стиле B): насколько человек готов (точность Verbal и Quant и её ход), где проседает (с
// «Потренировать») и что занимается регулярно (календарь, короткая история). Примерного балла до пробников нет.
import { getProgress, getProgressCalendar, getTrainingHistory, listMocks, type MockAttemptBrief, type Progress, type ProgressSection, type TrainingHistoryItem } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { AlertIcon, OfflineIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import { useAccount } from '../../session/session';
import { TYPE_LABELS } from '../../training/builder';
import { useActiveExam } from '../../training/exam';
import { SUPPORTED_TYPES } from '../../training/repository';
import { useOnline } from '../../useOnline';
import { accuracyPercent } from '../home/home';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';
import { AccuracyTrend } from './AccuracyTrend';
import { calendarKey, MonthCalendar } from './MonthCalendar';
import { HistoryRow } from './HistoryRow';
import { answeredSections, historyMeta, monthOf, sectionDelta, sectionNameLang } from './progress';
import { useToday } from './useToday';
import { isOffline } from '../../offline';
import { isRetryingAll, useHeldError } from '../../heldError';
import { RetryButton } from '../../components/RetryButton';
import { MOCKS_KEY } from '../../mock/hooks';
import { finishedAttempts, mockFormTitle, PastAttempt } from '../exam/PastAttempt';

/** Короткая история G1; вся — экран G7 по ссылке «Вся история». */
const HISTORY_LIMIT = 3;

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
  // Отказ без данных держится до ответа перезапроса (#110): сигнал другой вкладки не мигает скелетом.
  const progress = useHeldError(useQuery({ queryKey: ['progress', owner, exam],
    queryFn: ({ signal }) => getProgress({ exam, tz, types: SUPPORTED_TYPES }, { signal }) }));
  const calendar = useHeldError(useQuery({ queryKey: calendarKey(owner, exam, month),
    queryFn: ({ signal }) => getProgressCalendar({ exam, tz, month }, { signal }) }));
  const history = useHeldError(useQuery({ queryKey: ['history', owner, exam, HISTORY_LIMIT],
    queryFn: ({ signal }) => getTrainingHistory({ exam, limit: HISTORY_LIMIT }, { signal }) }));
  // Пробник (#65): последняя законченная попытка с оценкой — из того же каталога, что вкладка «Экзамен» (общий кэш).
  // Экран его не ждёт и без него не ломается: карточка появляется, когда каталог пришёл.
  const gre = exam !== 'toefl';
  const mocks = useQuery({ queryKey: [MOCKS_KEY, owner, exam], queryFn: ({ signal }) => listMocks({ exam }, { signal }), enabled: gre });
  const lastMock = finishedAttempts(mocks.data).find((attempt) => attempt.verbal || attempt.quant);
  const mockCard = gre && lastMock && <MockCard attempt={lastMock} title={mockFormTitle(mocks.data, lastMock.formId, lastMock.title, t)} />;
  const queries = [progress, calendar, history];
  const empty = progress.data !== undefined && answeredSections(progress.data.sections).length === 0;
  const offline = isOffline(online, ...queries);
  const unavailable = queries.some((query) => query.isError);
  const ready = empty || Boolean(progress.data && calendar.data && history.data);
  const retry = () => { for (const query of queries) if (query.isError || !query.data) void query.refetch(); };
  return <section className={`${styles.screen} ${styles.progress}`} aria-busy={!ready && !offline && !unavailable}>
    <h1 className={styles.title}>{t.tabs.progress}</h1>
    {ready && !empty && (offline || unavailable) && <p role="status" className={home.notice}>{offline ? <OfflineIcon /> : <AlertIcon />}{offline ? t.progress.staleOffline : t.progress.staleFailed}</p>}
    {ready ? empty ? <><ProgressEmpty />{mockCard}</> : <div className={styles.progressGrid} data-two-columns>
      <div className={styles.progressColumn}><AccuracyCard progress={progress.data!} /></div>
      <div className={styles.progressColumn}>
        {mockCard}
        {progress.data!.weakTopic && <WeakTopic topic={progress.data!.weakTopic} />}
        {/* Смена экзамена или месяца за полночь — календарь заново с текущего месяца, а не с пролистанного. */}
        <MonthCalendar key={`${exam}:${calendar.data!.month}`} owner={owner} exam={exam} tz={tz} today={today} current={calendar.data!} />
        {history.data!.items.length > 0 && <HistoryCard items={history.data!.items} today={today} />}
      </div>
    </div> : offline || unavailable ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.progress.failedTitle}</h2>
      <p>{offline ? t.progress.offlineText : t.home.failedText}</p>
      <RetryButton className={home.retry} retrying={isRetryingAll(queries)} onRetry={retry} />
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

/** Пробный экзамен (#65, сводка Даше 07.12.2026): последний примерный балл с пометкой «наша оценка», строка ведёт к итогу X7. */
function MockCard({ attempt, title }: { attempt: MockAttemptBrief; title: string }) {
  const { t } = useI18n();
  const heading = useId();
  return <section className={`${styles.progressCard} ${styles.progressMock}`} aria-labelledby={heading}>
    <h2 id={heading}>{t.mock.progressTitle}</h2>
    <PastAttempt attempt={attempt} title={title} />
  </section>;
}

function HistoryCard({ items, today }: { items: readonly TrainingHistoryItem[]; today: Date }) {
  const { t, locale } = useI18n();
  const heading = useId();
  return <section className={`${styles.progressCard} ${styles.progressHistory}`} aria-labelledby={heading}>
    <h2 id={heading}>{t.progress.history}</h2>
    <ul>{items.map((item) => <HistoryRow key={item.id} item={item} meta={historyMeta(item, today, locale, t)} origin={{ from: 'progress' }} />)}</ul>
    {/* Вход во всю историю G7 — тихая ссылка под строками, как в макете стиля B (решение Даши 05.12.2026). */}
    <Link to="/progress/history" className={styles.progressAll}>{t.progress.allHistory}</Link>
  </section>;
}

/** Ответов ещё нет: заголовок и одна строка (G6) и путь в первую тренировку, если на главной есть что начать. */
// Пустая вкладка — заголовок и одна строка, без кнопок (решение Даши 12.10.2026, пояснение к G6; подтверждено
// 06.12.2026): путь в тренировку — соседняя вкладка «Тренировка».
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
