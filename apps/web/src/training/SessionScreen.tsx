import { sectionLang } from './sectionLang';
import { onlineManager } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { BackIcon, OfflineIcon, ChevronRightIcon } from '../components/icons';
import { StatusScreen } from '../components/StatusScreen';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { HOME_PATH } from '../homePath';
import { useShell } from '../shellContext';
import { TrainingStorageBlocked } from './ReadTraining';
import { useBackButton } from '../telegram/hooks';
import { useOnline } from '../useOnline';
import { TrainingActions } from './Action';
import { TYPE_LABELS } from './builder';
import { useRepeatMistakes, useStoredTraining, useTrainingStorage } from './hooks';
import type { StoredTraining } from './model';
import { trainingRepository } from './repository';
import { TrainingRules } from './rules';
import styles from './Training.module.css';
import { useTrainingSession } from './useTrainingSession';
import { BLANKS, QuestionPrompt, Options, Explanation, SessionIcon, Cross, Verdict, answerFormat } from './QuestionContent';
import { SessionFooter } from './SessionFooter';
import { TrainingSheet } from './TrainingSheet';
import { TrainingFeedback } from './TrainingFeedback';
import { SessionHeader } from './SessionHeader';
import { questionTitle } from './answerFormats';
import { PassageQuestion } from './Passage';
import { FigureQuestion } from './DataFigure';
import { Calculator, CalculatorButton } from './calculator/Calculator';
import { clearSessionCalculator } from './calculator/store';
import { ReviewTopic } from '../theory/TheoryLink';
import { restoreTheoryReturn, useTheoryReturn } from '../theory/returnPoint';
import { isRetrying } from '../heldError';

const EXIT_WAIT_MS = 1500;

export function SessionScreen() {
  const { trainingId } = useParams({ from: '/app/training/$trainingId' });
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const training = useStoredTraining(trainingId);
  const storage = useTrainingStorage();
  const ready = storage !== 'blocked' && storage !== 'unavailable' && !training.isPending && Boolean(training.data);
  useBackButton(shell === 'telegram' && !ready ? () => void navigate({ to: HOME_PATH }) : null);
  // #50: копию на устройстве могли продолжить на другом — один раз при открытии с сетью ответы сервера сливаются с
  // ней. Не в queryFn useStoredTraining: её перезапускает каждое изменение хранилища, и каждый ответ тянул бы всю
  // сессию заново. Ждём готового хранилища: при холодном старте (перезагрузка, прямая ссылка, повторный запуск мини-аппа)
  // экран открывается раньше, и сверка тогда ничего бы не нашла. Ref — один раз на тренировку, и в StrictMode тоже.
  // Тренировки нет на устройстве или она закончена — сверка ничего не делает (load уже взял её с сервера).
  const reconciled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (storage !== 'ready' || reconciled.current === trainingId || !onlineManager.isOnline()) return;
    reconciled.current = trainingId;
    void trainingRepository.reconcile(trainingId);
  }, [storage, trainingId]);
  if (storage !== 'blocked' && storage !== 'unavailable' && !training.isPending && training.data) {
    return <ActiveSession key={trainingId} incoming={training.data} />;
  }
  return <FocusLayout training wide session>
    <div className={styles.screen}>
      {shell === 'site' && <Link to={HOME_PATH} className={styles.back}>{t.training.question_close}</Link>}
      {storage === 'blocked' ? <TrainingStorageBlocked /> : storage === 'unavailable' ? <StatusScreen title={t.training.training_storage_title} text={t.training.training_storage_message} /> : training.isPending ? <p role="status">{t.home.loading}</p> :
        training.offline || training.failed ? <StatusScreen live title={training.offline ? t.home.offlineTitle : t.home.failedTitle}
          text={training.offline ? t.home.offlineText : t.home.failedText} retry={{ retrying: isRetrying(training), onRetry: () => void training.refetch() }} /> :
        <StatusScreen title={t.training.training_missing_title} text={t.training.training_missing_message} />}
    </div>
  </FocusLayout>;
}

