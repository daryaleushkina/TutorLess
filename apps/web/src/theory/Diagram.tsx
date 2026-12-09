import { createElement, useContext, useMemo, type CSSProperties, type ReactNode } from 'react';
import { ExpandIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import type { Locale } from '../i18n/locale';
import { RichText } from '../training/QuestionContent';
import { parseDiagram, type Diagram, type DiagramClass, type DiagramNode } from './diagramTree';
import { OpenDiagramContext } from './diagramContext';
import styles from './Theory.module.css';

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

/** Сама схема: svg из разобранного дерева, для диктора — одна картинка с описанием. Её же рисует просмотр во весь экран. */
export function DiagramArt({ diagram, alt }: { diagram: Diagram; alt: string }) {
  const size = { '--diagram-width': `${diagram.width}px` } as CSSProperties;
  return <svg viewBox={`0 0 ${diagram.width} ${diagram.height}`} role="img" aria-label={alt} className={styles.diagramSvg} style={size}>
    {diagram.children.map(draw)}
  </svg>;
}

/**
 * Схема статьи (TheoryBlock diagram): дерево из разбора, а не вставленная разметка. Для диктора — одна картинка с
 * полным словесным описанием (alt); подписи внутри схемы диктор не читает по одной. Ширина — по колонке, без
 * горизонтальной прокрутки (решение Даши 07.12.2026: схемы рисуются под телефон, viewBox не шире 360), и не крупнее
 * 115 % задуманного размера, чтобы на широком экране схема не становилась плакатом: крупно её смотрят во весь экран —
 * нажатием на схему (кнопка поверх неё со значком в углу; на странице теории, OpenDiagramContext). Нарисовать нечего
 * (разметка не разобралась) — вместо схемы её описание словами.
 */
export function DiagramFigure({ svg, alt, caption, language }: { svg: string; alt: string; caption: string | undefined; language: Locale }) {
  const diagram = useMemo(() => parseDiagram(svg), [svg]);
  const open = useContext(OpenDiagramContext);
  const text = dictionaries[language].theory;
  return <figure className={styles.diagram}>
    {diagram ? <DiagramArt diagram={diagram} alt={alt} />
      : <div className={styles.diagramFailed}><p>{text.diagramFailed}</p><p>{alt}</p></div>}
    {caption && <figcaption className={styles.caption}><RichText text={caption} language={language} /></figcaption>}
    {diagram && open && <button type="button" className={styles.diagramOpen} aria-label={text.diagramOpen} aria-haspopup="dialog"
      onClick={(event) => open({ diagram, alt, caption, language }, event.currentTarget)}><ExpandIcon /></button>}
  </figure>;
}
