import { getProgressCalendar, type Exam, type ProgressCalendar } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import { useOnline } from '../../useOnline';
import styles from '../screens.module.css';
import { monthBounds, monthGrid, monthTitle, practiceDates, shiftMonth, weekdays } from './progress';
import { isOffline } from '../../offline';
import { isRetrying, useHeldError } from '../../heldError';
import { RetryButton } from '../../components/RetryButton';

export const calendarKey = (owner: string, exam: Exam, month: string) => ['progress-calendar', owner, exam, month] as const;

/**
 * Календарь месяца: текущий приходит с экраном (current), прошлые — по стрелке назад до месяца первого ответа.
 * Сетка строится по месяцу сразу, дни с занятиями отмечаются, когда пришёл ответ: заголовок и стрелки не ждут сеть.
 */
export function MonthCalendar({ owner, exam, tz, today, current }: { owner: string; exam: Exam; tz: string; today: Date; current: ProgressCalendar }) {
  const { t, locale } = useI18n();
  const online = useOnline();
  const heading = useId();
  const [month, setMonth] = useState(current.month);
  const [moved, setMoved] = useState(false);
  // Отказ месяца держится до ответа перезапроса (#110): строка с повтором не мигает загрузкой.
  const other = useHeldError(useQuery({ queryKey: calendarKey(owner, exam, month), queryFn: ({ signal }) => getProgressCalendar({ exam, tz, month }, { signal }), enabled: month !== current.month }));
  const data = month === current.month ? current : other.data;
  // Месяц первого ответа не меняется от запроса к запросу; свежий ответ главнее, если человек только что начал.
  const bounds = monthBounds(month, current.month, other.data?.firstMonth ?? current.firstMonth);
  const offline = !data && isOffline(online, other);
  const failed = !data && !offline && other.isError;
  const title = monthTitle(month, current.month, locale);
  const summary = data && data.days.length > 0 ? [t.home.days(data.days.length), ...(data.minutes > 0 ? [t.home.duration(data.minutes)] : [])].join(' · ') : '';
  const go = (step: number, allowed: boolean) => { if (allowed) { setMonth(shiftMonth(month, step)); setMoved(true); } };
  const names = weekdays(locale);
  return <section className={styles.progressCard} aria-labelledby={heading}>
    <div className={styles.progressCalendarHead}>
      <div><h2 id={heading}>{title}</h2><small>{summary}</small></div>
      <button type="button" className={styles.progressMonthButton} aria-disabled={!bounds.previous} onClick={() => go(-1, bounds.previous)}
        aria-label={t.progress.previousMonth(monthTitle(shiftMonth(month, -1), current.month, locale))}><ChevronLeftIcon /></button>
      <button type="button" className={styles.progressMonthButton} aria-disabled={!bounds.next} onClick={() => go(1, bounds.next)}
        aria-label={t.progress.nextMonth(monthTitle(shiftMonth(month, 1), current.month, locale))}><ChevronRightIcon /></button>
    </div>
    {/* Подпись оттенков (решение Даши 06.12.2026) — под итогом месяца, как подпись линий у графика точности: место не
        зависит от числа недель. Для глаз: диктор слышит оттенок у каждого дня полной фразой (levels). */}
    <ul className={styles.progressLegend} aria-hidden="true">{t.progress.legend.map((label, index) => <li key={label}>
      <span className={styles.progressDay} data-level={index + 1} />{label}</li>)}</ul>
    {/* Смена месяца объявляется одной фразой; первый показ экрана — нет: заголовок и так прочитан. */}
    <p className="visually-hidden" role="status">{moved && data ? [title, summary || t.progress.noPracticeDays].join(': ') : ''}</p>
    <table className={styles.progressMonth} aria-busy={!data && !offline && !failed}>
      <caption className="visually-hidden">{data ? data.days.length ? t.progress.practiceDays(practiceDates(month, data.days.map((entry) => entry.day), locale)) : t.progress.noPracticeDays : title}</caption>
      <thead><tr>{names.map((name) => <th key={name.long} scope="col"><span aria-hidden="true">{name.short}</span><span className="visually-hidden">{name.long}</span></th>)}</tr></thead>
      <tbody>{monthGrid(month, data?.days ?? [], today).map((week, index) => <tr key={`${month}-${index}`}>
        {week.map((day, weekday) => day ? <td key={day.day} aria-current={day.today ? 'date' : undefined}>
          <span className={styles.progressDay} data-level={day.level || undefined} data-future={day.future || undefined}>
            <span className="visually-hidden">{day.level ? `${day.day}, ${t.progress.practiced}, ${t.progress.levels[day.level - 1]}` : day.day}</span>
          </span>
        </td> : <td key={`empty-${weekday}`}><span className={styles.progressDay} data-blank /></td>)}
      </tr>)}</tbody>
    </table>
    {(offline || failed) && <p className={styles.progressInline} role="status">{offline ? t.progress.monthOffline : t.progress.monthFailed}
      {failed && <RetryButton retrying={isRetrying(other)} onRetry={() => void other.refetch()} />}</p>}
  </section>;
}
