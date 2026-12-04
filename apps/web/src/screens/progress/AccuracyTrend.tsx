import type { ProgressSection } from '@greprep/api-client';
import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/i18n';
import styles from '../screens.module.css';
import { hasTrend, sectionNameLang, sectionTicks, trendLayout, weekDate, weekPoints } from './progress';

/**
 * Точность по восьми неделям (нарастающий итог). Рисунок — для глаз (aria-hidden): линии различаются цветом, рисунком
 * и маркером, легенда — значки у чисел над графиком. Диктору — таблица тех же значений.
 */
export function AccuracyTrend({ sections }: { sections: readonly ProgressSection[] }) {
  const { t, locale } = useI18n();
  const plot = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const visible = hasTrend(sections);
  useLayoutEffect(() => {
    const element = plot.current;
    if (!element) return;
    // Размер из CSS (токены, «Крупнее», ширина колонки): геометрия пересчитывается только при его смене.
    const measure = () => setSize((previous) => previous.width === element.clientWidth && previous.height === element.clientHeight
      ? previous : { width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);
  if (!visible) return null;
  const layout = trendLayout(sections, size.width, size.height);
  const weeks = sections[0]!.weeks;
  return <figure className={styles.progressTrend}>
    <div className={styles.progressAxis} aria-hidden="true">{sectionTicks(sections).map((tick) => <span key={tick}>{t.progress.percent(tick)}</span>)}</div>
    <div ref={plot} className={styles.progressPlot} aria-hidden="true">
      {layout && <>
        <svg width={size.width} height={size.height} focusable="false">
          {layout.ticks.map((tick) => <line key={tick.value} x1={0} x2={size.width} y1={tick.y} y2={tick.y} />)}
          {layout.series.map((series, index) => <g key={series.section} data-section={series.section} data-series={index}>
            {series.paths.map((path) => <path key={path} d={path} />)}
          </g>)}
        </svg>
        {layout.series.map((series, index) => <div key={series.section} data-section={series.section}>
          {[...series.markers.filter((marker) => marker !== series.last), ...(series.last ? [series.last] : [])].map((marker) =>
            <span key={`${marker.x}:${marker.y}`} className={styles.progressMarker} data-series={index} style={{ left: marker.x, top: marker.y }} />)}
        </div>)}
      </>}
    </div>
    <div className={styles.progressWeeks} aria-hidden="true"><span>{weekDate(weeks[0]!.start, locale)}</span><span>{weekDate(weeks.at(-1)!.start, locale)}</span></div>
    <table className="visually-hidden">
      <caption>{t.progress.trendCaption}</caption>
      <thead><tr><th scope="col">{t.progress.trendWeek}</th>{sections.map((section) => <th key={section.section} scope="col" lang={sectionNameLang(section.section)}>{t.sections[section.section]}</th>)}</tr></thead>
      <tbody>{weeks.map((week, index) => <tr key={week.start}>
        <th scope="row">{weekDate(week.start, locale)}</th>
        {sections.map((section) => {
          const value = weekPoints(section.weeks)[index];
          return <td key={section.section}>{value === null || value === undefined ? t.progress.noAnswers : t.progress.percent(value)}</td>;
        })}
      </tr>)}</tbody>
    </table>
  </figure>;
}
