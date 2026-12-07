// Шаги занятия «Учить слова» (макеты W3–W7, W10–W13, W18–W20). Каждый шаг владеет своим вводом (выбор, буквы, текст,
// плашки) и своей нижней панелью; запись ответа, «Дальше» и «Уже знаю» делает экран занятия (SessionScreen.tsx).
import type { WordAnswerResult, WordCard, WordStep } from '@greprep/api-client';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { TrainingActions } from '../training/Action';
import { SessionFooter } from '../training/SessionFooter';
import training from '../training/Training.module.css';
import { almostTarget, letterDiff, normalizeAnswer } from './answer';
import { HintIcon } from './icons';
import { MAX_ATTEMPT, needsRepeat } from './plan';
import { Verdict, WordCardView, WordMeta, type VerdictKind } from './WordCardView';
import styles from './Learn.module.css';

export interface StepProps {
  step: WordStep;
  word: WordCard;
  attempt?: WordAnswerResult;
  /** Номер попытки: после предела шаг в конец уже не вернётся, и об этом не говорим. */
  attemptNumber: number;
  /** Следующее «Дальше» закончит занятие — кнопка зовёт к итогу. */
  last: boolean;
  busy: boolean;
  header: ReactNode;
  notices: ReactNode;
  onAnswer: (value: string, hinted?: boolean) => void;
  onNext: () => void;
  onSeen: () => void;
  onKnown: () => void;
}

/** Экран шага: шапка с «N из M», предупреждения и своя панель действий; новый шаг — сверху, фокус на задании. */
function StepFrame({ step, header, notices, footer, focus, children }: { step: WordStep; header: ReactNode; notices: ReactNode; footer: ReactNode; focus: RefObject<HTMLElement | null>; children: ReactNode }) {
  const { shell } = useShell();
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
    focus.current?.focus({ preventScroll: true });
  }, [focus]);
  return <FocusLayout scrollable training session footer={<SessionFooter>{footer}</SessionFooter>}>
    {/* data-step — позиция шага: по ней сквозные тесты находят ключ шага в ответе сервера. */}
    <div className={`${training.session} ${training.screen}`} data-shell={shell} data-section="words" data-step={step.position}>
      {header}
      {notices}
      <div className={styles.ask}>{children}</div>
    </div>
  </FocusLayout>;
}

function useNext(props: StepProps) {
  const { t } = useI18n();
  return { text: props.last ? t.learn.finish : t.learn.next, disabled: props.busy, onClick: props.onNext };
}

/**
 * Вердикт ответа: «Не знаю» — спокойно, с ответом (решение Даши 07.12.2026: это ошибка, шаг вернётся). «Почти верно»
 * бывает только у ввода с клавиатуры — его показывает своё сравнение по буквам (AlmostView).
 */
function verdictKind(attempt: WordAnswerResult): Exclude<VerdictKind, 'almost'> {
  return attempt.value === '' ? 'reveal' : attempt.verdict === 'correct' ? 'correct' : 'wrong';
}

/**
 * Вердикт ввода (буквы, слово, фраза): «Верно.» (у перевода на русский — с принятыми вариантами), «Неверно. Правильно:
 * …», «Запомните: …» после «Не знаю». quiet — верный ответ не повторяется (фраза уже собрана на экране).
 */
function AnswerVerdict({ kind, note, answer, label, quiet = false }: { kind: Exclude<VerdictKind, 'almost'>; note?: string; answer: ReactNode; label?: string; quiet?: boolean }) {
  const { t } = useI18n();
  const title = kind === 'correct' ? t.learn.rightDot : kind === 'reveal' ? t.learn.revealColon : t.learn.wrongDot;
  const shown = kind === 'reveal' ? <> {answer}</> : kind === 'correct' && (quiet || !label) ? null : <> {label ?? t.learn.answer} {answer}</>;
  return <Verdict kind={kind} title={title} note={note}>{shown}</Verdict>;
}

function repeatNote(props: StepProps, text: string): string | undefined {
  return props.attempt && needsRepeat(props.attempt) && props.attemptNumber < MAX_ATTEMPT ? text : undefined;
}

/** W10 — знакомство с новым словом: «Уже знаю» убирает слово из изучения, «Дальше» — к следующему шагу. */
export function IntroStep(props: StepProps) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} footer={
    <TrainingActions secondary={{ text: t.learn.known, disabled: props.busy, onClick: props.onKnown }}
      primary={{ text: props.last ? t.learn.finish : t.learn.next, disabled: props.busy, onClick: props.onSeen }} />}>
    <WordCardView word={props.word} level={1} headingRef={heading} badge={t.learn.newWord} />
  </StepFrame>;
}

