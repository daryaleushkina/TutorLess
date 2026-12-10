// Шаги занятия «Учить слова» (макеты W3–W7, W10–W16, W18–W20). Каждый шаг владеет своим вводом (выбор, буквы, текст,
// плашки) и своей нижней панелью; запись ответа, «Дальше» и «Уже знаю» делает экран занятия (SessionScreen.tsx).
import type { Exam, WordAnswerResult, WordCard, WordStep } from '@greprep/api-client';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { telegramRuntime } from '../telegram/runtime';
import { TrainingActions, TrainingSecondaryAction } from '../training/Action';
import { SessionFooter } from '../training/SessionFooter';
import training from '../training/Training.module.css';
import { almostTarget, letterDiff, normalizeAnswer } from './answer';
import { wordPlayer } from './audio';
import { EraseIcon, HintIcon, MicIcon, MicOffIcon } from './icons';
import { useWordSound } from './hooks';
import { Listen, useAutoplay } from './Listen';
import { listen, speechSupported, spokenMatches } from './speech';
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
  header: ReactNode;
  notices: ReactNode;
  onAnswer: (value: string, hinted?: boolean) => void;
  onNext: () => void;
  onSeen: () => void;
  onKnown: () => void;
  /** Экзамен занятия — для звука (GET /api/words/audio). */
  exam: Exam;
  /** Звук включён на старте (W9): кнопки «послушать» и звук сам на знакомстве и в диктанте. */
  sound: boolean;
  /** Микрофон включён (W9): без него шаги «сказать вслух» пропускаются сами. */
  microphone: boolean;
  /** «Не могу говорить сейчас» или распознавания нет: шаги «сказать вслух» занятия пропускаются. */
  onSkipSpeak: () => void;
}

/**
 * Клавиши сайта — как в тренировке (SessionScreen): Enter — главное действие экрана («Проверить» или «Дальше»), буквы a–d
 * и цифры 1–4 — вариант. Поля ввода и ссылки оставляют свои клавиши; поле ответа само отправляет форму по Enter, а кнопка
 * в фокусе — сама нажимается.
 */
function useStepKeys(primary: () => void, choose?: (index: number) => void) {
  const { shell } = useShell();
  const keys = useRef({ primary, choose });
  useLayoutEffect(() => { keys.current = { primary, choose }; });
  useEffect(() => {
    if (shell !== 'site') return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey || document.querySelector('dialog[open]')) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], a')) return;
      const index = Math.max('abcd'.indexOf(event.key.toLowerCase()), '1234'.indexOf(event.key));
      // Enter на кнопке — её собственное нажатие («Уже знаю», «Не знаю», «Подсказать букву», «Стереть букву», «Вернуть»,
      // буква, плашка); главное действие — только с варианта ответа и не с элементов управления.
      const control = event.target instanceof Element && event.target.closest('button:not([role="radio"]), [role="button"], summary');
      if (event.key === 'Enter') { if (control) return; event.preventDefault(); keys.current.primary(); }
      else if (keys.current.choose && event.key.length === 1 && index >= 0) { event.preventDefault(); keys.current.choose(index); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shell]);
}

