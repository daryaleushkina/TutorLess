import type { GivenAnswer, Question } from '@greprep/api-client';
import { useEffect, useId, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref } from 'react';
import { CheckIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { answerFormat, answerKeyMissing, answerStateLabel } from './answerFormats';
import { answerList } from './answerLabel';
import { TextWithMath } from '../math/Formula';
import { plainText } from '../math/math';
import styles from './Training.module.css';
import { NumericAnswer } from './NumericAnswer';
import { Passage } from './Passage';
import { TheoryTopicRow, type TheoryOrigin, type TheoryReturnTo } from '../theory/TheoryLink';

export const BLANKS = ['(i)', '(ii)', '(iii)'];

export function QuestionPrompt({ question: q, selection, revealed = false }: { question: Question; selection: string[]; revealed?: boolean }) {
  const { t } = useI18n();
  if (q.questionType === 'quantitative_comparison') return <div className={styles.quantities}>
    {q.condition && <p lang="en" className={styles.prompt}><TextWithMath text={q.condition} lang="en" /></p>}
    <div className={styles.quantityRow}>{[['Quantity A', q.quantityA], ['Quantity B', q.quantityB]].map(([label, value]) => <div key={label} className={styles.quantity}><span lang="en" className={styles.note}>{label}</span><strong lang="en"><TextWithMath text={value ?? ''} lang="en" /></strong></div>)}</div>
  </div>;
  return <p lang="en" className={styles.prompt}>{q.prompt.split('___').map((part, index) => {
    if (index === 0) return <span key={index}><TextWithMath text={part} lang="en" /></span>;
    const chosen = q.groups[index - 1]?.options.filter((option) => selection.includes(option.id)) ?? [];
    const punctuation = part.match(/^[,.;:!?…%)\]}»”’]+/)?.[0] ?? '';
    // WebKit иначе ставит запятую в начале новой строки. Длинный ответ переносится внутри blank.
    return <span key={index}><span className={styles.blankWithPunctuation}>
      <span className={styles.blank} data-result={revealed ? chosen.every((option) => q.answer.includes(option.id)) ? 'correct' : 'wrong' : undefined} role="img" aria-label={`${t.training.question_blank} ${BLANKS[index - 1] ?? ''}${chosen.length ? ': ' + chosen.map((option) => plainText(option.text)).join(', ') : ''}`}>
        {chosen.map((option) => plainText(option.text)).join(' / ') || '　　'}{q.groups.length > 1 && <small>{BLANKS[index - 1]}</small>}
      </span>{punctuation}
    </span><TextWithMath text={part.slice(punctuation.length)} lang="en" /></span>;
  })}</p>;
}

export interface AnswerProps { question: Question; selection: string[]; revealed: boolean; onSelect: (id: string) => void; onChange?: (value: string[]) => void; onSubmit?: () => void; compact?: boolean; externalValue?: string }

export { answerFormat, draftAnswer } from './answerFormats';
const ANSWER_COMPONENTS = { choice: ChoiceAnswer, numeric: NumericAnswer, passage: Passage };

export function Options(props: AnswerProps) {
  const component = answerFormat(props.question)?.component;
  const Answer = component && ANSWER_COMPONENTS[component];
  return Answer ? <Answer {...props} /> : null;
}