function Task({ step, focus }: { step: WordStep; focus?: RefObject<HTMLHeadingElement | null> }) {
  const { t } = useI18n();
  return <h1 ref={focus} tabIndex={-1} className={styles.task}>{t.learn.tasks[step.kind as keyof typeof t.learn.tasks]}</h1>;
}

/** Перевод в кавычках и в списке «Принимаем»: точка в конце перевода — не часть ответа (нормальная форма её тоже срезает). */
const plain = (variant: string) => variant.replace(/[.…]+$/u, '');

/** Перевод и определение значения шага: подсказка для сборки из букв и для «написать по значению». */
function senseOf(step: WordStep, word: WordCard) { return word.senses[step.sense ?? 0] ?? word.senses[0]!; }

function Gapped({ text }: { text: string }) {
  const { t } = useI18n();
  const [before, after] = text.split('___');
  return <p className={styles.sentence} lang="en">{before}<span className={styles.gap} role="img" aria-label={t.learn.gap} />{after}</p>;
}

/** W3–W6 — выбрать перевод, определение, слово в пропуск или синоним из четырёх; после ответа — карточка слова (W7). */
export function ChoiceStep(props: StepProps) {
  const { t } = useI18n();
  const { step, word, attempt } = props;
  const [selected, setSelected] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useNext(props);
  const translation = senseOf(step, word).translation;
  const kind = attempt && verdictKind(attempt);
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: props.busy, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: props.busy || selected === undefined, onClick: () => props.onAnswer(selected!) }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      {!attempt && (step.kind === 'fill_sentence' ? <Gapped text={step.gapSentence!} /> : <><p className={styles.promptWord} lang="en">{step.prompt}</p><WordMeta word={word} /></>)}
    </div>
    {kind ? <>
      <Verdict kind={kind} title={kind === 'correct' ? t.learn.right : kind === 'wrong' ? t.learn.wrong : t.learn.reveal} note={repeatNote(props, t.learn.repeat)}> — <span lang="en">{word.lemma}</span> {t.learn.means} «{plain(translation)}».</Verdict>
      <WordCardView word={word} level={2} />
    </> : <div role="radiogroup" aria-label={t.learn.options} className={training.options} lang={step.kind === 'choose_translation' ? 'ru' : 'en'}>
      {step.options?.map((option) => <button key={option} type="button" role="radio" aria-checked={selected === option} className={training.option} disabled={props.busy} onClick={() => setSelected(option)}>
        <span className={training.choiceIndicator} aria-hidden="true" /><span className={training.optionText}>{option}</span>
      </button>)}
    </div>}
  </StepFrame>;
}