/** Экран шага: шапка со счётом слов, предупреждения и своя панель действий; новый шаг — сверху, фокус на задании. */
function StepFrame({ step, header, notices, footer, focus, primary, choose, children }: { step: WordStep; header: ReactNode; notices: ReactNode; footer: ReactNode;
  focus: RefObject<HTMLElement | null>; primary: () => void; choose?: (index: number) => void; children: ReactNode }) {
  const { shell } = useShell();
  useStepKeys(primary, choose);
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

/** Время раскрытия вердикта из токенов движения: столько «Дальше» не принимает нажатий, чтобы двойное касание не проскочило разбор. */
function revealMs(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-duration-reveal'));
  return Number.isFinite(value) ? value : 0;
}

/**
 * После ответа: хаптика итога в Telegram (успех или ошибка — по навыку telegram-mini-app), фокус на вердикт — диктор
 * читает его, а поле теряет фокус и клавиатура iOS прячется. «Дальше» оживает через время раскрытия вердикта.
 */
function useVerdict(attempt: WordAnswerResult | undefined, onNext: () => void) {
  const verdict = useRef<HTMLDivElement>(null);
  const shownAt = useRef(0);
  const answered = attempt !== undefined;
  const right = attempt?.verdict === 'correct' && attempt.value !== '';
  // Вердикт, открытый заново (перезагрузка, другая вкладка), хаптикой не отзывается: её ждут только сразу после ответа.
  const answeredHere = useRef(!answered);
  useEffect(() => {
    if (!answered) return;
    shownAt.current = performance.now();
    verdict.current?.focus({ preventScroll: true });
    verdict.current?.scrollIntoView?.({ block: 'nearest' });
    if (answeredHere.current) telegramRuntime()?.hapticFeedback?.notificationOccurred.ifAvailable(right ? 'success' : 'error');
  }, [answered, right]);
  const next = () => { if (performance.now() - shownAt.current >= revealMs()) onNext(); };
  return { verdict, next };
}

function useNextAction(props: StepProps, next: () => void) {
  const { t } = useI18n();
  return { text: props.last ? t.learn.finish : t.learn.next, disabled: false, onClick: next };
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
 * ….», «Запомните: …» после «Не знаю». quiet — верный ответ не повторяется (фраза уже собрана на экране).
 */
function AnswerVerdict({ kind, note, answer, label, quiet = false, focusRef }: { kind: Exclude<VerdictKind, 'almost'>; note?: string; answer: ReactNode; label?: string; quiet?: boolean; focusRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n();
  const title = kind === 'correct' ? t.learn.rightDot : kind === 'reveal' ? t.learn.revealColon : t.learn.wrongDot;
  const shown = kind === 'reveal' ? <> {answer}.</> : kind === 'correct' && (quiet || !label) ? null : <> {label ?? t.learn.answer} {answer}.</>;
  return <Verdict kind={kind} title={title} note={note} focusRef={focusRef}>{shown}</Verdict>;
}

function repeatNote(props: StepProps, text: string): string | undefined {
  return props.attempt && needsRepeat(props.attempt) && props.attemptNumber < MAX_ATTEMPT ? text : undefined;
}

/**
 * W10 — знакомство с новым словом: «Уже знаю» убирает слово из изучения (с плашкой «Вернуть»), «Дальше» — к следующему
 * шагу. Со звуком слово звучит само (решение Даши 09.12.2026), определение и пример — по кнопке.
 */
export function IntroStep(props: StepProps) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useAutoplay(props.exam, props.word.audioKey, props.sound);
  return <StepFrame step={props.step} header={props.header} notices={props.notices} focus={heading} primary={props.onSeen} footer={
    <TrainingActions secondary={{ text: t.learn.known, disabled: false, onClick: props.onKnown }}
      primary={{ text: props.last ? t.learn.finish : t.learn.next, disabled: false, onClick: props.onSeen }} />}>
    <WordCardView word={props.word} level={1} headingRef={heading} badge={t.learn.newWord} sound={props.sound ? props.exam : undefined} />
  </StepFrame>;
}

function Task({ step, focus, id }: { step: WordStep; focus?: RefObject<HTMLHeadingElement | null>; id?: string }) {
  const { t } = useI18n();
  return <h1 ref={focus} id={id} tabIndex={-1} className={styles.task}>{t.learn.tasks[step.kind as keyof typeof t.learn.tasks]}</h1>;
}

/** Перевод в кавычках и в списке «Принимаем»: точка в конце перевода — не часть ответа (нормальная форма её тоже срезает). */
const plain = (variant: string) => variant.replace(/[.…]+$/u, '');

/**
 * «Принимаем: …» (W18): варианты — как в макете, со строчной буквы и без точки; разделитель — запятая, а если запятая
 * есть внутри варианта, — точка с запятой, чтобы варианты не слиплись.
 */
export function acceptedList(accepted: readonly string[]): string {
  const variants = accepted.map((variant) => { const text = plain(variant); return text.charAt(0).toLowerCase() + text.slice(1); });
  return variants.join(variants.some((variant) => variant.includes(',')) ? '; ' : ', ');
}

/** Перевод и определение значения шага: подсказка для сборки из букв и для «написать по значению». */
function senseOf(step: WordStep, word: WordCard) { return word.senses[step.sense ?? 0] ?? word.senses[0]!; }

function Gapped({ text }: { text: string }) {
  const { t } = useI18n();
  const [before, after] = text.split('___');
  // Язык — у английских кусков, а не у абзаца: подпись пропуска читается на языке интерфейса.
  return <p className={styles.sentence}><span lang="en">{before}</span><span className={styles.gap} role="img" aria-label={t.learn.gap} /><span lang="en">{after}</span></p>;
}

/**
 * W3–W6 — выбрать перевод, определение, слово в пропуск или синоним из четырёх. После ответа все четыре варианта
 * остаются на месте (PRODUCT.md), как в разборе тренировки: свой — «ваш ответ», верный — «верный» (не выбранный —
 * пунктиром); под ними — карточка слова (W7).
 */
export function ChoiceStep(props: StepProps) {
  const { t, locale } = useI18n();
  const { step, word, attempt } = props;
  const options = step.options!;
  const right = options[step.answerIndex!]!;
  const [selected, setSelected] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const { verdict, next: nextAfterVerdict } = useVerdict(attempt, props.onNext);
  const next = useNextAction(props, nextAfterVerdict);
  const group = useRef<HTMLDivElement>(null);
  const translation = senseOf(step, word).translation;
  const kind = attempt && verdictKind(attempt);
  const optionLang = step.kind === 'choose_translation' ? 'ru' : 'en';
  const check = () => { if (selected !== undefined) props.onAnswer(selected); };
  const choose = (index: number) => { if (!attempt && options[index] !== undefined) setSelected(options[index]); };
  // Стрелки внутри группы — как у радиокнопок: фокус и выбор переходят к соседнему варианту.
  const arrows = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step || attempt) return;
    event.preventDefault();
    const index = (Math.max(options.indexOf(selected ?? ''), 0) + step + options.length) % options.length;
    setSelected(options[index]);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
  };
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={heading} primary={attempt ? next.onClick : check} choose={choose} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: false, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: selected === undefined, onClick: check }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      {step.kind === 'fill_sentence' ? <Gapped text={step.gapSentence!} /> : <><p className={styles.promptWord} lang="en">{step.prompt}</p><WordMeta word={word} /></>}
    </div>
    {kind && <Verdict kind={kind} title={kind === 'correct' ? t.learn.right : kind === 'wrong' ? t.learn.wrong : t.learn.reveal} note={repeatNote(props, t.learn.repeat)} focusRef={verdict}>
      {'\u00a0— '}<span lang="en">{word.lemma}</span> {t.learn.means} «<span lang="ru">{plain(translation)}</span>».
    </Verdict>}
    {/* Разметка и пометки — как у вопроса с одним ответом в тренировке (QuestionContent): после ответа выбор закрыт. */}
    <div ref={group} role="radiogroup" aria-label={t.learn.options} className={training.options} onKeyDown={arrows}>
      {options.map((option) => {
        const checked = attempt ? attempt.value === option : selected === option;
        const correct = Boolean(attempt) && option === right;
        const wrong = Boolean(attempt) && checked && !correct;
        return <button key={option} type="button" role="radio" aria-checked={checked} className={training.option} disabled={Boolean(attempt)}
          tabIndex={checked || selected === undefined && option === options[0] ? 0 : -1} data-result={correct ? checked ? 'correct' : 'missed' : wrong ? 'wrong' : undefined}
          onClick={() => setSelected(option)}>
          <span className={training.choiceIndicator} aria-hidden="true" />
          <span className={training.optionText} lang={optionLang}>{option}</span>
          {(correct || wrong) && <span className={training.optionMark} lang={locale}>{correct ? t.training.question_correct_mark : t.training.question_yours_mark}</span>}
        </button>;
      })}
    </div>
    {attempt && <WordCardView word={word} level={2} sound={props.sound ? props.exam : undefined} />}
  </StepFrame>;
}

