import { Fragment, type ReactNode } from 'react';
import { numberText, parseMath, segments, treePlain, treeSpeech, type MathNode, type SpeechLanguage } from './math';
import styles from './Math.module.css';

const BINARY = new Set(['+', '−', '×', '÷', '·', '±', '=', '≠', '<', '>', '≤', '≥', '≈', '≅', '∼', '∥', '⊥']);
const POSTFIX = new Set([')', ']', '}', '!', '%', '°', '′']);
const GREEK = new Set(['π', 'θ', 'α', 'β']);

// breaks — можно ли переносить после знака: только в верхней строке длинной формулы.
function row(items: MathNode[], breaks = false): ReactNode {
  return items.map((item, index) => {
    const prev = items[index - 1];
    if (item.k === 'op') {
      const unary = (item.t === '+' || item.t === '−') && (!prev || (prev.k === 'op' && !POSTFIX.has(prev.t)));
      // Перенос — только после знака операции или запятой: дробь, корень и степень не рвутся.
      if (BINARY.has(item.t) && !unary) return <Fragment key={index}><span className={styles.bin}>{item.t}</span>{breaks && <wbr />}</Fragment>;
      if (item.t === ',') return <Fragment key={index}><span className={styles.comma}>,</span>{breaks && <wbr />}</Fragment>;
    }
    return <Fragment key={index}>{node(item)}</Fragment>;
  });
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
function scripted(base: MathNode, scripts: ReactNode): ReactNode {
  if (base.k === 'row' && (base.c.length > 1 || SCRIPTS.has(base.c[0]!.k))) {
    return <>({row(base.c, true)}<span className={styles.scripted}>){scripts}</span></>;
  }
  // Длинное число в основании может переноситься внутри себя; последняя цифра держится с показателем.
  const leaf = base.k === 'row' && base.c.length === 1 ? base.c[0]! : base;
  const digits = leaf.k === 'num' ? numberText(leaf.t) : '';
  if (digits.length > 1) return <>{digits.slice(0, -1)}<span className={styles.scripted}>{digits.slice(-1)}{scripts}</span></>;
  return <span className={styles.scripted}>{node(base)}{scripts}</span>;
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
    case 'sup': return scripted(item.c[0]!, <span className={styles.sup}>{row(children(item.c[1]!))}</span>);
    case 'sub': return scripted(item.c[0]!, <span className={styles.sub}>{row(children(item.c[1]!))}</span>);
    case 'subsup': return scripted(item.c[0]!, <span className={styles.scripts}><span>{row(children(item.c[2]!))}</span><span>{row(children(item.c[1]!))}</span></span>);
    case 'over': return <span className={styles.over}>{row(children(item.c[0]!), true)}</span>;
    case 'abs': return <span className={styles.abs}>{row(children(item.c[0]!), true)}</span>;
  }
}

// Короткая формула («AB = 1») переезжает на новую строку целиком: «AB =» в конце строки и «1» в начале следующей
// читаются хуже. Рвётся она, только если не помещается и в целую строку (узкая ячейка величины QC). Длинная
// переносится после знака операции прямо в тексте.
const WHOLE_UP_TO = 16;

function top(tree: MathNode, breaks: boolean): ReactNode { return tree.k === 'row' ? row(tree.c, breaks) : node(tree); }

/** Одна формула: вид — для глаз, озвучка словами — для чтения экрана (#23). */
export function Formula({ source, lang }: { source: string; lang: SpeechLanguage }) {
  const tree = parseMath(source);
  const whole = treePlain(tree).length <= WHOLE_UP_TO;
  return <span className={styles.math} role="math" aria-label={treeSpeech(tree, lang)} data-whole={whole || undefined}>
    <span aria-hidden="true">{top(tree, true)}</span>
  </span>;
}

/**
 * Текст поля с формулами \( … \). Битая разметка (сервер её не пропускает, но на устройстве может лежать старая
 * копия) показывается как есть: человек увидит запись, а не пустое место.
 */
export function TextWithMath({ text, lang }: { text: string; lang: SpeechLanguage }) {
  let parts: ReturnType<typeof segments>;
  try { parts = segments(text); } catch { return <>{text}</>; }
  return <>{parts.map((part, index) => 'math' in part ? <Formula key={index} source={part.math} lang={lang} /> : <Fragment key={index}>{part.text}</Fragment>)}</>;
}
