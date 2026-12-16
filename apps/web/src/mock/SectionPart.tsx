// X4 — вопрос секции и X5 — Review. На вопросе только секция, номер и время; Mark, Review, Calculator (Quant),
// Back и Next — как на экзамене. Рендереры заданий — общие с тренировкой, без ключа и разбора: проверяет сервер.
import type { MockGivenAnswer, MockPart } from '@greprep/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OfflineIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { Calculator } from '../training/calculator/Calculator';
import { clearSessionCalculator } from '../training/calculator/store';
import { FigureQuestion } from '../training/DataFigure';
import { PassageQuestion } from '../training/Passage';
import { answerFormat, Options, QuestionPrompt, SessionIcon } from '../training/QuestionContent';
import { SessionFooter } from '../training/SessionFooter';
import { TrainingSheet } from '../training/TrainingSheet';
import training from '../training/Training.module.css';
import { useOnline } from '../useOnline';
import { ExamBar, LeaveSheet } from './ExamBar';
import { EXAM_TEXT } from './examText';
import { answerKey, type StoredMock } from './model';
import { mockRepository } from './repository';
import { adoptAnswers, answered, examQuestion, givenAnswer, measureOf, PART_NAMES, remainingSeconds, serverTime } from './rules';
import styles from './Mock.module.css';

// Набор числа записывается после паузы, выбор варианта — сразу: WebView Telegram может закрыться без pagehide.
const DRAFT_DELAY_MS = 300;
const MAX_ELAPSED_MS = 86_400_000;