/**
 * W11 — собрать новое слово из букв. Ячейки — в одну строку на любом слове (сетка по числу букв), без нажатий: убирает
 * последнюю букву «Стереть букву» (и Backspace на сайте). Взятая буква оставляет пустое место — соседи не съезжают, а
 * фокус переходит к следующей доступной. После «Не знаю» в ячейках — верное слово.
 */
export function LettersStep(props: StepProps) {
  const { t } = useI18n();
  const { shell } = useShell();
  const { step, attempt } = props;
  // Поля шага по виду гарантирует договор (WordStep): у сборки есть буквы и принятое слово, у фразы — плашки и порядок.
  const letters = step.letters!;
  const target = step.accepted![0]!;
  const [picked, setPicked] = useState<number[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const bank = useRef<HTMLDivElement>(null);
  const { verdict, next: nextAfterVerdict } = useVerdict(attempt, props.onNext);
  const next = useNextAction(props, nextAfterVerdict);
  const sense = senseOf(step, props.word);
  const shown = attempt ? Array.from(attempt.value === '' ? target : attempt.value) : picked.map((i) => letters[i]!);
  const complete = picked.length === letters.length;
  const check = () => { if (complete) props.onAnswer(picked.map((i) => letters[i]).join('')); };
  const pick = (index: number) => {
    setPicked((p) => [...p, index]);
    // Фокус — к следующей свободной букве, а когда собрано всё, — к «Проверить» через стирание (оно рядом).
    const free = letters.map((_, i) => i).filter((i) => i !== index && !picked.includes(i));
    const target = free.find((i) => i > index) ?? free[0];
    requestAnimationFrame(() => (target === undefined ? bank.current?.parentElement?.querySelector<HTMLButtonElement>('[data-erase]') : bank.current?.querySelectorAll<HTMLButtonElement>('button')[target])?.focus());
  };
  // Стёрта последняя буква — кнопка стирания выключается, и фокус переходит на вернувшуюся букву, а не теряется.
  const erase = () => {
    const last = picked.at(-1);
    setPicked((p) => p.slice(0, -1));
    if (picked.length === 1 && last !== undefined) requestAnimationFrame(() => bank.current?.querySelectorAll<HTMLButtonElement>('button')[last]?.focus());
  };
  const keys = useRef({ letters, picked, attempt });
  useLayoutEffect(() => { keys.current = { letters, picked, attempt }; });
  useEffect(() => {
    if (shell !== 'site') return;
    const key = (event: KeyboardEvent) => {
      const k = keys.current;
      if (k.attempt || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
      if (event.key === 'Backspace') { event.preventDefault(); setPicked((p) => p.slice(0, -1)); return; }
      const index = k.letters.findIndex((letter, i) => letter === event.key.toLowerCase() && !k.picked.includes(i));
      if (event.key.length === 1 && index >= 0) { event.preventDefault(); setPicked((p) => [...p, index]); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shell]);
  const kind = attempt && verdictKind(attempt);
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={heading} primary={attempt ? next.onClick : check} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: false, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: !complete, onClick: check }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      <p className={styles.promptTitle} lang="ru">{step.prompt}</p>
      <p className={styles.definition} lang="en">{sense.definition}</p>
    </div>
    <div className={styles.slots} role="img" aria-label={t.learn.collected(shown.join(''), letters.length - shown.length)}
      data-long={letters.length > 8 || undefined} data-result={kind === 'correct' ? 'correct' : kind === 'wrong' ? 'wrong' : undefined}
      style={{ '--letters': letters.length } as CSSProperties}>
      {letters.map((_, index) => <span key={index} className={styles.slot} lang="en" data-filled={shown[index] !== undefined || undefined}
        data-next={index === shown.length && !attempt || undefined} aria-hidden="true">{shown[index]}</span>)}
    </div>
    {kind ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="en">{target}</span>} focusRef={verdict} />
      : <>
        <div ref={bank} className={styles.tiles} role="group" aria-label={t.learn.letters}>
          {letters.map((letter, index) => {
            const used = picked.includes(index);
            return <button key={index} type="button" className={styles.tile} lang="en" data-used={used || undefined} disabled={used} aria-hidden={used || undefined}
              tabIndex={used ? -1 : undefined} onClick={() => pick(index)}>{letter}</button>;
          })}
        </div>
        <button type="button" className={styles.hint} data-erase disabled={!picked.length} onClick={erase}><EraseIcon />{t.learn.erase}</button>
      </>}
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
 * W12, W14, W18, W19 — написать слово по значению, на слух (диктант), по переводу или перевести на русский. «Почти верно»
 * (одна правка, только ввод с клавиатуры) открывает сравнение по буквам W13 и просьбу переписать слово; в зачёт это не
 * идёт. После ответа написанное показано целиком, с переносом: длинный перевод в поле обрезался бы. Диктант звучит сам;
 * звук не достать (нет сети и файла на устройстве, «Без звука» на другом устройстве) — слово пишется по значению: ответ
 * тот же, сервер проверяет его так же.
 */
export function TypedStep(props: StepProps) {
  const { t } = useI18n();
  const { step, word, attempt } = props;
  const [value, setValue] = useState('');
  const [hints, setHints] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { task: useId(), prompt: useId(), hint: useId() };
  const { verdict, next: nextAfterVerdict } = useVerdict(attempt, props.onNext);
  const next = useNextAction(props, nextAfterVerdict);
  const russian = step.kind === 'translate_to_ru';
  const accepted = step.accepted!;
  // Файл диктанта достаётся и после ответа (перезагрузка на вердикте): вид шага решает он, а не то, был ли ответ.
  // Звучит сам — только до ответа.
  const audio = useAutoplay(props.exam, word.audioKey, step.kind === 'dictation' && props.sound, !attempt);
  const byEar = step.kind === 'dictation' && props.sound && audio !== 'missing';
  const byMeaning = step.kind === 'write_meaning' || step.kind === 'dictation' && !byEar;
  // Без звука диктант — то же письмо по значению, и задание говорит так же (W12), а не «что услышали».
  const taskKind = step.kind === 'dictation' && !byEar ? 'write_meaning' : step.kind;
  if (attempt?.verdict === 'almost') return <AlmostView {...props} attempt={attempt} />;
  const kind = attempt && verdictKind(attempt);
  const submit = () => { if (attempt) next.onClick(); else if (normalizeAnswer(value)) props.onAnswer(value, hints); };
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={input} primary={submit} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: false, onClick: () => props.onAnswer('', hints) }}
      primary={{ text: t.learn.check, disabled: !normalizeAnswer(value), onClick: submit }} />}>
    <form className={styles.answerBlock} onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <div className={styles.prompt}>
        <Task step={{ ...step, kind: taskKind }} id={ids.task} />
        {byEar ? <>
          <Listen exam={props.exam} audioKey={word.audioKey} label={t.learn.listenAgain} slow big />
          {audio === 'blocked' && !attempt && <p className={styles.note} role="status">{t.learn.autoplayBlocked}</p>}
        </> : russian ? <p id={ids.prompt} className={styles.promptWord} lang="en">{step.prompt}{props.sound && <Listen exam={props.exam} audioKey={word.audioKey} label={t.learn.listenWord(word.lemma)} />}</p>
          : <p id={ids.prompt} className={styles.promptTitle} lang="ru">{step.kind === 'dictation' ? senseOf(step, word).translation : step.prompt}</p>}
        {byMeaning && <p className={styles.definition} lang="en">{senseOf(step, word).definition}</p>}
        {/* Звук включён, а файл не достать — сказать почему; звук выключен на старте — просто письмо по значению. */}
        {step.kind === 'dictation' && props.sound && audio === 'missing' && !attempt && <p className={styles.note} role="status">{t.learn.dictationNoSound}</p>}
      </div>
      {/* После ответа поле — текст во всю длину (не обрезается); для диктора это поле только для чтения, неверное — с пометкой. */}
      {attempt ? <p className={styles.field} data-result={kind === 'correct' ? 'correct' : 'wrong'} data-lang={russian ? 'ru' : 'en'}
        role="textbox" aria-readonly="true" aria-invalid={kind !== 'correct' || undefined} aria-label={russian ? t.learn.translation : t.learn.word}>
        <span className={styles.fieldValue} lang={russian ? 'ru' : 'en'}>{attempt.value || '\u00a0'}</span>
        <span className={styles.lang} aria-hidden="true">{russian ? 'RU' : 'EN'}</span>
      </p> : <label className={styles.field} data-lang={russian ? 'ru' : 'en'}>
        <span className="visually-hidden">{russian ? t.learn.translation : t.learn.word}</span>
        <input ref={input} value={value} onChange={(event) => setValue(event.target.value)} lang={russian ? 'ru' : 'en'}
          aria-describedby={[ids.task, byEar ? '' : ids.prompt, step.kind === 'write_meaning' ? ids.hint : ''].filter(Boolean).join(' ')}
          placeholder={byEar ? t.learn.dictationPlaceholder : undefined}
          maxLength={512} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
        <span className={styles.lang} aria-hidden="true">{russian ? 'RU' : 'EN'}</span>
      </label>}
      {step.kind === 'write_meaning' && !attempt && <>
        <button type="button" className={styles.hint} disabled={normalizeAnswer(value) === normalizeAnswer(accepted[0]!)}
          onClick={() => { setValue(hinted(accepted[0]!, value)); setHints(true); input.current?.focus(); }}><HintIcon />{t.learn.hint}</button>
        <p id={ids.hint} className={styles.note}>{t.learn.hintNote}</p>
      </>}
    </form>
    {kind && (russian ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} label={t.learn.accepted} answer={<span lang="ru">{acceptedList(accepted)}</span>} focusRef={verdict} />
      : <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="en">{accepted[0]}</span>} focusRef={verdict} />)}
    {/* W19: после ответа слово можно послушать (макет). */}
    {kind && step.kind === 'translate_to_en' && props.sound && <Listen exam={props.exam} audioKey={word.audioKey} label={t.learn.listenWord(word.lemma)} />}
  </StepFrame>;
}