function ActiveSession({ incoming }: { incoming: StoredTraining }) {
  const s = useTrainingSession(incoming);
  // Пока экран открыт, уборка в соседней вкладке не стирает эту тренировку (обзор 10.12.2026, trainingRepository.hold).
  useEffect(() => trainingRepository.hold(s.training.session.id), [s.training.session.id]);
  const online = useOnline();
  const { t, locale } = useI18n();
  const { language: chosenLanguage } = useSearch({ from: '/app/training/$trainingId' });
  const [language, setLanguage] = useState(chosenLanguage ?? locale);
  const { shell } = useShell();
  const text = t.training;
  const navigate = useNavigate();
  const [confirmation, setConfirmation] = useState<'exit' | 'finish'>();
  // Вернулись из теории: тот же вопрос или итог, разбор (и раскрытый разбор прошлого вопроса) и прокрутка — как были.
  const returned = useTheoryReturn();
  const theoryReturn = useRef(returned);
  const [pastExplanation, setPastExplanation] = useState(() => Boolean(returned?.explanation && returned.position === incoming.position));
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [externalValue, setExternalValue] = useState<string>();
  const calculatorButton = useRef<HTMLButtonElement>(null);
  const calculatorAvailable = s.training.session.section === 'quant' && !s.revealed && !s.overview && !confirmation && !s.training.finish;
  const closeCalculator = () => { setCalculatorOpen(false); calculatorButton.current?.focus({ preventScroll: true }); };
  useEffect(() => { if (!calculatorAvailable) setCalculatorOpen(false); }, [calculatorAvailable]);
  useEffect(() => { setExternalValue(undefined); }, [s.position]);
  useEffect(() => { if (s.training.finish) clearSessionCalculator(s.training.session.id); }, [s.training.finish, s.training.session.id]);
  const shownPosition = useRef(s.position);
  useEffect(() => {
    if (shownPosition.current === s.position) return;
    shownPosition.current = s.position;
    setPastExplanation(false);
  }, [s.position]);
  const exiting = useRef(false);
  const exit = () => {
    if (exiting.current) return;
    exiting.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, EXIT_WAIT_MS); });
    // Черновик страхует журнал ухода; отказ или зависание записи не удерживают человека на экране.
    void Promise.race([s.flush(), deadline]).then(() => { clearTimeout(timer); void navigate({ to: HOME_PATH }); });
  };
  const close = () => { if (s.checkMode && !s.training.finish) setConfirmation('exit'); else exit(); };
  useBackButton(shell === 'telegram' && (s.training.finish || !s.overview && !confirmation) ? calculatorOpen && calculatorAvailable ? closeCalculator : close : null);
  const total = s.training.session.items.length;
  const last = s.position === total - 1;
  const primary = s.browsingPast ? text.overview_back(s.returnPosition + 1) : s.overview ? text.overview_finish : s.checkMode ? last ? text.question_to_list : answerFormat(s.question)?.canAdvance(s.question, s.answer, s.complete) ? text.question_next(s.position + 2, total) : text.question_skip : s.revealed ? last ? text.question_result : text.question_next(s.position + 2, total) : text.question_check;
  const unanswered = s.training.session.items.filter((item) => !answerFormat(item.question)?.isComplete(item.question, s.training.answers[String(item.position)])).length;
  const act = () => { if (s.overview && unanswered) setConfirmation('finish'); else s.primary(); };
  const secondary = s.overview ? { text: text.overview_back(s.position + 1), onClick: () => s.setOverview(false) } : s.checkMode && s.position > 0 ? { text: text.previous_question, icon: <BackIcon />, onClick: s.previous } : s.checkMode ? undefined : !s.revealed ? { text: text.question_dont_know, onClick: s.dontKnow } : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  // «Показать разбор» у прошлого вопроса исчезает, когда разбор открыт: фокус переходит к заголовку разбора, а не
  // теряется на body (обзор интерфейса #114, WCAG 2.4.3). Только по нажатию — возврат из теории фокус не трогает.
  const explanationHeading = useRef<HTMLHeadingElement>(null);
  const focusExplanation = useRef(false);
  useEffect(() => {
    if (!pastExplanation || !focusExplanation.current) return;
    focusExplanation.current = false;
    explanationHeading.current?.focus();
  }, [pastExplanation]);
  const progressId = useId();
  // Обзор закрыли, оставшись на том же вопросе, — фокус возвращается на «Вопросы» (WCAG 2.4.3), а не в начало экрана.
  const overviewButton = useRef<HTMLButtonElement>(null);
  const overviewFrom = useRef<number | undefined>(undefined);
  useEffect(() => {
    const back = theoryReturn.current;
    if (back && !s.overview && (back.summary ? Boolean(s.training.finish) : !s.training.finish && back.position === s.position)) return restoreTheoryReturn(back);
    const returning = !s.overview && !s.training.finish && overviewFrom.current === s.position;
    if (!s.overview) overviewFrom.current = undefined;
    if (returning && overviewButton.current) {
      overviewButton.current.focus({ preventScroll: true });
      // У задания с рисунком на узком экране кнопка могла уйти за край — показываем её, не прыгая наверх.
      overviewButton.current.scrollIntoView({ block: 'nearest' });
      return;
    }
    // Точка возврата — только для первого показа: следующий вопрос, обзор или итог открываются сверху.
    theoryReturn.current = undefined;
    document.querySelector('main')?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [s.position, s.overview, s.training.finish]);
  const keyboard = useRef(s);
  useLayoutEffect(() => { keyboard.current = s; });
  useEffect(() => {
    if (shell !== 'site') return;
    const key = (event: KeyboardEvent) => {
      const s = keyboard.current;
      // Модальные шторки забирают клавиши целиком; немодальный калькулятор — только свои (проверка цели ниже).
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey || s.training.finish || s.overview || document.querySelector('dialog[open]:not([data-calculator])')) return;
      if (event.target instanceof Element) {
        if (event.target.closest('input, textarea, select, [contenteditable="true"], a, [data-calculator]') || event.target.matches('[role="tab"]')) return;
        if (event.target.matches('[role="tabpanel"]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        // Стрелки внутри рисунка принадлежат прокрутке данных, а не смене вопроса.
        if (event.target.closest('[data-figure-scroll][role="region"]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key)) return;
      }
      // Кнопка в фокусе (кроме вариантов ответа и предложений отрывка) нажимается сама: Enter — её действие, а буквы и
      // стрелки на ней — не команды вопроса (обзор 10.12.2026, WCAG 2.1.1 и 3.2.2; так же в learn/steps.tsx).
      if (event.target instanceof Element && event.target.closest('button:not([data-answer-option]), [role="button"], summary')) return;
      // Enter с варианта или с фона — главное действие; пробел сохраняет нативный выбор сфокусированного варианта.
      if (/^[a-f]$/i.test(event.key) && !s.revealed) {
        // Буква — команда только из вопроса: без фокуса (голосовой ввод, диктовка) она ничего не выбирает (WCAG 2.1.4).
        if (!(event.target instanceof Element && event.target.closest('[data-question-keys]'))) return;
        event.preventDefault(); s.selectKey(event.key);
      } else if (event.key === 'Enter') { event.preventDefault(); s.primary(); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); s.next(); }
      else if (event.key === 'ArrowLeft' && (s.checkMode || s.position > 0)) { event.preventDefault(); s.previous(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shell]);
  if (s.training.finish) {
    if (s.training.finish.timedOut && !s.training.timeoutSeen) return <FocusLayout training session footer={<SessionFooter><TrainingActions primary={{ text: text.to_summary, disabled: s.busy, onClick: s.acknowledgeTimeout }} /></SessionFooter>}>
      <div className={styles.timeout}><SessionIcon><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></SessionIcon><h1 ref={heading} tabIndex={-1} className={styles.title}>{text.timeout_title}</h1><p>{text.timeout_text(total - unanswered, total)}</p>{s.failed && <p role="alert">{text.training_storage_message}</p>}</div>
    </FocusLayout>;
    return <Summary training={s.training} />;
  }
  const missing = TrainingRules.missingGroups(s.question, s.selection);
  const note = s.overview ? undefined : s.checkMode ? text.question_check_note : s.selection.length && missing.length ? s.question.groups.length > 1 ? (missing.length === 1 ? text.question_missing_blank : text.question_missing_blanks)(missing.map((i) => BLANKS[i]).join(', ')) : s.question.questionType === 'multiple_choice_multi' ? text.question_pick_more(s.question.selectCount - s.selection.length) : s.question.selectCount > 1 ? text.question_pick_one_more : undefined : undefined;
  const typeNote = s.question.groups.length === 3 ? text.type_three_blanks : s.question.groups.length === 2 ? text.type_two_blanks : s.question.selectCount === 2 ? text.type_two_answers : undefined;
  // Неполный ответ ещё требует возврата к вопросу: отметка «отвечен» — только когда заполнены все пропуски, итог считает частичный ответ неверным.
  const overviewItems = s.training.session.items.map(({ position, question }) => ({ position,
    answered: answerFormat(question)?.isComplete(question, s.training.answers[String(position)]) ?? false,
  }));
  const answered = overviewItems.filter((item) => item.answered).length;
  const flags = Object.values(s.training.answers).filter((answer) => answer.flagged).length;
  const questionContent = <div className={styles.questionLayout}>
        <section className={styles.question} data-revealed={s.revealed} data-calculator-avoid>
          {s.browsingPast && <p className={styles.pastNotice}>{text.previous_notice(s.position + 1, s.returnPosition + 1)}</p>}
          {s.checkMode && <div className={styles.questionTools}><button ref={overviewButton} className={styles.secondaryAction} aria-haspopup="dialog" onClick={() => { overviewFrom.current = s.position; s.setOverview(true); }}><Grid />{text.question_overview}</button><button className={styles.secondaryAction} disabled={s.busy} aria-label={s.flagged ? text.question_unflag : text.question_flag} aria-pressed={s.flagged} onClick={s.flag}><Flag filled={s.flagged} />{text.question_return}</button></div>}
          {s.revealed && <Verdict question={s.question} answer={s.answer} language={language} />}
          {!s.revealed && <p className={styles.note} role={s.selectionLimit ? 'status' : undefined}>{answerFormat(s.question)?.instruction(s.question, text)}</p>}
          <QuestionPrompt question={s.question} selection={s.revealed ? s.question.answer : s.selection} revealed={s.revealed} />
          <Options key={s.question.id} question={s.question} selection={s.selection} revealed={s.revealed} compact={s.browsingPast} onSelect={s.select} onChange={(values) => { s.change(values); setExternalValue(undefined); }} onSubmit={s.primary} externalValue={externalValue} />
        </section>
        {s.browsingPast && !pastExplanation && <button className={`${styles.textButton} ${styles.showExplanation}`} onClick={() => { focusExplanation.current = true; setPastExplanation(true); }}>{text.show_explanation}</button>}
        {s.revealed && (!s.browsingPast || pastExplanation) && <Explanation question={s.question} chosen={s.answer ? answerFormat(s.question)?.decode(s.answer) ?? [] : []} language={language} theory={{ training: s.training.session.id }} theoryReturn={{ position: s.position, explanation: s.browsingPast }} headingRef={explanationHeading} onLanguage={(language) => { setLanguage(language); void navigate({ to: '/training/$trainingId', params: { trainingId: s.training.session.id }, search: { language }, replace: true }); }} />}
      </div>;
  return <FocusLayout training wide session footer={
    <SessionFooter>
      {s.failed && <p role="alert" className={styles.note}>{text.training_storage_message}</p>}
      {note && <p role="status" className={styles.note}>{note}</p>}

      {!s.overview && <TrainingActions secondary={secondary && { ...secondary, disabled: s.busy }} primary={{ text: primary, disabled: s.busy || (!s.checkMode && !s.revealed && !s.complete), busy: s.busy, onClick: act }} />}

    </SessionFooter>
  }>
    <div className={`${styles.session} ${styles.screen}`} data-shell={shell} data-section={s.training.session.section} data-question-keys
      // Фокусируемый без Tab: щелчок по тексту задания оставляет фокус в вопросе, и буквы A–F работают (ревью интерфейса).
      tabIndex={-1}>
      <SessionHeader progressId={progressId} section={s.training.session.section} label={s.checkMode ? text.mode_check : questionTitle(s.question, text)} position={s.position} total={total} remaining={s.remaining} busy={s.busy} onClose={close} onPrevious={!s.checkMode && s.position > 0 ? s.previous : undefined}
        calculator={calculatorAvailable && <CalculatorButton buttonRef={calculatorButton} open={calculatorOpen} onClick={() => calculatorOpen ? closeCalculator() : setCalculatorOpen(true)} />} />
      {calculatorAvailable && <Calculator sessionId={s.training.session.id} questionId={s.question.id} open={calculatorOpen} onClose={closeCalculator}
        onTransfer={s.question.questionType === 'numeric_entry' && s.question.numericEntry?.format === 'number' ? (value) => {
          setExternalValue(value); setCalculatorOpen(false);
          document.querySelector<HTMLInputElement>('main input')?.focus();
        } : undefined} />}
      <h1 ref={heading} tabIndex={-1} aria-describedby={progressId} className={styles.questionType} lang={s.question.passage || !answerFormat(s.question)?.title ? 'en' : locale}>{questionTitle(s.question, text)}{typeNote && <span lang={locale} className="visually-hidden"> · {typeNote}</span>}</h1>
      <TrainingFeedback />
      {!online && <p className={styles.offlineNotice} role="status"><OfflineIcon />{text.question_offline}</p>}
      {s.overview && !confirmation && <TrainingSheet title={text.question_overview} onClose={() => s.setOverview(false)}><section className={styles.overview}>
        {s.remaining !== undefined && <span role="timer" className={styles.timer} data-low={s.remaining <= 60} aria-label={text.timer_description(Math.floor(s.remaining / 60), s.remaining % 60, s.position + 1, total)}>{Math.floor(s.remaining / 60)}:{String(s.remaining % 60).padStart(2, '0')}</span>}
        <p className={styles.note}>{text.overview_summary(answered, total, flags)}</p>
        <div className={styles.questionGrid}>{overviewItems.map(({ position, answered }) => {
          const answer = s.training.answers[String(position)];
          const state = [answered ? text.overview_answered : text.overview_empty, answer?.flagged ? text.overview_flagged : undefined].filter(Boolean).join(', ');
          return <button key={position} className={styles.overviewCell} disabled={s.busy} data-answered={answered} aria-current={position === s.position ? 'step' : undefined} aria-label={text.overview_item(position + 1, state)} onClick={() => s.go(position)}>{position + 1}{answer?.flagged && <Flag filled />}</button>;
        })}</div>
        <TrainingActions primary={{ text: text.overview_finish, disabled: s.busy, onClick: act }} />
      </section></TrainingSheet>}
      {s.question.figure ? <FigureQuestion key={s.question.figure.id} figure={s.question.figure}>{questionContent}</FigureQuestion> : s.question.passage && s.question.questionType !== 'select_in_passage' ? <PassageQuestion key={s.question.passage.id} question={s.question} revealed={s.revealed} first={s.training.session.items.find((item) => item.question.passage?.id === s.question.passage?.id)?.position === s.position}>{questionContent}</PassageQuestion> : questionContent}
      <Link to="/training/$trainingId/report/$position" params={{ trainingId: s.training.session.id, position: s.position }} search={{ returnTo: 'session', language }} className={styles.reportLink}><Flag />{text.question_report}</Link>
      {confirmation && <TrainingSheet title={confirmation === 'finish' ? text.finish_confirm(unanswered) : s.checkMode ? text.exit_check : text.exit_practice} onClose={() => setConfirmation(undefined)}>
        {confirmation === 'exit' && <p>{text.exit_save}</p>}
        <TrainingActions secondary={{ text: text.continue_check, disabled: s.busy, onClick: () => setConfirmation(undefined) }} primary={{ text: confirmation === 'finish' ? text.overview_finish : text.exit_action, disabled: confirmation === 'finish' && s.busy, onClick: () => { if (confirmation === 'finish') s.primary(); else exit(); setConfirmation(undefined); } }} />
      </TrainingSheet>}
    </div>
  </FocusLayout>;
}

function Summary({ training }: { training: StoredTraining }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const repeat = useRepeatMistakes(training);
  const result = TrainingRules.result(training);
  const text = t.training;
  const time = TrainingRules.summaryMinutes(result.durationSeconds, training.session.mode === 'check' ? training.session.timeLimitSeconds : undefined);
  const duration = t.home.minutes(time.minutes).replaceAll(' ', '\u00a0');
  const section = <span lang={sectionLang(training.session.section)}>{t.sections[training.session.section]}</span>;
  const line = time.limitMinutes === undefined
    ? <>{section}{' · '}{[...training.session.questionTypes.map((type) => TYPE_LABELS[type]), duration].join(' · ')}</>
    : <>{text.mode_check}{' · '}{section}{' · '}{text.summary_of_limit(duration, time.limitMinutes)}</>;
  const close = () => void navigate({ to: HOME_PATH });
  return <FocusLayout training session footer={
    <SessionFooter>
      {repeat.note && <p role="status" className={styles.note}>{repeat.note}</p>}
      <div className={styles.summaryActions}><TrainingActions secondary={repeat.request ? { text: text.summary_done, disabled: repeat.busy, onClick: close } : undefined} primary={repeat.request
        ? { text: text.summary_repeat(text.questionsCount(repeat.request.count)), disabled: repeat.disabled, busy: repeat.busy, onClick: () => void repeat.start() }
        : { text: text.summary_done, disabled: false, onClick: close }} /></div>
    </SessionFooter>
  }>
    <div className={`${styles.screen} ${styles.session} ${styles.summary}`} data-shell={shell} data-section={training.session.section}>
      {shell === 'site' && <Link to={HOME_PATH} className={styles.close} aria-label={text.summary_done}><BackIcon /></Link>}
      <section className={styles.summaryCard}>
        <p className={styles.note}>{line}</p>
        <h1 className={styles.score} aria-label={text.summary_correct_of(result.correct, result.total)}><span>{result.correct}</span><small><span>{text.summary_of(result.total)}</span><span>{text.review_correct}</span></small></h1>
        <ol className={styles.marks} aria-label={text.summary_all_answers}>{training.session.items.map((item) => {
          const correct = answerFormat(item.question)?.isCorrect(item.question, training.answers[String(item.position)]) ?? false;
          return <li key={item.position} data-correct={correct}><span className="visually-hidden">{text.review_question(item.position + 1)}: {correct ? text.review_correct : text.review_wrong}</span>{correct ? <SessionIcon><path d="m5 12 4 4 10-10" /></SessionIcon> : <Cross />}</li>;
        })}</ol>
      </section>
      <Link to="/training/$trainingId/review" params={{ trainingId: training.session.id }} className={styles.allAnswers}><Grid /><span>{text.summary_all_answers}</span><ChevronRightIcon /></Link>
      {training.finish?.timedOut && <p className={styles.note}>{text.summary_timed_out}</p>}
      {training.finish?.timedOut && result.unanswered > 0 && <p>{text.summary_ran_out(text.questionsCount(result.unanswered))}</p>}
      {result.review.length ? <section className={styles.reviewTopics}>
        <h2>{text.summary_review}</h2>
        {result.review.map((topic) => {
          const numbers = topic.positions.map((position) => String(position + 1));
          const list = numbers.length === 1 ? numbers[0]! : `${numbers.slice(0, -1).join(', ')} ${text.summary_and} ${numbers.at(-1)}`;
          return <ReviewTopic key={topic.topicId} topicId={topic.topicId} title={topic.title} theory={topic.hasTheory === true} minutes={topic.theoryMinutes} training={training.session.id}
            note={`${text.summary_mistakes(topic.mistakes)} · ${(numbers.length === 1 ? text.summary_question : text.summary_questions)(list)}`} />;
        })}
      </section> : !result.unanswered && <p>{text.summary_perfect}</p>}
    </div>
  </FocusLayout>;
}

function Flag({ filled = false }: { filled?: boolean }) { return <SessionIcon><path d="M5 21V3m0 1c5-3 9 3 14 0v10c-5 3-9-3-14 0" fill={filled ? 'currentColor' : 'none'} /></SessionIcon>; }
function Grid() { return <SessionIcon>{[4, 14].flatMap((x) => [4, 14].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="6" height="6" rx="1" />))}</SessionIcon>; }
