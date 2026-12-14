// X7 — итог пробника на языке интерфейса (docs/SCORING.md, §8): по мере диапазон крупно, «скорее всего N» мелко,
// перцентили ETS для концов диапазона; без балла — честная причина. Эссе пробника оценивается по кнопке и идёт в лимит
// оценок (решение Даши 09.12.2026). И разбор ошибок на экранах разбора тренировки.
import { evaluateMockEssay, getMockResult, isApiError, listMocks, type EssayList, type MockEssayResult, type MockMeasureResult, type MockResult } from '@greprep/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { OfflineIcon } from '../components/icons';
import { StatusScreen } from '../components/StatusScreen';
import { useI18n } from '../i18n/i18n';
import { MOCK_DISCLAIMER, POWERPREP_URL } from '../i18n/mock';
import { day, ESSAYS_KEY, uncertainFailure, useEssayError, useEssays, WAIT_LIMIT_MS, WAIT_POLL_MS } from '../essay/hooks';
import { bandText, MIN_WORDS, SCORING_DEADLINE_MS } from '../essay/rules';
import { FocusFooter, FocusLayout } from '../layout/AppLayout';
import { useAccount } from '../session/session';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { useActiveExam } from '../training/exam';
import { FigureQuestion } from '../training/DataFigure';
import { PassageQuestion } from '../training/Passage';
import { answerFormat, Explanation, Options, QuestionPrompt, Verdict } from '../training/QuestionContent';
import { SessionFooter } from '../training/SessionFooter';
import { SessionHeader } from '../training/SessionHeader';
import training from '../training/Training.module.css';
import { useOnline } from '../useOnline';
import { MOCKS_KEY, useMockRefresh, useStoredMock } from './hooks';
import type { StoredMock } from './model';
import { ExamHead } from './parts';
import { examQuestion, givenAnswer, hasPending, measureOf, mistakes, PART_NAMES } from './rules';
import styles from './Mock.module.css';
import { isRetrying, useHeldError } from '../heldError';

const RESULT_KEY = 'mock-result';

/** Состояния экранов итога и разбора: копия попытки на устройстве или с сервера. */
function useAttemptState(attemptId: string, close: () => void) {
  const { t } = useI18n();
  const { shell } = useShell();
  const stored = useStoredMock(attemptId);
  // Попытку могли закончить на сервере (таймер) или на другом устройстве: без сверки у копии нет разбора ошибок.
  useMockRefresh(attemptId);
  useBackButton(shell === 'telegram' ? close : null);
  const state: ReactNode = stored.storage === 'unavailable' ? <StatusScreen title={t.mock.storageTitle} text={t.mock.storageText} />
    : stored.isPending ? <p role="status" className={styles.lead}>{t.mock.resultLoading}</p>
    : stored.offline || stored.failed ? <StatusScreen live title={stored.offline ? t.home.offlineTitle : t.mock.resultFailedTitle} text={stored.offline ? t.mock.resultOfflineText : t.home.failedText} retry={{ retrying: isRetrying(stored), onRetry: () => void stored.refetch() }} />
    : <StatusScreen title={t.mock.missingTitle} text={t.mock.missingText} />;
  return { stored: stored.data ?? undefined, state };
}

function Head({ title = '', close }: { title?: string; close: () => void }) {
  const { t } = useI18n();
  return <ExamHead title={title} closeLabel={t.mock.close} onClose={close} />;
}

export function ResultScreen() {
  const { attemptId } = useParams({ from: '/app/exam/mock/$attemptId/result' });
  const navigate = useNavigate();
  const close = () => void navigate({ to: '/exam' });
  const { stored, state } = useAttemptState(attemptId, close);
  return <FocusLayout training wide session>{stored ? <Result key={attemptId} stored={stored} close={close} />
    : <div className={styles.screen}><Head close={close} />{state}</div>}</FocusLayout>;
}