/** W13 — «почти верно»: что написали, верное слово по буквам (лишняя зачёркнута, пропущенная выделена) и переписать. */
function AlmostView(props: StepProps & { attempt: WordAnswerResult }) {
  const { t } = useI18n();
  const { step, attempt } = props;
  const [value, setValue] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { verdict: useId(), note: useId() };
  const verdict = useRef<HTMLDivElement>(null);
  const russian = step.kind === 'translate_to_ru';
  // Вердикт «почти» с другого устройства считан теми же правилами, так что цель есть; запасной вариант — первое принятое.
  const target = almostTarget(step.accepted!, attempt.value) ?? step.accepted![0]!;
  const marks = letterDiff(attempt.value, target);
  const extra = marks.filter((m) => m.kind === 'extra').map((m) => m.letter).join(', ');
  const missing = marks.filter((m) => m.kind === 'missing').map((m) => m.letter).join(', ');
  const lang = russian ? 'ru' : 'en';
  const check = () => {
    if (!normalizeAnswer(value)) return;
    if (normalizeAnswer(value) === normalizeAnswer(target)) props.onNext(); else setMismatch(true);
  };
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={input} primary={check} footer={<>
    {mismatch && <p role="status" className={styles.footerNote}>{t.learn.rewriteMismatch}</p>}
    <TrainingActions primary={{ text: t.learn.check, disabled: !normalizeAnswer(value), onClick: check }} />
  </>}>
    <Task step={step} />
    <div id={ids.verdict}><Verdict kind="almost" title={t.learn.almost} focusRef={verdict}> {extra && missing ? t.learn.almostBoth : extra ? t.learn.almostExtra : t.learn.almostMissing}</Verdict></div>
    <div className={styles.answerBlock}>
      <p className={styles.note}>{t.learn.youWrote} <span className={styles.yours} lang={lang}>{attempt.value}</span></p>
      <p className={styles.diff} role="img" aria-label={t.learn.diff(target, extra, missing)}>
        {marks.map((mark, index) => <span key={index} lang={lang} data-kind={mark.kind}>{mark.letter}</span>)}
      </p>
      <p className={styles.legend} aria-hidden="true">
        {extra && <span><span className={styles.key} data-kind="extra">{extra}</span>{t.learn.extra}</span>}
        {missing && <span><span className={styles.key} data-kind="missing">{missing}</span>{t.learn.missing}</span>}
      </p>
    </div>
    <form className={styles.answerBlock} onSubmit={(event) => { event.preventDefault(); check(); }}>
      <label className={styles.fieldLabel}>{t.learn.rewrite}
        <span className={styles.field} data-lang={lang}>
          <input ref={input} value={value} onChange={(event) => { setValue(event.target.value); setMismatch(false); }} lang={lang} maxLength={512}
            aria-describedby={`${ids.verdict} ${ids.note}`} aria-invalid={mismatch || undefined}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
          <span className={styles.lang} aria-hidden="true">{russian ? 'RU' : 'EN'}</span>
        </span>
      </label>
      <p id={ids.note} className={styles.note}>{repeatNote(props, t.learn.repeat)}</p>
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

/**
 * W20 — перевести фразу: собрать перевод примера из плашек; две лишние — чтобы не угадывать по количеству. Взятая плашка
 * оставляет пустое место в банке, фокус переходит к следующей.
 */
export function PhraseStep(props: StepProps) {
  const { t } = useI18n();
  const { step, word, attempt } = props;
  const tiles = step.tiles!;
  const [placed, setPlaced] = useState<number[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const bank = useRef<HTMLDivElement>(null);
  const { verdict, next: nextAfterVerdict } = useVerdict(attempt, props.onNext);
  const next = useNextAction(props, nextAfterVerdict);
  const kind = attempt && verdictKind(attempt);
  const right = step.tileOrder!.map((i) => tiles[i]).join(' ');
  const shown = attempt ? attempt.value.split(' ').filter(Boolean) : placed.map((i) => tiles[i]!);
  const check = () => { if (placed.length) props.onAnswer(placed.map((i) => tiles[i]).join(' ')); };
  const place = (index: number) => {
    setPlaced((p) => [...p, index]);
    const free = tiles.map((_, i) => i).filter((i) => i !== index && !placed.includes(i));
    const target = free.find((i) => i > index) ?? free[0];
    if (target !== undefined) requestAnimationFrame(() => bank.current?.querySelectorAll<HTMLButtonElement>('button')[target]?.focus());
  };
  // Убранная из ответа плашка возвращается на своё место в банке, и фокус — за ней.
  const unplace = (index: number) => {
    const tile = placed[index]!;
    setPlaced((p) => p.filter((_, i) => i !== index));
    requestAnimationFrame(() => bank.current?.querySelectorAll<HTMLButtonElement>('button')[tile]?.focus());
  };
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={heading} primary={attempt ? next.onClick : check} footer={attempt ? <TrainingActions primary={next} />
    : <TrainingActions secondary={{ text: t.learn.dontKnow, disabled: false, onClick: () => props.onAnswer('') }}
      primary={{ text: t.learn.check, disabled: !placed.length, onClick: check }} />}>
    <div className={styles.prompt}>
      <Task step={step} focus={heading} />
      <p className={`${styles.phrasePrompt} ${styles.withListen}`} lang="en"><span><Highlighted text={step.prompt!} lemma={word.lemma} /></span>
        {props.sound && <Listen exam={props.exam} audioKey={senseOf(step, word).exampleAudioKey} label={t.learn.listenExample} quiet />}</p>
    </div>
    <div className={styles.answerLine} role="group" aria-label={t.learn.phrase} data-result={kind === 'correct' ? 'correct' : kind ? 'wrong' : undefined}>
      {shown.length ? shown.map((tile, index) => attempt ? <span key={index} className={styles.chip} lang="ru">{tile}</span>
        : <button key={index} type="button" className={styles.chip} aria-label={t.learn.removeTile(tile)}
          onClick={() => unplace(index)}><span lang="ru">{tile}</span></button>)
        : !attempt && <span className={styles.placeholder}>{t.learn.phraseEmpty}</span>}
    </div>
    {kind ? <AnswerVerdict kind={kind} note={repeatNote(props, t.learn.repeat)} answer={<span lang="ru">«{right}»</span>} quiet focusRef={verdict} />
      : <div ref={bank} className={styles.tiles} role="group" aria-label={t.learn.phraseTiles}>
        {tiles.map((tile, index) => {
          const used = placed.includes(index);
          return <button key={index} type="button" className={styles.chip} data-used={used || undefined} disabled={used} aria-hidden={used || undefined}
            tabIndex={used ? -1 : undefined} onClick={() => place(index)}><span lang="ru">{tile}</span></button>;
        })}
      </div>}
  </StepFrame>;
}

type SpeakState = { kind: 'idle' } | { kind: 'listening' } | { kind: 'recognized' } | { kind: 'heard'; text: string }
  | { kind: 'silence' } | { kind: 'notStarted' } | { kind: 'offline' } | { kind: 'unavailable' };

/**
 * W15–W16 — сказать слово вслух: распознаёт браузер, шаг не оценивается (решения Даши 10.10.2026 и 09.12.2026). Узнали —
 * «Узнали» и «Дальше»; услышали другое — что услышали, «это не ошибка», «Ещё раз», «Образец» и «Пропустить». Результат —
 * под микрофоном, как в макете W15: кнопка не уезжает из-под пальца. Не начали запись в срок (думали над доступом) или
 * нет сети — сказано почему, можно нажать снова. Распознавания нет (доступ запрещён, нет сервиса) — сказано на шаге, и
 * «Дальше» пропускает все «сказать» занятия; «Не могу говорить сейчас» — то же сразу. Исключение из «одной главной
 * кнопки в одном месте» (DESIGN.md) — по макетам W15–W16: до записи главное — микрофон, после — «Дальше» в панели.
 */
export function SpeakStep(props: StepProps) {
  const { t } = useI18n();
  const { shell } = useShell();
  const { step, word } = props;
  const [state, setState] = useState<SpeakState>({ kind: 'idle' });
  const heading = useRef<HTMLHeadingElement>(null);
  const verdict = useRef<HTMLDivElement>(null);
  const attempt = useRef<AbortController | undefined>(undefined);
  const skipped = useRef(false);
  // Ушли с шага посреди записи — микрофон выключается, а плеер снова может играть.
  useEffect(() => () => { attempt.current?.abort(); wordPlayer.hold(false); }, []);
  // Занятие начато на устройстве с распознаванием, а открыто там, где его нет (мини-апп) или где микрофон выключен:
  // шаги «сказать» пропускаются.
  useEffect(() => {
    if (speechSupported(shell) && props.microphone || skipped.current) return;
    skipped.current = true;
    props.onSkipSpeak();
  });
  const done = state.kind === 'recognized' || state.kind === 'unavailable';
  // «Образец» (W16) — свой звук шага: его отказ показан над панелью, у самого действия.
  const sample = useWordSound(props.exam, props.sound ? word.audioKey : undefined);
  useEffect(() => { if (state.kind !== 'idle' && state.kind !== 'listening') verdict.current?.focus({ preventScroll: true }); }, [state.kind]);
  const speak = async () => {
    if (state.kind === 'listening' || done) return;
    // Своё слово из динамика микрофон услышал бы вместо человека: на время записи плеер держит тишину, и кнопки
    // «послушать» выключены.
    wordPlayer.hold(true);
    const controller = new AbortController();
    attempt.current = controller;
    setState({ kind: 'listening' });
    const outcome = await listen(controller.signal);
    wordPlayer.hold(false);
    if (controller.signal.aborted) return;
    switch (outcome.kind) {
      case 'heard': setState(spokenMatches(outcome.alternatives, word.lemma) ? { kind: 'recognized' } : { kind: 'heard', text: outcome.alternatives[0]! }); break;
      case 'aborted': setState({ kind: 'idle' }); break;
      default: setState({ kind: outcome.kind });
    }
  };
  const stop = () => { attempt.current?.abort(); wordPlayer.hold(false); setState({ kind: 'idle' }); };
  const next = state.kind === 'unavailable' ? () => props.onSkipSpeak() : props.onSeen;
  const tried = state.kind !== 'idle' && state.kind !== 'listening';
  const footer = done ? <TrainingActions primary={{ text: props.last ? t.learn.finish : t.learn.next, disabled: false, onClick: next }} />
    : <>
      {sample.failure && <p role="status" className={styles.footerNote}>{sample.failure === 'offline' ? t.learn.soundOffline : t.learn.soundFailed}</p>}
      <div className={training.actions}>
        {/* Текстом, как «Пропустить» рядом: кнопка-значок панели — квадрат под один значок, подпись в неё не помещается. */}
        {props.sound && word.audioKey !== undefined && tried
          && <TrainingSecondaryAction text={t.learn.speakSample} disabled={false} busy={sample.loading} onClick={() => void sample.play()} />}
        <TrainingSecondaryAction text={t.learn.speakSkip} disabled={false} onClick={() => { stop(); props.onSeen(); }} />
      </div>
    </>;
  const result = state.kind === 'recognized'
    ? <Verdict kind="correct" title={t.learn.speakRecognized} focusRef={verdict}>{' '}<span lang="en">{t.learn.quote(word.lemma)}</span></Verdict>
    : tried && <div ref={verdict} tabIndex={-1} className={styles.heard} role="status">
      {state.kind === 'heard' ? <><p>{t.learn.speakHeard} <span lang="en">{t.learn.quote(state.text)}</span></p><small>{t.learn.speakNote}</small></>
        : <p className={styles.heardNote}>{state.kind === 'silence' ? t.learn.speakSilence : state.kind === 'notStarted' ? t.learn.speakNotStarted
          : state.kind === 'offline' ? t.learn.speakOffline : t.learn.speakOff}</p>}
    </div>;
  const micName = state.kind === 'listening' ? t.learn.micStop : tried ? t.learn.micAgain : t.learn.micSay;
  const micLabel = state.kind === 'listening' ? t.learn.speakListening : tried ? t.learn.speakAgain : t.learn.speakPress;
  // Enter — только «Дальше» после итога: запись включает лишь кнопка микрофона (второй быстрый Enter прошлого шага её
  // не запустит).
  return <StepFrame step={step} header={props.header} notices={props.notices} focus={heading} primary={done ? next : () => undefined} footer={footer}>
    <div className={`${styles.prompt} ${styles.sayPrompt}`}>
      <Task step={step} focus={heading} />
      <p className={styles.promptWord} lang="en">{word.lemma}</p>
      <WordMeta word={word} sound={props.sound ? props.exam : undefined} disabled={state.kind === 'listening'} />
    </div>
    {/* Микрофон стоит на месте и после итога (как в макете W15), но уже не нажимается: запись снова убрала бы «Дальше». */}
    <div className={styles.micWrap}>
      <button type="button" className={styles.mic} data-state={state.kind} aria-label={micName} disabled={done}
        onClick={() => { if (state.kind === 'listening') stop(); else void speak(); }}><MicIcon /></button>
      <span className={styles.micLabel} aria-live="polite">{done ? '' : micLabel}</span>
    </div>
    {result}
    {!done && <button type="button" className={styles.quiet} onClick={() => { stop(); props.onSkipSpeak(); }}><MicOffIcon />{t.learn.speakCant}</button>}
  </StepFrame>;
}