export function SectionPart({ stored, part, now }: { stored: StoredMock; part: MockPart; now: number }) {
  const navigate = useNavigate();
  const { shell } = useShell();
  const online = useOnline();
  const text = EXAM_TEXT;
  const id = stored.attempt.id;
  const items = part.items ?? [];
  const total = items.length;
  const remaining = remainingSeconds(part, stored.offsetMs, now);
  const expired = remaining === 0;
  const [position, setPosition] = useState(() => Math.min(stored.positions[part.part] ?? 0, total - 1));
  const ofPart = (all: StoredMock['answers']) => Object.fromEntries(items.flatMap((item) => {
    const answer = all[answerKey(part.part, item.position)];
    return answer ? [[item.position, answer]] : [];
  })) as Record<number, MockGivenAnswer>;
  const [answers, setAnswers] = useState(() => ofPart(stored.answers));
  const [drafts, setDrafts] = useState<Record<number, string[]>>({});
  // Время вопроса не меньше elapsedMs его ответа: копия с другого устройства приходит без своего elapsed, и отсчёт с
  // нуля перезаписал бы Mark-ом 60 с одной секундой — честная попытка вышла бы небрежной.
  const [floors, setFloors] = useState(() => { const given = ofPart(stored.answers); return floorsOf(given, Object.keys(given).map(Number)); });
  // Копия обновилась (сверка с сервером, другая вкладка): ответ другого устройства — сразу в выборе и в Review, иначе
  // следующее действие перезаписало бы его старым. Своя правка, которой в копии ещё нет, остаётся (adoptAnswers).
  // Подстройка во время отрисовки, а не в эффекте: экран ни разу не покажет старый ответ рядом с новой копией.
  const [seen, setSeen] = useState(stored.answers);
  if (seen !== stored.answers) {
    const adopted = adoptAnswers(answers, ofPart(seen), ofPart(stored.answers));
    setSeen(stored.answers); setAnswers(adopted.answers);
    if (adopted.replaced.length) {
      setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([at]) => !adopted.replaced.includes(Number(at)))));
      // Ответ другого устройства несёт его время на вопросе; свой, легший в копию, его не меняет — время уже здесь.
      setFloors((current) => ({ ...current, ...floorsOf(adopted.answers, adopted.replaced, current) }));
    }
  }
  const [review, setReview] = useState(false);
  const [sheet, setSheet] = useState<'leave' | 'end'>();
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [externalValue, setExternalValue] = useState<string>();
  const shownAt = useRef(Date.now());
  const elapsed = useRef(Object.fromEntries(items.map((item) => [item.position, stored.elapsed[answerKey(part.part, item.position)] ?? 0])));
  const draft = useRef<MockGivenAnswer | undefined>(undefined);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const finishing = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const item = items[position]!;
  const question = examQuestion(item);
  const format = answerFormat(question);
  const answer = answers[position];
  const selection = drafts[position] ?? (answer ? format?.decode(givenAnswer(answer)) ?? [] : []);
  const quant = measureOf(part.part) === 'quant';
  const calculatorId = `${id}/${part.part}`;

  const write = (next: MockGivenAnswer) => mockRepository.answer(id, part.part, next).then(() => setFailed(false), () => setFailed(true));
  const flushDraft = () => {
    clearTimeout(draftTimer.current);
    const pending = draft.current;
    draft.current = undefined;
    if (pending) void write(pending);
  };
  const spent = (at: number) => Math.min(MAX_ELAPSED_MS, Math.max(elapsed.current[at]!, floors[at] ?? 0) + (at === position ? Date.now() - shownAt.current : 0));
  const makeAnswer = (ids: string[], flagged: boolean): MockGivenAnswer => ({ position, ...(format?.encode(question, ids) ?? { optionIds: [] }), flagged,
    answeredAt: serverTime(Date.now(), stored.offsetMs), elapsedMs: spent(position) });
  const change = (ids: string[]) => {
    if (expired) return;
    const next = makeAnswer(ids, answer?.flagged ?? false);
    setAnswers((current) => ({ ...current, [position]: next }));
    if (format?.component === 'numeric') {
      setDrafts((current) => ({ ...current, [position]: ids }));
      draft.current = next;
      clearTimeout(draftTimer.current);
      draftTimer.current = setTimeout(flushDraft, DRAFT_DELAY_MS);
    } else { flushDraft(); void write(next); }
  };
  const select = (optionId: string) => {
    const next = format?.select(question, selection, optionId);
    if (next && !next.limit) change(next.value);
  };
  const mark = () => {
    flushDraft();
    const next = makeAnswer(selection, !answer?.flagged);
    setAnswers((current) => ({ ...current, [position]: next }));
    void write(next);
  };
  const go = (next: number) => {
    flushDraft();
    const time = spent(position);
    elapsed.current[position] = time;
    shownAt.current = Date.now();
    setPosition(next); setReview(false); setCalculatorOpen(false); setExternalValue(undefined);
    void mockRepository.move(id, part.part, next, { position, ms: time }).catch(() => setFailed(true));
  };
  const end = (timedOut: boolean) => {
    if (finishing.current) return;
    finishing.current = true;
    flushDraft();
    clearSessionCalculator(calculatorId);
    // Открытый вопрос тоже покинут: его время — в ответ, раньше конца части.
    void mockRepository.finish(id, part.part, timedOut, { position, ms: spent(position) }).catch(() => { finishing.current = false; setFailed(true); });
  };
  const leave = () => { flushDraft(); void navigate({ to: '/exam' }); };
  const latest = useRef({ flushDraft, end, position, spent });
  useLayoutEffect(() => { latest.current = { flushDraft, end, position, spent }; });
  // Ноль — часть закрывается сама; ответы после конца времени не принимаются.
  useEffect(() => { if (expired) latest.current.end(true); }, [expired]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') latest.current.flushDraft(); };
    const leaving = () => latest.current.flushDraft();
    document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', leaving);
    return () => {
      document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', leaving);
      const { flushDraft, position, spent } = latest.current;
      flushDraft();
      // Время на открытом вопросе сохраняется и при уходе: elapsedMs ответа — всё время на вопросе.
      void mockRepository.move(id, part.part, position, { position, ms: spent(position) }).catch(() => {});
    };
  }, [id, part.part]);
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [position, review]);
  useBackButton(shell === 'telegram' && !sheet ? calculatorOpen ? () => setCalculatorOpen(false) : review ? () => setReview(false) : () => setSheet('leave') : null);
  // Клавиши на сайте — как в тренировке (SessionScreen, решение Даши 09.10.2026: подсказок нет, клавиши работают): буква
  // выбирает вариант, Enter и стрелка вправо — Next, стрелка влево — Back. В Review, в шторке и после конца времени —
  // нет.
  const keys = useRef({ review, sheet, expired, next: () => {}, back: () => {}, selectKey: (_key: string) => {} });
  useLayoutEffect(() => {
    keys.current = { review, sheet, expired,
      next: () => position < total - 1 ? go(position + 1) : (flushDraft(), setReview(true)),
      back: () => { if (position > 0) go(position - 1); },
      selectKey: (key) => { const option = format?.selectKey?.(question, selection, key); if (option) select(option); } };
  });
  useEffect(() => {
    if (shell !== 'site') return;
    const key = (event: KeyboardEvent) => {
      const k = keys.current;
      // Модальные шторки забирают клавиши целиком; немодальный калькулятор — только свои (проверка цели ниже).
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey || k.review || k.sheet || k.expired || document.querySelector('dialog[open]:not([data-calculator])')) return;
      if (event.target instanceof Element) {
        if (event.target.closest('input, textarea, select, [contenteditable="true"], a, [data-calculator]') || event.target.matches('[role="tab"]')) return;
        if (event.target.matches('[role="tabpanel"]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        // Стрелки внутри рисунка принадлежат прокрутке данных, а не смене вопроса.
        if (event.target.closest('[data-figure-scroll][role="region"]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key)) return;
        // Кнопка в фокусе (кроме вариантов ответа) нажимается сама: Enter — её действие, буквы и стрелки на ней — не
        // команды вопроса (WCAG 2.1.1 и 3.2.2, как в тренировке).
        if (event.target.closest('button:not([data-answer-option]), [role="button"], summary')) return;
      }
      if (/^[a-f]$/i.test(event.key)) {
        // Буква — команда только из вопроса: без фокуса (голосовой ввод, диктовка) она ничего не выбирает (WCAG 2.1.4).
        if (!(event.target instanceof Element && event.target.closest('[data-question-keys]'))) return;
        event.preventDefault(); k.selectKey(event.key);
      } else if (event.key === 'Enter' || event.key === 'ArrowRight') { event.preventDefault(); k.next(); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); k.back(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shell]);

  const answeredCount = items.filter((row) => answered(row, answers[row.position])).length;
  const label = review ? <>{PART_NAMES[part.part]} · {text.reviewTitle}</> : <>{PART_NAMES[part.part]} · <span className={styles.num} aria-label={text.questionOf(position + 1, total)}>{text.position(position + 1, total)}</span></>;
  const footer = <SessionFooter><div lang="en" className={styles.en}>
    {failed && <p role="alert" className={styles.error}>{text.saveFailed}</p>}
    {review ? <TrainingActions secondary={{ text: text.endSection, disabled: expired, onClick: () => setSheet('end') }} primary={{ text: text.returnTo(position + 1), disabled: expired, onClick: () => setReview(false) }} />
      : <TrainingActions secondary={position > 0 ? { text: text.back, disabled: expired, onClick: () => go(position - 1) } : undefined}
        primary={{ text: text.next, disabled: expired, onClick: () => position < total - 1 ? go(position + 1) : (flushDraft(), setReview(true)) }} />}
  </div></SessionFooter>;
  const content = <div className={`${training.questionLayout} ${training.examLayout}`}>
    <section className={training.question} data-calculator-avoid>
      <p className={training.note}>{format?.instruction(question, dictionaries.en.training)}</p>
      <QuestionPrompt question={question} selection={selection} />
      <Options key={question.id} question={question} selection={selection} revealed={false} onSelect={select} onChange={(value) => { change(value); setExternalValue(undefined); }} externalValue={externalValue} />
    </section>
  </div>;
  return <FocusLayout training wide session footer={footer}>
    <div className={`${training.session} ${styles.screen} ${styles.part}`} data-section={measureOf(part.part)} lang="en" data-shell={shell} data-question-keys={review ? undefined : ''}>
      <ExamBar part={part.part} label={label} remaining={remaining} onClose={() => setSheet('leave')} />
      {review ? <section className={styles.review}>
        <div className={styles.screen}>
          <h1 ref={heading} tabIndex={-1} className={styles.reviewTitle}>{text.answeredOf(answeredCount, total)}</h1>
          <div className={styles.grid}>{items.map((row) => {
            const done = answered(row, answers[row.position]);
            const flagged = answers[row.position]?.flagged ?? false;
            return <button key={row.position} type="button" className={styles.cell} data-answered={done} aria-current={row.position === position ? 'step' : undefined}
              aria-label={text.cell(row.position + 1, done, flagged)} disabled={expired} onClick={() => go(row.position)}>{row.position + 1}{flagged && <Flag />}</button>;
          })}</div>
        </div>
        <div className={styles.legend} aria-label={text.legend} role="note">
          <span><i data-answered="true" />{text.answered}</span><span><i />{text.notAnswered}</span><span><Flag />{text.marked}</span>
          <p>{text.tapHint}</p>
        </div>
      </section> : <>
        <div className={styles.tools} role="toolbar" aria-label={text.tools}>
          <button type="button" className={styles.tool} aria-pressed={answer?.flagged ?? false} disabled={expired} onClick={mark}><Flag />{text.mark}</button>
          <button type="button" className={styles.tool} aria-haspopup="dialog" disabled={expired} onClick={() => { flushDraft(); setReview(true); }}><GridIcon />{text.review}</button>
          {quant && <button type="button" className={styles.tool} aria-expanded={calculatorOpen} aria-haspopup="dialog" disabled={expired} onClick={() => setCalculatorOpen(!calculatorOpen)}><CalculatorIcon />{text.calculator}</button>}
        </div>
        <h1 ref={heading} tabIndex={-1} className={training.questionType}>{text.questionOf(position + 1, total)}</h1>
        {!online && <p className={styles.notice} role="status"><OfflineIcon />{text.offline}</p>}
        {quant && !expired && <Calculator sessionId={calculatorId} questionId={question.id} open={calculatorOpen} onClose={() => setCalculatorOpen(false)}
          onTransfer={question.questionType === 'numeric_entry' && question.numericEntry?.format === 'number' ? (value) => {
            setExternalValue(value); setCalculatorOpen(false);
            document.querySelector<HTMLInputElement>('main input')?.focus();
          } : undefined} />}
        {question.figure ? <FigureQuestion key={question.figure.id} figure={question.figure}>{content}</FigureQuestion>
          : question.passage && question.questionType !== 'select_in_passage' ? <PassageQuestion key={question.passage.id} question={question}
            first={items.find((row) => row.question.passage?.id === question.passage?.id)?.position === position}>{content}</PassageQuestion> : content}
      </>}
      {sheet === 'leave' && <LeaveSheet onStay={() => setSheet(undefined)} onLeave={() => { setSheet(undefined); leave(); }} />}
      {sheet === 'end' && <TrainingSheet title={text.endSectionTitle} onClose={() => setSheet(undefined)}>
        <p lang="en">{text.endSectionText(total - answeredCount)}</p>
        <TrainingActions secondary={{ text: text.keepWorking, disabled: false, onClick: () => setSheet(undefined) }} primary={{ text: text.endSection, disabled: false, onClick: () => { setSheet(undefined); end(false); } }} />
      </TrainingSheet>}
    </div>
  </FocusLayout>;
}

/** Нижние границы времени вопросов из elapsedMs ответов на позициях at; прежняя граница не уменьшается. */
function floorsOf(answers: Record<number, MockGivenAnswer>, at: number[], current: Record<number, number> = {}): Record<number, number> {
  return Object.fromEntries(at.flatMap((position) => {
    const given = answers[position];
    return given ? [[position, Math.max(current[position] ?? 0, given.elapsedMs)]] : [];
  }));
}

function Flag() { return <SessionIcon><path d="M5 21V4h11l-2 4 2 4H5" /></SessionIcon>; }
function GridIcon() { return <SessionIcon>{[4, 14].flatMap((x) => [4, 14].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="6" height="6" rx="1.5" />))}</SessionIcon>; }
function CalculatorIcon() { return <SessionIcon><rect x="5" y="3" width="14" height="18" rx="2.5" /><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01" /></SessionIcon>; }