/** W11 — собрать новое слово из букв; на сайте буквы набираются и с клавиатуры, Backspace убирает последнюю. */
export function LettersStep(props: StepProps) {
  const { t } = useI18n();
  const { shell } = useShell();
  const { step, word, attempt } = props;
  // Поля шага по виду гарантирует договор (WordStep): у сборки есть буквы и принятое слово, у фразы — плашки и порядок.
  const letters = step.letters!;
  const [picked, setPicked] = useState<number[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useNext(props);
  const sense = senseOf(step, word);
  const shown = attempt ? Array.from(attempt.value) : picked.map((i) => letters[i]!);
  const complete = picked.length === letters.length;
  const keys = useRef({ letters, picked, attempt, busy: props.busy, complete, answer: props.onAnswer });
  useLayoutEffect(() => { keys.current = { letters, picked, attempt, busy: props.busy, complete, answer: props.onAnswer }; });
  useEffect(() => {
    if (shell !== 'site') return;
    const key = (event: KeyboardEvent) => {
      const k = keys.current;
      if (k.attempt || k.busy || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
      if (event.key === 'Backspace') { event.preventDefault(); setPicked((p) => p.slice(0, -1)); return; }
      if (event.key === 'Enter' && k.complete) { event.preventDefault(); k.answer(k.picked.map((i) => k.letters[i]).join('')); return; }
      const index = k.letters.findIndex((letter, i) => letter === event.key.toLowerCase() && !k.picked.includes(i));
      if (event.key.length === 1 && index >= 0) { event.preventDefault(); setPicked((p) => [...p, index]); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shell]);
  const kind = attempt && verdictKind(attempt);
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: props.busy, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: props.busy || !complete, onClick: () => props.onAnswer(picked.map((i) => letters[i]).join('')) }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      <p className={styles.promptTitle} lang="ru">{step.prompt}</p>
      <p className={styles.definition} lang="en">{sense.definition}</p>
    </div>
    <div className={styles.slots} lang="en" role="group" aria-label={t.learn.collected(shown.join(''), letters.length - shown.length)} data-result={kind === 'correct' ? 'correct' : kind ? 'wrong' : undefined}>
      {letters.map((_, index) => {
        const letter = shown[index];
        if (letter === undefined) return <span key={index} className={styles.slot} data-next={index === shown.length && !attempt || undefined} aria-hidden="true" />;
        return attempt ? <span key={index} className={styles.slot} aria-hidden="true">{letter}</span>
          : <button key={index} type="button" className={styles.slot} disabled={props.busy} aria-label={t.learn.removeLetter(letter)}
            onClick={() => setPicked((p) => p.filter((_, i) => i !== index))}>{letter}</button>;
      })}
    </div>
    {kind ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="en">{step.accepted?.[0]}</span>} /> : <div className={styles.tiles} role="group" aria-label={t.learn.letters} lang="en">
      {letters.map((letter, index) => !picked.includes(index) && <button key={index} type="button" className={styles.tile} disabled={props.busy} onClick={() => setPicked((p) => [...p, index])}>{letter}</button>)}
    </div>}
  </StepFrame>;
}

/** Подсказка буквы (W12): верное начало слова и ещё одна буква. */
function hinted(target: string, value: string): string {
  const want = Array.from(target), got = Array.from(value.toLowerCase());
  let common = 0;
  while (common < want.length && got[common] === want[common]!.toLowerCase()) common++;
  return want.slice(0, Math.min(common + 1, want.length)).join('');
}

/**
 * W12, W18, W19 — написать слово по значению, по переводу или перевести на русский. «Почти верно» (одна правка, только
 * ввод с клавиатуры) открывает сравнение по буквам W13 и просьбу переписать слово; в зачёт это не идёт.
 */
export function TypedStep(props: StepProps) {
  const { t } = useI18n();
  const { step, word, attempt } = props;
  const [value, setValue] = useState('');
  const [hints, setHints] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const next = useNext(props);
  const russian = step.kind === 'translate_to_ru';
  const accepted = step.accepted!;
  if (attempt?.verdict === 'almost') return <AlmostView {...props} attempt={attempt} />;
  const kind = attempt && verdictKind(attempt);
  const submit = () => { if (attempt) props.onNext(); else if (normalizeAnswer(value)) props.onAnswer(value, hints); };
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={input} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: props.busy, onClick: () => props.onAnswer('', hints) }}
      primary={{ text: t.learn.check, disabled: props.busy || !normalizeAnswer(value), onClick: submit }} />}>
    <form className={styles.answerBlock} onSubmit={(event) => { event.preventDefault(); if (!props.busy) submit(); }}>
      <div className={styles.prompt}>
        <Task step={step} />
        {russian ? <p className={styles.promptWord} lang="en">{step.prompt}</p> : <p className={styles.promptTitle} lang="ru">{step.prompt}</p>}
        {step.kind === 'write_meaning' && <p className={styles.definition} lang="en">{senseOf(step, word).definition}</p>}
      </div>
      <label className={styles.field} data-result={kind === 'correct' ? 'correct' : kind ? 'wrong' : undefined}>
        <span className="visually-hidden">{russian ? t.learn.translation : t.learn.word}</span>
        <input ref={input} value={attempt ? attempt.value : value} readOnly={Boolean(attempt)} onChange={(event) => setValue(event.target.value)} lang={russian ? 'ru' : 'en'}
          maxLength={512} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
        <span className={styles.lang} aria-hidden="true">{russian ? 'RU' : 'EN'}</span>
      </label>
      {step.kind === 'write_meaning' && !attempt && <>
        <button type="button" className={styles.hint} disabled={props.busy || normalizeAnswer(value) === normalizeAnswer(accepted[0]!)}
          onClick={() => { setValue(hinted(accepted[0]!, value)); setHints(true); input.current?.focus(); }}><HintIcon />{t.learn.hint}</button>
        <p className={styles.note}>{t.learn.hintNote}</p>
      </>}
    </form>
    {kind && (russian ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} label={t.learn.accepted} answer={<span lang="ru">{accepted.map(plain).join(', ')}</span>} />
      : <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="en">{accepted[0]}</span>} />)}
  </StepFrame>;
}

