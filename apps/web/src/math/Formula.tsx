import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { numberText, parseMath, segments, treePlain, treeSpeech, type MathNode, type SpeechLanguage } from './math';
import { noBreakBeforeDash } from './dash';
import styles from './Math.module.css';

const BINARY = new Set(['+', '−', '×', '÷', '·', '±', '=', '≠', '<', '>', '≤', '≥', '≈', '≅', '∼', '∥', '⊥']);
const POSTFIX = new Set([')', ']', '}', '!', '%', '°', '′']);
const GREEK = new Set(['π', 'θ', 'α', 'β']);

// breaks — можно ли переносить после знака: только в верхней строке длинной формулы.
function row(items: MathNode[], breaks = false): ReactNode {
  const out: ReactNode[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    const prev = items[index - 1];
    if (item.k === 'op') {
      // Скобки вокруг дроби — во всю её высоту (#54); вокруг строки текста остаются знаками шрифта.
      const end = CLOSING.has(item.t) ? closingIndex(items, index) : undefined;
      if (end !== undefined && items.slice(index + 1, end).some(tall)) {
        const fence = <Fence open={item.t} close={CLOSING.get(item.t)!} body={row(items.slice(index + 1, end), true)} />;
        const last = items[end]!;
        out.push(<Fragment key={index}>{last.k === 'op' ? fence : scriptedBox(last, fence, false, true)}</Fragment>);
        index = end;
        continue;
      }
      const unary = (item.t === '+' || item.t === '−') && (!prev || (prev.k === 'op' && !POSTFIX.has(prev.t)));
      // Перенос — только после знака операции или запятой: дробь, корень и степень не рвутся.
      if (BINARY.has(item.t) && !unary) { out.push(<Fragment key={index}><span className={styles.bin}>{item.t}</span>{breaks && <wbr />}</Fragment>); continue; }
      if (item.t === ',') { out.push(<Fragment key={index}><span className={styles.comma}>,</span>{breaks && <wbr />}</Fragment>); continue; }
    }
    out.push(<Fragment key={index}>{node(item)}</Fragment>);
  }
  return out;
}

const CLOSING = new Map([['(', ')'], ['[', ']']]);

/** Знак, которым кончается член строки: сама скобка или скобка-основание степени — «\right)^3». */
function closingSign(item: MathNode): string | undefined {
  if (item.k === 'op') return item.t;
  if (!SCRIPTS.has(item.k)) return undefined;
  const base = (item as Extract<MathNode, { c: MathNode[] }>).c[0]!;
  const leaf = base.k === 'row' && base.c.length === 1 ? base.c[0]! : base;
  return leaf.k === 'op' ? leaf.t : undefined;
}

const CLOSERS = new Set(CLOSING.values());

/**
 * Парная закрывающая скобка той же строки; нет пары — undefined, и скобки остаются знаками шрифта. Скобки разного
 * вида считаются вместе: у полуоткрытых промежутков «(½, 1] или [2, 3)» первая «(» не пара последней «)».
 */
function closingIndex(items: MathNode[], start: number): number | undefined {
  const open: string[] = [];
  for (let index = start; index < items.length; index++) {
    const item = items[index]!;
    const sign = closingSign(item);
    if (item.k === 'op' && CLOSING.has(item.t)) open.push(item.t);
    else if (sign !== undefined && CLOSERS.has(sign)) {
      if (CLOSING.get(open.pop()!) !== sign) return undefined;
      if (open.length === 0) return index;
    }
  }
  return undefined;
}

/**
 * Высокое — дробь где угодно, кроме показателей и индексов: под корнем, в модуле, в основании степени. Дробь в
 * показателе группу снаружи не растягивает; внутри самого показателя скобки вокруг неё растягиваются — в его кегле.
 */
function tall(item: MathNode): boolean {
  switch (item.k) {
    case 'frac': return true;
    case 'row': case 'sqrt': case 'abs': case 'over': return item.c.some(tall);
    case 'root': return tall(item.c[1]!);
    case 'sup': case 'sub': case 'subsup': return tall(item.c[0]!);
    default: return false;
  }
}

