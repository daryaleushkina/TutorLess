import { createElement, useMemo, type CSSProperties, type ReactNode } from 'react';
import { dictionaries } from '../i18n/dict';
import type { Locale } from '../i18n/locale';
import { RichText } from '../training/QuestionContent';
import { parseDiagram, type DiagramClass, type DiagramNode } from './diagramTree';
import styles from './Theory.module.css';
import { useOverflow } from './useOverflow';

/** Классы схемы из договора → классы темы приложения: цвета и толщины задаёт Theory.module.css, а не разметка. */
const CLASS_NAMES: Record<DiagramClass, string | undefined> = {
  line: styles.dLine, thin: styles.dThin, dashed: styles.dDashed, bold: styles.dBold, accent: styles.dAccent,
  area: styles.dArea, 'area-accent': styles.dAreaAccent, point: styles.dPoint, label: styles.dLabel,
  'label-small': styles.dLabelSmall, 'label-accent': styles.dLabelAccent, muted: styles.dMuted,
};

function draw(node: DiagramNode, key: number): ReactNode {
  if (typeof node === 'string') return node;
  const className = node.classes.map((name) => CLASS_NAMES[name]).filter(Boolean).join(' ') || undefined;
  // Только проверенные атрибуты из белого списка (diagram.ts) под их именами React — разметку не вставляем.
  return createElement(node.tag, { key, className, ...node.attributes }, ...node.children.map(draw));
}

/**
 * Схема статьи (TheoryBlock diagram): дерево из разбора, а не вставленная разметка. Для диктора — одна картинка с
 * полным словесным описанием (alt); подписи внутри схемы диктор не читает по одной. Ширина — по колонке, но не
 * мельче 80 % и не крупнее 115 % задуманного размера: мельче подписи не читаются, тогда схема листается в рамке.
 * Нарисовать нечего (разметка не разобралась) — вместо схемы её описание словами.
 */
export function DiagramFigure({ svg, alt, caption, language }: { svg: string; alt: string; caption: string | undefined; language: Locale }) {
  const diagram = useMemo(() => parseDiagram(svg), [svg]);
  const [frame, overflow] = useOverflow<HTMLDivElement>();
  const size = diagram && { '--diagram-width': `${diagram.width}px` } as CSSProperties;
  return <figure className={styles.diagram}>
    {diagram ? <div ref={frame} className={styles.diagramFrame} tabIndex={overflow ? 0 : undefined} role={overflow ? 'region' : undefined} aria-label={overflow ? dictionaries[language].theory.diagramScroll : undefined}>
      <svg viewBox={`0 0 ${diagram.width} ${diagram.height}`} role="img" aria-label={alt} className={styles.diagramSvg} style={size || undefined}>
        {diagram.children.map(draw)}
      </svg>
    </div> : <div ref={frame} className={styles.diagramFailed}><p>{dictionaries[language].theory.diagramFailed}</p><p>{alt}</p></div>}
    {caption && <figcaption className={styles.caption}><RichText text={caption} language={language} /></figcaption>}
  </figure>;
}