function ChoiceAnswer({ question: q, selection, revealed, onSelect, compact = false }: AnswerProps) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const many = q.groups.length > 1;
  const multiple = q.questionType === 'multiple_choice_multi' || q.selectCount > 1;
  if (revealed && q.questionType === 'text_completion' && !all) return <div className={styles.answerTable}>
    {q.groups.map((group, index) => {
      const yours = group.options.filter((o) => selection.includes(o.id));
      const correct = group.options.filter((o) => q.answer.includes(o.id));
      const right = yours.length > 0 && yours.every((o) => q.answer.includes(o.id));
      return <div key={index} className={styles.answerRow}>
        {many && <p className={styles.note}>{t.training.question_blank} {BLANKS[index]}</p>}
        {yours.length > 0 && <div><span>{t.training.answer_yours}</span><span className={styles.answerPill} data-result={right ? 'correct' : 'wrong'}>{right ? <CheckIcon /> : <Cross />}<span lang="en">{yours.map((o) => plainText(o.text)).join(' / ')}</span></span></div>}
        {!right && <div><span>{t.training.answer_correct}</span><span className={styles.answerPill} data-result="correct"><CheckIcon /><span lang="en">{correct.map((o) => plainText(o.text)).join(' / ')}</span></span></div>}
      </div>;
    })}
    {compact && <button className={styles.textButton} onClick={() => setAll(true)}>{t.training.all_options}</button>}
  </div>;
  const single = q.selectCount === 1;
  // ↑ ↓ Home End внутри группы — как у переключателей (WAI-ARIA APG, Radio Group): фокус переходит к соседнему варианту,
  // у единственного выбора вместе с выбором. ← и → по-прежнему листают вопросы (решение Даши 10.12.2026): иначе в
  // «Проверке» стрелка после щелчка по варианту молча меняла бы записанный ответ. Обработчик сессии видит preventDefault.
  const arrows = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };
    if (revealed || !(event.key in keys || event.key === 'Home' || event.key === 'End')) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-answer-option]')];
    const from = buttons.indexOf(event.target as HTMLButtonElement);
    if (from < 0) return;
    event.preventDefault();
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (from + keys[event.key]! + buttons.length) % buttons.length;
    const target = buttons[to]!;
    target.focus();
    const id = target.dataset.optionId;
    if (single && id !== undefined && !selection.includes(id)) onSelect(id);
  };
  return <div className={styles.options}>{q.groups.map((group, index) => {
    const shown = group.options.filter((option) => !revealed || !compact || all || selection.includes(option.id) || q.answer.includes(option.id));
    // Одна остановка Tab на группу переключателей: выбранный вариант, а без выбора — первый (roving tabindex).
    const stop = shown.find((option) => selection.includes(option.id))?.id ?? shown[0]?.id;
    return <div key={index} className={styles.optionGroup} onKeyDown={arrows}
    role={revealed ? undefined : single ? 'radiogroup' : 'group'} aria-label={many ? `${t.training.question_blank} ${BLANKS[index]}` : t.training.answer_choices}>
    {many && <p className={styles.note}>{t.training.question_blank} {BLANKS[index]}</p>}
    <div className={styles.options}>
      {shown.map((option) => {
        const checked = selection.includes(option.id);
        const correct = revealed && q.answer.includes(option.id);
        const wrong = revealed && checked && !correct;
        const content = <><span className={styles.choiceIndicator} data-many={q.selectCount !== 1} aria-hidden="true">{q.selectCount !== 1 && <CheckIcon />}</span><span lang="en" className={styles.optionText}><TextWithMath text={option.text} lang="en" /></span>{revealed && multiple && <span lang={locale} className="visually-hidden">{answerStateLabel(t.training, checked, correct)}</span>}{revealed && (correct || wrong) && <span lang={locale} aria-hidden={multiple || undefined} className={styles.optionMark}>{correct ? t.training.question_correct_mark : t.training.question_yours_mark}</span>}</>;
        return <button key={option.id} className={styles.option} type="button" role={single ? 'radio' : 'checkbox'} data-answer-option data-option-id={option.id}
          tabIndex={single && !revealed ? option.id === stop ? 0 : -1 : undefined}
          disabled={revealed} aria-checked={checked} data-result={correct ? checked ? 'correct' : 'missed' : wrong ? 'wrong' : undefined}
          onClick={() => onSelect(option.id)}>{content}</button>;
      })}
    </div>
  </div>;
  })}{revealed && compact && <button className={styles.textButton} onClick={() => setAll(!all)}>{all ? t.training.hide_options : t.training.all_options}</button>}</div>;
}