function Result({ stored, close }: { stored: StoredMock; close: () => void }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  const id = stored.attempt.id;
  const pending = hasPending(stored);
  // Отказ держится до ответа перезапроса (#110).
  const result = useHeldError(useQuery({ queryKey: [RESULT_KEY, owner, id], enabled: !pending, staleTime: Infinity, retry: (count, error) => isApiError(error) && error.kind === 'network' && count < 3,
    queryFn: ({ signal }) => getMockResult(id, { signal }) }));
  const catalog = useQuery({ queryKey: [MOCKS_KEY, owner, exam], queryFn: ({ signal }) => listMocks({ exam }, { signal }) });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [result.data]);
  // Попытка ещё идёт (открыли итог по ссылке) — к ней, а не к ошибке.
  if (isApiError(result.error) && result.error.code === 'mock_in_progress') return <Navigate to="/exam/mock/$attemptId" params={{ attemptId: id }} replace />;
  const data = result.data;
  const index = catalog.data?.forms.findIndex((form) => form.id === stored.attempt.formId) ?? -1;
  const title = index === -1 ? stored.attempt.title : t.mock.formTitle(index + 1, stored.attempt.title);
  const errors = mistakes(stored.attempt);
  const first = errors[0];
  const offline = !online || isApiError(result.error) && result.error.kind === 'network';
  const when = data && `${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(data.startedAt))} · ${t.mock.duration(data.durationSeconds)}`;
  return <>
    <div className={styles.screen}>
      <Head title={when} close={close} />
      {data ? <div className={styles.results}>
        <section className={styles.resultsScore}>
          <h1 ref={heading} tabIndex={-1} className={styles.title}>{title}</h1>
          {data.measures.length > 0 && <div className={styles.scores}>{data.measures.map((measure) => <Score key={measure.measure} measure={measure} result={data} />)}</div>}
          <p className={styles.note}>{t.mock.note}</p>
          <p className={styles.disclaimer} lang="en">{MOCK_DISCLAIMER}</p>
        </section>
        <section className={styles.resultsParts}>
          <ul className={styles.tally}>
            {data.measures.map((measure) => <li key={measure.measure} data-section={measure.measure}><span className={styles.tallyName} lang="en">{t.sections[measure.measure]}</span><span className={styles.tallyValue}>{t.mock.correctOf(measure.correct, measure.total)}</span></li>)}
            {data.essay && <li data-section="essay"><span className={styles.tallyName}>{t.sections.essay}</span><span className={styles.tallyValue}>{t.mock.essay(data.essay.words)}</span></li>}
          </ul>
          {data.essay && <MockEssay attemptId={id} essay={data.essay} />}
          <a className={styles.quietLink} href={POWERPREP_URL} target="_blank" rel="noreferrer">{t.mock.powerprep}</a>
        </section>
      </div> : pending ? <p role="status" className={styles.notice}>{!online && <OfflineIcon />}{online ? t.mock.sending : t.mock.resultOfflineText}</p>
        : result.isError || offline ? <StatusScreen live heading="h2" title={offline ? t.home.offlineTitle : t.mock.resultFailedTitle} text={offline ? t.mock.resultOfflineText : t.home.failedText}
          retry={{ retrying: isRetrying(result), onRetry: () => void result.refetch() }} />
        : <p role="status" className={styles.lead}>{t.mock.resultLoading}</p>}
    </div>
    {data && <FooterActions primary={first ? { text: t.mock.reviewMistakes(errors.length), onClick: () => void navigate({ to: '/exam/mock/$attemptId/review/$part/$position', params: { attemptId: id, part: first.part, position: first.position } }) }
      : { text: t.mock.done, onClick: close }} />}
  </>;
}

/**
 * Оценка эссе пробника: кнопка с остатком лимита, ожидание «Читаем эссе…», потом полоса и ссылка на советы (X10). Уже
 * оценённое (MockEssayResult.band и essayId) — сразу полоса. Меньше 50 слов — причина вместо кнопки: сервер такое не
 * оценивает, а нажатие ничего бы не дало.
 */