// Скобка — SVG, растянутый на высоту содержимого, как знак корня; толщина штриха — по ширине, концы тоньше середины.
const BRACKETS: Record<string, string> = {
  '(': 'M9.2 0.6C2.4 8.4 2.4 31.6 9.2 39.4L9.8 38.9C5.6 31 5.6 9 9.8 1.1Z',
  ')': 'M0.8 0.6C7.6 8.4 7.6 31.6 0.8 39.4L0.2 38.9C4.4 31 4.4 9 0.2 1.1Z',
  '[': 'M8.6 0.4H3.2V39.6H8.6V38.5H5.4V1.5H8.6Z',
  ']': 'M1.4 0.4H6.8V39.6H1.4V38.5H4.6V1.5H1.4Z',
};

function Bracket({ sign }: { sign: string }) {
  return <svg className={styles.bracket} data-bracket={sign} viewBox="0 0 10 40" preserveAspectRatio="none" aria-hidden="true"><path d={BRACKETS[sign]} fill="currentColor" /></svg>;
}

function Fence({ open, close, body }: { open: string; close: string; body: ReactNode }) {
  return <span className={styles.fence}><Bracket sign={open} /><span className={styles.fenced}>{body}</span><Bracket sign={close} /></span>;
}

function children(item: MathNode): MathNode[] { return item.k === 'row' ? item.c : [item]; }

function Radical({ body }: { body: ReactNode }) {
  // Знак корня растягивается на высоту выражения: под ним бывает дробь.
  return <span className={styles.radical}>
    <svg className={styles.radicalSign} viewBox="0 0 10 20" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0.5 11.5 L2.6 10.4 L5 18.6 L9.6 0.6 L10 0.6" fill="none" stroke="currentColor" strokeWidth="1.1" vectorEffect="non-scaling-stroke" />
    </svg>
    <span className={styles.radicand}>{body}</span>
  </span>;
}

// Основание из нескольких членов ({x+1}^2) или со своим индексом ({x^2}^3) — в скобках: иначе x²³ читается как
// степень 23. Дробь и корень видны целиком и без скобок. Основание и показатель не разрываются переносом; у
// составного основания перенос возможен внутри скобок, а «)²» держится вместе — так оно помещается в узкую ячейку.
const SCRIPTS = new Set(['sup', 'sub', 'subsup']);
// Основание-рамка (дробь, корень, модуль, черта, растянутые скобки): степень ставится от его верха, а не от строки, —
// иначе над дробью она висит ниже числителя (#54). Как на Android и Apple: показатель выступает над основанием
// чуть меньше чем наполовину. Индекс у такого основания — как прежде, от строки.
const BOXES = new Set(['frac', 'sqrt', 'root', 'abs', 'over']);
function scriptedBox(item: MathNode, base: ReactNode, middle: boolean, tallBase: boolean): ReactNode {
  const scripts = scriptsOf(item);
  const c = (item as Extract<MathNode, { c: MathNode[] }>).c;
  // Степень — и одна, и в паре с индексом (\left(\frac12\right)_n^2, #63): от верха основания, индекс — у его низа,
  // как на Android и Apple. Пара — только у высокого основания (дробь, скобки с дробью): у рамки в одну строку (|x|,
  // \sqrt{x}) столбец во всю её высоту поднял бы индекс к строке. Показатель-дробь ((8/27)^{2/3}) — как над буквой, от строки (.sup:has(.frac)): от верха
  // основания он висел бы до базовой линии и читался произведением. Его низ — над серединой строчных. Индекс один —
  // как прежде, от строки.
  const power = item.k === 'sup' ? c[1] : item.k === 'subsup' && tallBase ? c[2] : undefined;
  if (power === undefined || tall(power)) return <span className={styles.scripted}>{base}{scripts}</span>;
  return <span className={middle ? `${styles.tall} ${styles.tallMiddle}` : styles.tall}>{base}{scripts}</span>;
}

