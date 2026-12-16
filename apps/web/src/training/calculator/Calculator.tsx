import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject, type TransitionEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDownIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import { useShell } from '../../shellContext';
import { Cross, SessionIcon } from '../QuestionContent';
import { calculatorAnswer, pressCalculator, type CalculatorState } from './engine';
import { saveSessionCalculator, sessionCalculator, type Position } from './store';
import styles from './Calculator.module.css';

export function CalculatorButton({ open, onClick, buttonRef }: { open: boolean; onClick: () => void; buttonRef: RefObject<HTMLButtonElement | null> }) {
  const { t } = useI18n();
  return <button ref={buttonRef} type="button" className={styles.headerButton} aria-label={t.training.calculator} aria-expanded={open} aria-haspopup="dialog" onClick={onClick}>
    <SessionIcon><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8 7h8M8 11h1m6 0h1m-8 4h1m6 0h1m-8 3h1m6 0h1" /></SessionIcon>
  </button>;
}

// Раскладка — как у калькулятора на экзамене GRE (ETS), а не как в макете R13 (решение Даши 17.11.2026).
const KEYS = ['MR', 'MC', 'M+', '(', ')', '7', '8', '9', '÷', 'C', '4', '5', '6', '×', 'CE', '1', '2', '3', '−', '√', '±', '0', '.', '+', '='] as const;
const OPERATORS = new Set<string>(['÷', '×', '−', '+', '√', '±', '(', ')']);
const localNumber = (value: string, locale: string) => locale === 'ru' ? value.replaceAll('.', ',') : value;
/** В памяти не ноль — горит «M». Вне компонента: литерал 0n React Compiler не умеет (reactCompiler.test.ts). */
const hasMemory = (state: CalculatorState) => state.memory.n !== 0n;
/** Сдвиг указателя, после которого нажатие на заголовок становится перетаскиванием, пиксели (как TAP_SLOP схемы). */
const DRAG_SLOP = 4;
const gutterOf = (element: Element) => parseFloat(getComputedStyle(element).getPropertyValue('--space-16'));
type Size = { width: number; height: number };
type Side = 'left' | 'right';
const overlaps = (at: Position, size: Size, rect: DOMRect) => at.x < rect.right && at.x + size.width > rect.left && at.y < rect.bottom && at.y + size.height > rect.top;
/** Окно на этом месте легло бы на вопрос, рисунок или текст ([data-calculator-avoid], #141). */
const overContent = (at: Position, size: Size) => [...document.querySelectorAll('main [data-calculator-avoid]')]
  .some((part) => overlaps(at, size, part.getBoundingClientRect()));
/** Размер без transform: во входной анимации окно ещё уменьшено, а место ему нужно полное (offset* округляет до целых). */
function untransformed(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const transform = getComputedStyle(element).transform;
  const matrix = transform === 'none' ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
  return { width: rect.width / matrix.a, height: rect.height / matrix.d };
}