/** saved — ответ сохранён (тренировка, пробник); мини-проверка теории ничего не сохраняет (#131). */
export function Verdict({ question, answer, language, saved = true }: { question: Question; answer?: GivenAnswer; language?: Locale; saved?: boolean }) {
  const { t } = useI18n();
  const text = language ? dictionaries[language].training : t.training;
  const dontKnow = answer?.dontKnow ?? false;
  const hasValue = answer && answerFormat(question)?.decode(answer).some(Boolean);
  // Без ключа ответ не проверить: ни «Неверно», ни «Верно» — нейтральная строка (#47, решение Даши 04.12.2026).
  const unchecked = Boolean(hasValue && !dontKnow && answerKeyMissing(question));
  const correct = !unchecked && (answerFormat(question)?.isCorrect(question, answer) ?? false);
  return <div className={styles.verdict} data-correct={correct} data-dont-know={dontKnow} data-unchecked={unchecked} role="status">
    <span className={styles.verdictDot} data-correct={correct} data-dont-know={dontKnow} data-unchecked={unchecked} aria-hidden="true">{dontKnow ? <SessionIcon><path d="M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4zM12 6v15" /></SessionIcon> : unchecked ? <SessionIcon><path d="M12 8h.01M11 12h1v5h1" /></SessionIcon> : correct ? <CheckIcon /> : <Cross />}</span>
    <div><strong>{dontKnow ? text.verdict_dont_know : hasValue ? unchecked ? saved ? text.verdict_unchecked : text.verdict_no_key : correct ? text.verdict_correct : text.verdict_wrong : t.training.review_unanswered}</strong>{dontKnow && <p className={styles.note}>{t.training.dont_know_note}</p>}</div>
  </div>;
}

/** Разбор и теория: *выделение* (оно может обнимать формулу) и формулы \( … \), озвучка — на языке текста. */
export function RichText({ text, language }: { text: string; language: Locale }) {
  return <>{text.split(/(\*[^*]+\*)/).map((part, index) => part.startsWith('*') && part.endsWith('*')
    ? <mark key={index}><TextWithMath text={part.slice(1, -1)} lang={language} /></mark>
    : <span key={index}><TextWithMath text={part} lang={language} /></span>)}</>;
}

/**
 * Разбор задания. onLanguage — сегмент RU/EN у разбора (в мини-проверке теории язык общий для страницы, сегмента нет);
 * theory — откуда открыта теория строкой «Тема: …» (макет R4; только у задания с hasTheory); heading — уровень
 * заголовка «Разбор»: внутри мини-проверки он ниже заголовка проверки; headingRef — куда экран переводит фокус, когда
 * разбор открывается по кнопке, которая при этом исчезает (WCAG 2.4.3).
 */
export function Explanation({ question: q, chosen, language, onLanguage, theory, theoryReturn, heading: Heading = 'h2', headingRef }: {
  question: Question; chosen: string[]; language: Locale; onLanguage?: (language: Locale) => void; theory?: TheoryOrigin; theoryReturn?: TheoryReturnTo; heading?: 'h2' | 'h4';
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const whyNotId = useId();
  useEffect(() => { setOpen(false); }, [q.id]);
  const text = dictionaries[language].training;
  const wrong = q.explanation.options.filter((item) => chosen.includes(item.optionId) && !q.answer.includes(item.optionId));
  const options = q.groups.flatMap((group) => group.options);
  const wrongLabel = answerList(options.filter((option) => wrong.some((item) => item.optionId === option.id)).map((option) => plainText(option.text)), language);
  return <section lang={language} className={styles.explanation} data-testid="explanation">
    <div className={styles.explanationBody}>
      <div className={styles.explainHeading}><Heading ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{text.explanation_title}</Heading>{onLanguage && <div className={styles.segments} role="group" aria-label={dictionaries[locale].training.explanation_language}>{(['ru', 'en'] as const).map((lang) => <button key={lang} type="button" aria-pressed={language === lang} onClick={() => onLanguage(lang)}>{lang.toUpperCase()}</button>)}</div>}</div>
      <p className={styles.solution}><RichText text={q.explanation.solution[language]} language={language} /></p>
      <div className={styles.explanationTools}>
        {wrong.length > 0 && <button className={styles.whyNot} aria-expanded={open} aria-controls={whyNotId} onClick={() => setOpen(!open)}>{text.why_not(wrongLabel)}</button>}

      </div>
      {open && <div id={whyNotId} className={styles.whyNotBody}>{wrong.map((item) => <p key={item.optionId} data-testid="explanation-option"><RichText text={item.text[language]} language={language} /></p>)}</div>}
      {theory && q.hasTheory && <TheoryTopicRow topicId={q.topicId} title={q.topicTitle} minutes={q.theoryMinutes} origin={theory} returnTo={theoryReturn} language={language} />}
    </div>
  </section>;
}

export function SessionIcon({ children }: { children: ReactNode }) { return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>; }
export function Cross() { return <SessionIcon><path d="m8 8 8 8m0-8-8 8" /></SessionIcon>; }