function scripted(item: MathNode): ReactNode {
  const base = (item as Extract<MathNode, { c: MathNode[] }>).c[0]!;
  const scripts = scriptsOf(item);
  if (base.k === 'row' && (base.c.length > 1 || SCRIPTS.has(base.c[0]!.k))) {
    if (tall(base)) return scriptedBox(item, <Fence open="(" close=")" body={row(base.c, true)} />, false, true);
    return <>({row(base.c, true)}<span className={styles.scripted}>){scripts}</span></>;
  }
  // Длинное число в основании может переноситься внутри себя; последняя цифра держится с показателем.
  const leaf = base.k === 'row' && base.c.length === 1 ? base.c[0]! : base;
  if (BOXES.has(leaf.k)) return scriptedBox(item, node(leaf), leaf.k === 'frac', tall(leaf));
  const digits = leaf.k === 'num' ? numberText(leaf.t) : '';
  if (digits.length > 1) return <>{digits.slice(0, -1)}<span className={styles.scripted}>{digits.slice(-1)}{scripts}</span></>;
  return <span className={styles.scripted}>{node(base)}{scripts}</span>;
}

function scriptsOf(item: MathNode): ReactNode {
  const c = (item as Extract<MathNode, { c: MathNode[] }>).c;
  if (item.k === 'sup') return <span className={styles.sup}>{row(children(c[1]!))}</span>;
  if (item.k === 'sub') return <span className={styles.sub}>{row(children(c[1]!))}</span>;
  return <span className={styles.scripts}><span>{row(children(c[2]!))}</span><span>{row(children(c[1]!))}</span></span>;
}

function node(item: MathNode): ReactNode {
  switch (item.k) {
    case 'num': return numberText(item.t);
    case 'id': return GREEK.has(item.t) ? <span className={styles.upright}>{item.t}</span> : <span className={styles.id}>{item.t}</span>;
    case 'op': return item.t;
    case 'text': return <span className={styles.text}>{item.t}</span>;
    case 'row': return row(item.c);
    // Внутри дроби и корня переносы срабатывают, только когда сама конструкция упёрлась в ширину строки.
    case 'frac': return <span className={styles.frac}><span className={styles.fracNum}>{row(children(item.c[0]!), true)}</span><span className={styles.fracDen}>{row(children(item.c[1]!), true)}</span></span>;
    case 'sqrt': return <Radical body={row(children(item.c[0]!), true)} />;
    // Показатель и знак корня — одно целое: при переносе показатель не остаётся на строке один.
    case 'root': return <span className={styles.root}><span className={styles.rootIndex}>{row(children(item.c[0]!))}</span><Radical body={row(children(item.c[1]!), true)} /></span>;
    // Основание и его показатели — одно целое при переносе строки.
    case 'sup': case 'sub': case 'subsup': return scripted(item);
    case 'over': return <span className={styles.over}>{row(children(item.c[0]!), true)}</span>;
    case 'abs': return <span className={styles.abs}>{row(children(item.c[0]!), true)}</span>;
  }
}

// Короткая формула («AB = 1») переезжает на новую строку целиком: «AB =» в конце строки и «1» в начале следующей
// читаются хуже. Рвётся она, только если не помещается и в целую строку (узкая ячейка величины QC). Длинная
// переносится после знака операции прямо в тексте.
const WHOLE_UP_TO = 16;

function top(tree: MathNode, breaks: boolean): ReactNode { return tree.k === 'row' ? row(tree.c, breaks) : node(tree); }

/** Ближайший предок-блок: его ширина — ширина строки, в которую встаёт формула. */
function lineBox(element: HTMLElement): HTMLElement {
  let box = element.parentElement;
  while (box && box.parentElement && /^(inline|contents)$/.test(getComputedStyle(box).display)) box = box.parentElement;
  return box ?? element;
}