export function Calculator({ sessionId, questionId, open, onClose, onTransfer }: { sessionId: string; questionId: string; open: boolean; onClose: () => void; onTransfer?: (value: string) => void }) {
  const { t, locale } = useI18n();
  const text = t.training;
  const { shell } = useShell();
  // 900 — layout.breakpoint-wide; matchMedia не принимает CSS-переменные.
  const [wide, setWide] = useState(() => matchMedia('(min-width: 900px)').matches);
  const windowMode = shell === 'site' && wide;
  const [stored, setStored] = useState(() => sessionCalculator(sessionId));
  const [dragging, setDragging] = useState(false);
  // Свёрнутая шторка оставляет число и перенос, открывая вопрос на коротком телефоне (решение Даши 13.11.2026).
  const [collapsed, setCollapsed] = useState(false);
  // Новое открытие — с клавишами, а шторка, закрытая свёрнутой, уезжает свёрнутой: сброс — по открытию, во время
  // рендера. Сброс при закрытии разворачивал бы клавиши на ходу внутри уезжающей шторки.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setCollapsed(false);
  }
  const keysId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const fold = useRef<HTMLDivElement>(null);
  const updateCover = useRef<(() => void) | null>(null);
  const drag = useRef<{ pointer: number; offset: Position; start: Position } | null>(null);
  const positionRef = useRef(stored.position);
  // Окно переставил человек (перетаскиванием или кнопкой «к другому краю») — дальше оно само место не выбирает.
  const moved = useRef(stored.moved ?? false);
  const side = useRef<Side | null>(null);
  const reasonId = useId();
  const state = stored.calculator;
  // Ошибка на дисплее — словом ERROR, как на экзамене; что случилось — строкой выше.
  const displayed = state.error ? 'ERROR' : localNumber(state.display, locale) || '0';
  // Живая строка меняется, только когда калькулятор объявляет результат или ошибку (announcement), а не с каждой цифрой.
  // Сверка во время рендера, как у wasOpen выше, — состоянием: ref при отрисовке не пишется и не читается (react.dev, useRef).
  const [announced, setAnnounced] = useState({ id: state.announcement, message: '' });
  if (announced.id !== state.announcement) {
    setAnnounced({ id: state.announcement, message: state.error ? text.calculator_errors[state.error] : `${text.calculator_result}: ${displayed}` });
  }
  const answer = calculatorAnswer(state);
  const reason = state.error ? text.calculator_clear_first : answer === undefined ? text.calculator_empty : undefined;
  const press = (key: string) => setStored((previous) => {
    const next = { ...previous, calculator: pressCalculator(previous.calculator, key) };
    saveSessionCalculator(sessionId, next); return next;
  });
  useEffect(() => {
    const media = matchMedia('(min-width: 900px)');
    const changed = () => setWide(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  /** Место окна — в пределах экрана и над панелью действий; без avoid (перетаскивание) — ровно туда, куда тянут. */
  const placeOf = (desired?: Position, avoid = true): Position => {
    const element = dialog.current!;
    const gutter = gutterOf(element);
    const top = Math.max(gutter, parseFloat(getComputedStyle(element).getPropertyValue('--app-inset-top')) || 0);
    const bounds = untransformed(element);
    const header = document.querySelector('main header')?.getBoundingClientRect();
    // «Проверить» и «Не знаю» не закрываются окном, пока над панелью хватает места.
    const bottom = document.querySelector('footer[data-shell]')?.getBoundingClientRect().top ?? innerHeight;
    const right = Math.min(innerWidth - gutter, header?.right ?? innerWidth - gutter);
    const within = (place: Position): Position => ({ x: Math.max(gutter, Math.min(place.x, innerWidth - bounds.width - gutter)),
      y: Math.max(top, Math.min(place.y, bottom - bounds.height - gutter)) });
    const under = (header?.bottom ?? top) + gutter;
    let place = within(desired ?? { x: right - bounds.width, y: under });
    // Окно, поставленное само, не закрывает вопрос и рисунок (#141). Перетащенное человеком стоит, где его оставили.
    const covers = (at: Position) => !moved.current && overContent(at, bounds);
    const fields = [...document.querySelectorAll('main input')].map((input) => input.getBoundingClientRect());
    const field = fields.length ? fields.reduce((a, b) => new DOMRect(Math.min(a.left, b.left), Math.min(a.top, b.top),
      Math.max(a.right, b.right) - Math.min(a.left, b.left), Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top))) : undefined;
    const hides = (at: Position) => field !== undefined && overlaps(at, bounds, field);
    if (avoid && covers(place)) {
      // Сначала пустая половина рядом с вопросом, на широком экране — место справа от колонки, а если свободного места
      // нет — правый нижний угол над кнопками: условие и рисунок видны, закрыт только правый край нижних вариантов
      // (решение Даши 16.12.2026).
      const edge = innerWidth - gutter - bounds.width;
      place = [{ x: right - bounds.width, y: under }, { x: edge, y: under }].map(within).find((at) => !covers(at) && !hides(at))
        ?? within({ x: edge, y: bottom - gutter - bounds.height });
    }
    if (avoid && field && hides(place)) {
      // Окно не прячет поле ответа (у дроби — оба поля): справа от поля, слева, над ним или под ним — первое место, где
      // окно, поставленное само, ещё и не ложится на вопрос; если такого нет — первое, где поле видно. На окне сайта
      // 900–1230 px у задания с рисунком это слева от поля, на часть рисунка: поле важнее (решение Даши 16.12.2026).
      const beside = [
        ...field.right + gutter + bounds.width <= innerWidth - gutter ? [{ x: field.right + gutter, y: place.y }] : [],
        ...field.left - gutter - bounds.width >= gutter ? [{ x: field.left - gutter - bounds.width, y: place.y }] : [],
        ...field.top - gutter - bounds.height >= top ? [{ x: place.x, y: field.top - gutter - bounds.height }] : [],
        { x: place.x, y: Math.min(bottom - bounds.height - gutter, field.bottom + gutter) },
      ];
      place = beside.find((at) => !covers(at)) ?? beside[0]!;
    }
    return place;
  };
  const moveTo = (desired?: Position, avoid = true) => place(placeOf(desired, avoid));
  /** Поставить окно на уже выбранное место и запомнить его в сессии. */
  const place = ({ x, y }: Position) => {
    const element = dialog.current!;
    const bounds = untransformed(element);
    const position = { x, y };
    element.style.left = `${x}px`; element.style.top = `${y}px`;
    // Окно возникает и уходит от ближайшей к кнопке калькулятора точки своего края: и в углу над кнопками, а не только
    // под самой кнопкой (обзор интерфейса #141).
    const trigger = document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]')?.getBoundingClientRect();
    if (trigger) element.style.transformOrigin = `${Math.max(0, Math.min(bounds.width, trigger.left + trigger.width / 2 - x))}px ${Math.max(0, Math.min(bounds.height, trigger.top + trigger.height / 2 - y))}px`;
    positionRef.current = position;
    const byPerson = moved.current;
    setStored((previous) => {
      if (previous.position?.x === x && previous.position.y === y && (previous.moved ?? false) === byPerson) return previous;
      const next = { ...previous, position, moved: byPerson }; saveSessionCalculator(sessionId, next); return next;
    });
  };
  /** Замена перетаскиванию одним нажатием (WCAG 2.5.7): окно встаёт к другому краю колонки. */
  const swapSide = () => {
    const element = dialog.current!;
    const gutter = gutterOf(element);
    // Место окна — то, что задано в style, без округления offset* и без transform.
    const bounds = { ...untransformed(element), left: parseFloat(element.style.left) || element.offsetLeft, top: parseFloat(element.style.top) || element.offsetTop };
    const header = document.querySelector('main header')?.getBoundingClientRect();
    // Сторона запоминается: обход поля может сдвинуть «левое» окно в правую половину, и по центру его не узнать.
    // После перетаскивания стороны нет — тогда к противоположной половине экрана.
    const next: Side = side.current ? side.current === 'right' ? 'left' : 'right' : bounds.left + bounds.width / 2 < innerWidth / 2 ? 'right' : 'left';
    moved.current = true;
    // К краю колонки, а если там окно легло бы на вопрос, а у края экрана свободно (широкий экран) — к краю экрана.
    const target = (to: Side): Position => {
      const edges = to === 'right' ? [Math.min(innerWidth - gutter, header?.right ?? innerWidth - gutter) - bounds.width, innerWidth - gutter - bounds.width]
        : [header?.left ?? gutter, gutter];
      return { x: edges.find((x) => !overContent({ x, y: bounds.top }, bounds)) ?? edges[0]!, y: bounds.top };
    };
    // Сторона, где окно закрыло бы поле ответа, пропускается: обход поля вернул бы его на прежнее место, и нажатие ничего
    // бы не сделало (#144). Если обе стороны ведут в одно место — третьим идёт место, которое окно выбрало бы само.
    // Сдвиг меньше отступа окна — не перестановка: его не видно. Место считается один раз и ставится без пересчёта.
    const sides: Side[] = [next, next === 'right' ? 'left' : 'right'];
    const tries: { side: Side | null; desired?: Position }[] = [...sides.map((option) => ({ side: option, desired: target(option) })), { side: null }];
    for (const attempt of tries) {
      const at = placeOf(attempt.desired);
      if (Math.hypot(at.x - bounds.left, at.y - bounds.top) < gutter) continue;
      side.current = attempt.side;
      place(at);
      return;
    }
  };
  const layout = useRef(moveTo);
  useLayoutEffect(() => { layout.current = moveTo; });
  // Фокус — только при открытии: переход через 900 px не должен уводить его из поля ответа.
  // Новое открытие — с клавишами и без их движения: шторка, закрытая свёрнутой и открытая снова, пока ещё уезжала,
  // иначе разворачивала бы клавиши на ходу. Переход гасится на одно применение стилей.
  useLayoutEffect(() => {
    const element = fold.current;
    if (!open || !element) return;
    const parts = [element, ...element.children] as HTMLElement[];
    for (const part of parts) part.style.transition = 'none';
    void element.offsetHeight;
    for (const part of parts) part.style.removeProperty('transition');
  }, [open]);
  useLayoutEffect(() => { if (open) dialog.current?.focus({ preventScroll: true }); }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    if (!windowMode) {
      const sheet = dialog.current!;
      sheet.style.removeProperty('left'); sheet.style.removeProperty('top');
      const main = document.querySelector('main');
      if (!main) return;
      // Шторка лежит поверх низа вопроса: внизу прокрутки столько же места, чтобы любую строку можно было поднять над ней.
      // offsetTop не учитывает transform, поэтому въезд шторки снизу не искажает замер.
      // Пока клавиши складываются, запас не пересчитывается каждый кадр (иначе вопрос перекладывается 15 раз за движение):
      // его обновит конец движения.
      const cover = () => {
        if (fold.current?.hasAttribute('data-moving')) return;
        main.style.setProperty('--calculator-cover', `${Math.max(0, main.getBoundingClientRect().bottom - sheet.offsetTop)}px`);
      };
      cover();
      updateCover.current = cover;
      const observer = new ResizeObserver(cover);
      observer.observe(sheet); observer.observe(main);
      return () => { observer.disconnect(); updateCover.current = null; main.style.removeProperty('--calculator-cover'); };
    }
    const fit = () => layout.current(positionRef.current);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(dialog.current!);
    // Панель с «Проверить» растёт (подсказка «Выберите ещё…»): окно над ней поднимается, а не заходит на неё.
    const footer = document.querySelector('footer[data-shell]');
    if (footer) observer.observe(footer);
    window.addEventListener('resize', fit);
    return () => { observer.disconnect(); window.removeEventListener('resize', fit); };
  }, [open, windowMode]);
  useEffect(() => { if (!open) { drag.current = null; setDragging(false); } }, [open]);
  // В «Проверке» окно остаётся открытым при «Дальше»: на новом вопросе оно заново обходит поле ответа и вопрос — кадром
  // позже, когда экран уже вернулся наверх (сессия и пробник сбрасывают прокрутку своим эффектом, после этого); замер
  // при старой прокрутке ставил окно на поле, ушедшее за верхний край (обзор #141).
  useEffect(() => {
    if (!open || !windowMode) return;
    const frame = requestAnimationFrame(() => layout.current(positionRef.current));
    return () => cancelAnimationFrame(frame);
  }, [questionId, open, windowMode]);
  const keysCollapsed = collapsed && !windowMode;
  // Шторку сворачивают ради поля ответа: оно поднимается над ней вместе с движением шторки — сразу к её конечному верху.
  // Свёрнутой она становится не только по кнопке: окно сайта, суженное меньше 900 px, снова шторка, и тоже свёрнутая.
  // Запас прокрутки ещё от развёрнутой шторки (обновится в конце движения), его хватает.
  useLayoutEffect(() => {
    const sheet = dialog.current;
    const main = document.querySelector('main');
    const fields = main ? [...main.querySelectorAll('input')] : [];
    // Закрытая свёрнутой шторка (сброс — только при открытии) вопрос не двигает: её нет на экране.
    if (!open || !keysCollapsed || !sheet || !main || fields.length === 0) return;
    let top = sheet.offsetTop;
    // Клавиши только начали складываться и ещё во всю высоту: конечный верх — без них и промежутка, но не выше потолка
    // (длинная шторка на коротком телефоне упирается в него). Без движения («уменьшить движение») шторка уже свёрнута.
    if (fold.current!.getAnimations().some((animation) => (animation as CSSTransition).transitionProperty === 'grid-template-rows')) {
      const style = getComputedStyle(sheet);
      const content = sheet.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) - fold.current!.offsetHeight - parseFloat(style.rowGap);
      const ceiling = parseFloat(style.maxHeight);
      top = sheet.offsetTop + sheet.offsetHeight - (Number.isFinite(ceiling) ? Math.min(ceiling, content) : content);
    }
    const hidden = Math.max(...fields.map((field) => field.getBoundingClientRect().bottom)) + gutterOf(sheet) - top;
    if (hidden > 0) main.scrollBy({ top: hidden, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [keysCollapsed, open]);
  // Движение клавиш — строки сетки (CSS); data-moving держит обрезку на время движения и откладывает пересчёт запаса.
  const moving = (event: TransitionEvent<HTMLDivElement>, on: boolean) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') return;
    // При быстром развороте отмена прежнего перехода может прийти после старта нового: флаг держится, пока строка едет.
    const running = event.currentTarget.getAnimations().some((animation) => (animation as CSSTransition).transitionProperty === 'grid-template-rows' && animation.playState === 'running');
    if (!on && running) return;
    event.currentTarget.toggleAttribute('data-moving', on);
    if (!on) updateCover.current?.();
  };
  return createPortal(<dialog ref={dialog} open={open} role="dialog" aria-label={text.calculator} tabIndex={-1} className={`${styles.dialog} ${windowMode ? styles.window : ''}`}
    data-calculator data-mode={windowMode ? 'window' : 'sheet'} data-covers-main={windowMode ? undefined : ''}
    onKeyDown={(event) => {
      // Событие не доходит до горячих клавиш сессии, включая буквы вариантов и Enter.
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Enter на кнопке нажимает её саму (перенос, закрыть, клавиша), а не «=».
      if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      else if (/^[0-9.,+−\-*/×÷()=]$/.test(event.key) || ['Enter', 'Backspace', 'Delete'].includes(event.key)) {
        // «=» с клавиатуры — то же, что Enter и кнопка «=» (обзор 10.12.2026).
        event.preventDefault(); press(event.key === 'Enter' ? '=' : event.key === 'Backspace' ? 'CE' : event.key === 'Delete' ? 'C' : event.key);
      }
    }}>
    <div className={styles.heading} data-dragging={dragging} onPointerDown={(event) => {
      if (!windowMode || !event.isPrimary || event.button !== 0 || drag.current || event.target instanceof Element && event.target.closest('button')) return;
      const bounds = dialog.current!.getBoundingClientRect();
      drag.current = { pointer: event.pointerId, offset: { x: event.clientX - bounds.left, y: event.clientY - bounds.top }, start: { x: event.clientX, y: event.clientY } };
      event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
    }} onPointerMove={(event) => {
      const active = drag.current;
      if (active?.pointer !== event.pointerId) return;
      // Рука дрогнула при нажатии на заголовок — это ещё не перетаскивание: окно не двигается и выбирает место само.
      if (!moved.current && Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < DRAG_SLOP) return;
      moved.current = true;
      moveTo({ x: event.clientX - active.offset.x, y: event.clientY - active.offset.y }, false);
    }} onPointerUp={(event) => {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null; side.current = null; setDragging(false); event.currentTarget.releasePointerCapture(event.pointerId);
    }} onLostPointerCapture={() => { drag.current = null; side.current = null; setDragging(false); }}>
      <h2>{text.calculator}{windowMode && <small>{text.calculator_drag}</small>}</h2>
      <div className={styles.headActions}>
        {windowMode ? <button type="button" className={styles.close} aria-label={text.calculator_swap} onClick={swapSide}>
          <SessionIcon><path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" /></SessionIcon></button>
          : <button type="button" className={styles.close} data-collapse aria-controls={keysId} aria-expanded={!keysCollapsed}
            aria-label={keysCollapsed ? text.calculator_expand : text.calculator_collapse} onClick={() => setCollapsed(!collapsed)}><ChevronDownIcon /></button>}
        <button type="button" className={styles.close} aria-label={text.calculator_close} onClick={onClose}><Cross /></button>
      </div>
    </div>
    <div className={styles.display}>
      <div className={styles.expressionLine}>
        {hasMemory(state) && <span className={styles.memory}><span aria-hidden="true">M</span><span className="visually-hidden">{text.calculator_memory}</span></span>}
        <small className={styles.expression} data-error={Boolean(state.error)}><bdi dir="ltr">{state.error ? text.calculator_errors[state.error] : localNumber(state.expression, locale)}</bdi></small>
      </div>
      <span className={styles.result} data-error={Boolean(state.error)} data-testid="calculator-display">{displayed}</span>
    </div>
    <span className="visually-hidden" aria-live="polite" aria-atomic="true">{announced.message}</span>
    {/* Клавиша не забирает фокус по нажатию указателем (Chrome иначе фокусирует кнопку, и Enter повторил бы её вместо «=»);
        фокус уходит в окно, чтобы дальше считать с клавиатуры. С клавиатуры Tab по клавишам и Enter на них работают как обычно. */}
    <div ref={fold} className={styles.fold} data-folded={keysCollapsed || undefined} inert={keysCollapsed} onTransitionRun={(event) => moving(event, true)}
      onTransitionEnd={(event) => moving(event, false)} onTransitionCancel={(event) => moving(event, false)}>
    <div id={keysId} className={styles.keys} data-error={Boolean(state.error)} onMouseDown={(event) => {
      if (!(event.target instanceof Element) || !event.target.closest('button')) return;
      event.preventDefault();
      if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus({ preventScroll: true });
    }}>{KEYS.map((key) => <button key={key} type="button" className={styles.key}
      data-kind={/^[0-9.]$/.test(key) ? 'digit' : key === '=' ? 'equals' : OPERATORS.has(key) ? 'operator' : 'function'} data-clear={key === 'C' || undefined}
      aria-label={key in text.calculator_keys ? text.calculator_keys[key as keyof typeof text.calculator_keys] : key} onClick={() => press(key)}>{key === '.' && locale === 'ru' ? ',' : key}</button>)}</div>
    </div>
    {onTransfer && <><button type="button" className={styles.transfer} disabled={Boolean(reason)} aria-describedby={reason ? reasonId : undefined}
      onClick={() => { if (answer !== undefined && !reason) onTransfer(localNumber(answer, locale)); }}>{text.calculator_transfer}</button>
      {/* Причина — для чтения с экрана: видимая строка появлялась бы и пропадала, сдвигая клавиши под пальцем. */}
      <span className="visually-hidden" id={reasonId}>{reason}</span></>}
  </dialog>, document.body);
}