function MockEssay({ attemptId, essay }: { attemptId: string; essay: MockEssayResult }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const owner = useAccount().id;
  const quota = useEssays().data?.quota;
  const describe = useEssayError();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Ушли с итога — ответ, пришедший позже, не заводит новый повтор и не трогает экран.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(retry.current); }; }, []);
  if (essay.band && essay.essayId) {
    const band = bandText(essay.band, locale);
    return <div className={styles.essayScore}>
      <p className={styles.essayBand}>{t.essay.bandLine(band.range, band.nearest)}</p>
      <p className={styles.note}>{t.essay.practice}</p>
      <Link to="/exam/essay/$essayId" params={{ essayId: essay.essayId }} className={styles.quietLink}>{t.essay.openScore}</Link>
    </div>;
  }
  if (essay.words < MIN_WORDS) return <p className={styles.note}>{t.essay.errors.tooShort}</p>;
  const evaluate = (started: number) => {
    setBusy(true);
    setError(undefined);
    // Оценка пришла и после ухода с итога — в кэш: вернувшись, человек увидит полосу.
    evaluateMockEssay(attemptId, { deadlineMs: SCORING_DEADLINE_MS }).then((result) => {
      client.setQueryData<MockResult>([RESULT_KEY, owner, attemptId], (data) => data && { ...data, essay: { ...essay, essayId: result.evaluation.essayId, band: result.evaluation.band } });
      client.setQueryData<EssayList>([ESSAYS_KEY, owner], (list) => list && { ...list, quota: result.quota });
      void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
    }, (failure: unknown) => {
      if (!mounted.current) return;
      // Ответ потерялся или оценка уже идёт. Повтор у эссе пробника не тратит оценку и не начинает вторую (договор
      // evaluateMockEssay: «уже идёт» — 409, готовая — та же), поэтому спрашиваем снова раз в 3 с, до 3 минут.
      const waiting = uncertainFailure(failure);
      if (waiting && Date.now() - started < WAIT_LIMIT_MS) { retry.current = setTimeout(() => evaluate(started), WAIT_POLL_MS); return; }
      setBusy(false);
      setError(waiting ? t.essay.waitLong : describe(failure));
    });
  };
  return <div className={styles.essayScore}>
    <button type="button" className={styles.evaluate} disabled={busy || quota?.remaining === 0} aria-busy={busy} onClick={() => evaluate(Date.now())}>
      {busy ? t.essay.scoring : t.essay.evaluate(quota?.remaining, quota?.limit ?? 0)}
    </button>
    {busy && <p role="status" className={styles.note}>{t.essay.scoringText}</p>}
    {quota?.remaining === 0 && <p className={styles.note}>{t.essay.errors.limit(day(quota.resetsAt, locale))}</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </div>;
}

function FooterActions({ primary, secondary }: { primary: { text: string; onClick: () => void }; secondary?: { text: string; onClick: () => void } }) {
  // Подвал — в слоте FocusLayout: экран итога сам решает, когда кнопка появляется.
  return <FocusFooter><SessionFooter><TrainingActions primary={{ ...primary, disabled: false }} secondary={secondary && { ...secondary, disabled: false }} /></SessionFooter></FocusFooter>;
}

function Score({ measure, result }: { measure: MockMeasureResult; result: MockResult }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const score = measure.score;
  const hidden = measure.careless && !shown;
  return <div className={styles.scoreCard} data-section={measure.measure}>
    <span className={styles.scoreLabel} lang="en">{t.sections[measure.measure]}</span>
    {!score ? <p className={styles.withheld}>{t.mock.withheld[measure.withheld!]}</p>
      : hidden ? <>
        <p className={styles.warning}>{t.mock.careless}</p>
        <button type="button" className={styles.textButton} onClick={() => setShown(true)}>{t.mock.showAnyway}</button>
      </> : <>
        <span className={styles.range}>{score.low}–{score.high}</span>
        <span className={styles.likely}>{t.mock.likely(score.point)}</span>
        {score.percentileLow !== undefined && score.percentileHigh !== undefined && <span className={styles.percentile}>{t.mock.percentile(score.percentileLow, score.percentileHigh, result.percentiles.windowStart, result.percentiles.windowEnd)}</span>}
        {measure.repeat && <p className={styles.warning}>{t.mock.repeat}</p>}
      </>}
  </div>;
}