/**
 * Формула, которой не хватает ширины строки, уменьшается до неё (#64, решение Даши 07.12.2026), как на Android и
 * Apple: показатель и индекс не рвутся («(n+1)» под основанием читалось бы как другая формула), поэтому длинный
 * показатель в узкой ячейке QC при «Крупнее» уходил за её край. Обычная формула переносится после знаков и не
 * уменьшается. Пересчёт — при смене ширины строки и после загрузки шрифтов.
 */
function useFitToLine(source: string) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const math = ref.current;
    if (!math) return;
    const box = lineBox(math);
    const fit = () => {
      math.style.removeProperty('--math-fit');
      // Скрытый блок (display: none) — без ширины: мерить нечего, пересчёт будет, когда блок покажут.
      if (box.getBoundingClientRect().width === 0) return;
      const style = getComputedStyle(box);
      const limit = box.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
      // Перенос после знаков меняется вместе с кеглем: два уточнения хватает, чтобы встать в строку.
      let scale = 1;
      for (let pass = 0; pass < 3; pass++) {
        const right = Math.max(...[...math.querySelectorAll('*')].map((element) => element.getBoundingClientRect().right));
        if (right <= limit + 0.5) return;
        const left = math.getBoundingClientRect().left;
        scale *= Math.max(0.1, (limit - left) / (right - left));
        math.style.setProperty('--math-fit', String(scale));
      }
    };
    fit();
    // Пересчёт — при смене ширины строки или её кегля (текст задания после ответа мельче, ширина та же). По высоте нельзя:
    // её меняет само уменьшение. Сам пересчёт — в следующем кадре, а не внутри уведомления ResizeObserver: иначе
    // изменение наблюдаемого блока дало бы ошибку цикла наблюдателя, а её ловит общий перехватчик ошибок.
    // Ширина блока строки может зависеть от самой формулы (текст варианта — элемент flex-ряда с min-width: 0): после
    // уменьшения он сжимается вместе с ней и при расширении колонки может не измениться. Поэтому следим и за родителем.
    const outer = box.parentElement ?? box;
    const measure = () => `${box.getBoundingClientRect().width}/${outer.getBoundingClientRect().width}/${getComputedStyle(box).fontSize}`;
    let seen = measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = measure();
        if (next !== seen) { seen = next; fit(); }
      });
    });
    observer.observe(box);
    if (outer !== box) observer.observe(outer);
    let alive = true;
    void document.fonts?.ready.then(() => { if (alive) { fit(); seen = measure(); } });
    return () => { alive = false; cancelAnimationFrame(frame); observer.disconnect(); };
  }, [source]);
  return ref;
}

/** Одна формула: вид — для глаз, озвучка словами — для чтения экрана (#23). */
export function Formula({ source, lang }: { source: string; lang: SpeechLanguage }) {
  const tree = parseMath(source);
  const whole = treePlain(tree).length <= WHOLE_UP_TO;
  const ref = useFitToLine(source);
  return <span ref={ref} className={styles.math} role="math" aria-label={treeSpeech(tree, lang)} data-whole={whole || undefined}>
    <span aria-hidden="true">{top(tree, true)}</span>
  </span>;
}

/**
 * Текст поля с формулами \( … \). Битая разметка (сервер её не пропускает, но на устройстве может лежать старая
 * копия) показывается как есть: человек увидит запись, а не пустое место.
 */
export function TextWithMath({ text, lang }: { text: string; lang: SpeechLanguage }) {
  let parts: ReturnType<typeof segments>;
  // Тире не уходит в начало строки (обзор интерфейса #142): пробел перед ним неразрывный, формулы не трогаются.
  try { parts = segments(text); } catch { return <>{noBreakBeforeDash(text)}</>; }
  return <>{parts.map((part, index) => 'math' in part ? <Formula key={index} source={part.math} lang={lang} /> : <Fragment key={index}>{noBreakBeforeDash(part.text)}</Fragment>)}</>;
}