/** W13 — «почти верно»: что написали, верное слово по буквам (лишняя зачёркнута, пропущенная выделена) и переписать. */
function AlmostView(props: StepProps & { attempt: WordAnswerResult }) {
  const { t } = useI18n();
  const { step, attempt } = props;
  const [value, setValue] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const russian = step.kind === 'translate_to_ru';
  // Вердикт «почти» с другого устройства считан теми же правилами, так что цель есть; запасной вариант — первое принятое.
  const target = almostTarget(step.accepted!, attempt.value) ?? step.accepted![0]!;
  const marks = letterDiff(attempt.value, target);
  const extra = marks.filter((m) => m.kind === 'extra').map((m) => m.letter).join(', ');
  const missing = marks.filter((m) => m.kind === 'missing').map((m) => m.letter).join(', ');
  const lang = russian ? 'ru' : 'en';
  const check = () => {
    if (props.busy || !normalizeAnswer(value)) return;
    if (normalizeAnswer(value) === normalizeAnswer(target)) props.onNext(); else setMismatch(true);
  };
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} footer={<>
    {mismatch && <p role="status" className={styles.footerNote}>{t.learn.rewriteMismatch}</p>}
    <TrainingActions primary={{ text: t.learn.check, disabled: props.busy || !normalizeAnswer(value), onClick: check }} />
  </>}>
    <Task step={step} focus={heading} />
    <Verdict kind="almost" title={t.learn.almost}> {extra && missing ? t.learn.almostBoth : extra ? t.learn.almostExtra : t.learn.almostMissing}</Verdict>
    <div className={styles.answerBlock}>
      <p className={styles.note}>{t.learn.youWrote} <span className={styles.yours} lang={lang}>{attempt.value}</span></p>
      <p className={styles.diff} lang={lang} role="img" aria-label={t.learn.diff(target, extra, missing)}>
        {marks.map((mark, index) => <span key={index} data-kind={mark.kind}>{mark.letter}</span>)}
      </p>
      <p className={styles.legend} aria-hidden="true">
        {extra && <span><span className={styles.key} data-kind="extra">{extra}</span>{t.learn.extra}</span>}
        {missing && <span><span className={styles.key} data-kind="missing">{missing}</span>{t.learn.missing}</span>}
      </p>
    </div>
    <form className={styles.answerBlock} onSubmit={(event) => { event.preventDefault(); check(); }}>
      <label className={styles.fieldLabel}>{t.learn.rewrite}
        <span className={styles.field}>
          <input value={value} onChange={(event) => { setValue(event.target.value); setMismatch(false); }} lang={lang} maxLength={512}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
          <span className={styles.lang} aria-hidden="true">{russian ? 'RU' : 'EN'}</span>
        </span>
      </label>
      <p className={styles.note}>{repeatNote(props, t.learn.repeat)}</p>
    </form>
  </StepFrame>;
}

/** Пример с выделенным словом (W20): слово в словарной форме; другую форму не выделяем, чем выделить неверно. */
function Highlighted({ text, lemma }: { text: string; lemma: string }) {
  const match = new RegExp(`(^|[^\\p{L}])(${lemma.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=[^\\p{L}]|$)`, 'iu').exec(text);
  if (!match) return <>{text}</>;
  const start = match.index + match[1]!.length;
  return <>{text.slice(0, start)}<b>{match[2]}</b>{text.slice(start + match[2]!.length)}</>;
}

/** W20 — перевести фразу: собрать перевод примера из плашек; две лишние — чтобы не угадывать по количеству. */
export function PhraseStep(props: StepProps) {
  const { t } = useI18n();
  const { step, word, attempt } = props;
  const tiles = step.tiles!;
  const [placed, setPlaced] = useState<number[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useNext(props);
  const kind = attempt && verdictKind(attempt);
  const right = step.tileOrder!.map((i) => tiles[i]).join(' ');
  const shown = attempt ? attempt.value.split(' ').filter(Boolean) : placed.map((i) => tiles[i]!);
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: props.busy, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: props.busy || !placed.length, onClick: () => props.onAnswer(placed.map((i) => tiles[i]).join(' ')) }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      <p className={styles.phrasePrompt} lang="en"><Highlighted text={step.prompt!} lemma={word.lemma} /></p>
    </div>
    <div className={styles.answerLine} role="group" aria-label={t.learn.phrase} lang="ru" data-result={kind === 'correct' ? 'correct' : kind ? 'wrong' : undefined}>
      {shown.length ? shown.map((tile, index) => attempt ? <span key={index} className={styles.chip}>{tile}</span>
        : <button key={index} type="button" className={styles.chip} disabled={props.busy} aria-label={t.learn.removeTile(tile)}
          onClick={() => setPlaced((p) => p.filter((_, i) => i !== index))}>{tile}</button>)
        : !attempt && <span className={styles.placeholder}>{t.learn.phraseEmpty}</span>}
    </div>
    {kind ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="ru">«{right}»</span>} quiet />
      : <div className={styles.tiles} role="group" aria-label={t.learn.phraseTiles} lang="ru">
      {tiles.map((tile, index) => !placed.includes(index) && <button key={index} type="button" className={styles.chip} disabled={props.busy} onClick={() => setPlaced((p) => [...p, index])}>{tile}</button>)}
    </div>}
  </StepFrame>;
}