/** Разбор ошибки пробника — вопрос из ExamQuestion и MockReview на тех же компонентах, что разбор тренировки. */
export function ReviewScreen() {
  const { attemptId, part, position } = useParams({ from: '/app/exam/mock/$attemptId/review/$part/$position' });
  const navigate = useNavigate();
  const toResult = () => void navigate({ to: '/exam/mock/$attemptId/result', params: { attemptId } });
  const { stored, state } = useAttemptState(attemptId, toResult);
  return <FocusLayout training wide session>{stored ? <ReviewItem key={`${part}/${position}`} stored={stored} part={part} position={position} toResult={toResult} />
    : <div className={styles.screen}><Head close={toResult} />{state}</div>}</FocusLayout>;
}

function ReviewItem({ stored, part, position, toResult }: { stored: StoredMock; part: string | null; position: number | null; toResult: () => void }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { language: chosen } = useSearch({ from: '/app/exam/mock/$attemptId/review/$part/$position' });
  const [language, setLanguage] = useState(chosen ?? locale);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = stored.attempt.id;
  const list = mistakes(stored.attempt);
  const index = list.findIndex((row) => row.part === part && row.position === position);
  const mistake = list[index];
  const item = mistake && stored.attempt.parts.find((p) => p.part === mistake.part)?.items?.find((row) => row.position === mistake.position);
  useEffect(() => { document.querySelector('main')?.scrollTo({ top: 0 }); heading.current?.focus({ preventScroll: true }); }, []);
  if (!mistake || !item) return <div className={styles.screen}><Head close={toResult} /><StatusScreen title={t.mock.missingTitle} text={t.mock.missingText} /></div>;
  const question = examQuestion(item);
  const answer = item.answer && givenAnswer(item.answer);
  const chosenIds = answer ? answerFormat(question)?.decode(answer) ?? [] : [];
  const go = (target: typeof mistake) => void navigate({ to: '/exam/mock/$attemptId/review/$part/$position', params: { attemptId: id, part: target.part, position: target.position }, search: { language } });
  const previous = list[index - 1];
  const next = list[index + 1];
  const content = <div className={`${training.questionLayout} ${training.reviewQuestionLayout}`}>
    <section className={training.question} data-revealed="true">
      <Verdict question={question} answer={answer} language={language} />
      <QuestionPrompt question={question} selection={question.answer} revealed />
      <Options question={question} selection={chosenIds} revealed compact onSelect={() => {}} />
    </section>
    <Explanation question={question} chosen={chosenIds} language={language} onLanguage={(value) => {
      setLanguage(value); void navigate({ to: '/exam/mock/$attemptId/review/$part/$position', params: { attemptId: id, part: mistake.part, position: mistake.position }, search: { language: value }, replace: true });
    }} />
  </div>;
  const section = measureOf(mistake.part) === 'quant' ? 'quant' : 'verbal';
  return <>
    <div className={`${training.screen} ${training.readTraining}`} data-section={section} data-wide>
      <SessionHeader section={section} label={t.training.explanation_title} position={index} total={list.length} onClose={toResult}
        onPrevious={previous && (() => go(previous))} onNext={next && (() => go(next))} />
      <h1 ref={heading} tabIndex={-1} className={training.questionType}>{t.mock.reviewLabel(PART_NAMES[mistake.part], mistake.position + 1)}</h1>
      <p className={training.note}><span lang="en">{PART_NAMES[mistake.part]}</span> · {t.training.review_question(mistake.position + 1)}</p>
      {question.figure ? <FigureQuestion key={question.figure.id} figure={question.figure}>{content}</FigureQuestion>
        : question.passage && question.questionType !== 'select_in_passage' ? <PassageQuestion question={question} first={false}>{content}</PassageQuestion> : content}
    </div>
    <FooterActions secondary={next ? { text: t.mock.toResult, onClick: toResult } : undefined}
      primary={next ? { text: t.mock.nextMistake, onClick: () => go(next) } : { text: t.mock.toResult, onClick: toResult }} />
  </>;
}

