// «Прогресс» (G1): расчёты и подписи без React — их проверяют модульные тесты (progress.test.ts).
import type { CalendarDay, ProgressSection, ProgressWeek, Section, TrainingHistoryItem, TrainingOptions } from '@greprep/api-client';
import type { Dict } from '../../i18n/dict';
import type { Locale } from '../../i18n/locale';
import { startableTypes, TYPE_LABELS } from '../../training/builder';
import { TrainingRules } from '../../training/rules';
import { accuracyPercent } from '../home/home';

/**
 * Названия разделов экзамена — английские и в русском интерфейсе, как training/sectionLang. Своя копия: пакет разделов
 * не должен тянуть модуль из пакета тренировки — общий кусок загрузился бы отдельно и мог отравить повтор import()
 * без сети (sections.build.test.ts).
 */
export function sectionNameLang(section: Section): 'en' | undefined {
  return section !== 'words' && section !== 'essay' ? 'en' : undefined;
}

/** Разделы, где есть ответы: остальные на экране не показываются (решение Даши 04.12.2026). */
export function answeredSections(sections: readonly ProgressSection[]): ProgressSection[] {
  return sections.filter((section) => section.total > 0);
}

/**
 * «+N % за 2 недели» — насколько сдвинулось то же число, что на главной: разность округлённых точностей сейчас и
 * на «сейчас − 14 дней». Тогда ответов не было — изменения нет, а не «+68 %».
 */
export function sectionDelta(section: Pick<ProgressSection, 'correct' | 'total' | 'before'>): number | null {
  const now = accuracyPercent(section.correct, section.total);
  const before = accuracyPercent(section.before.correct, section.before.total);
  return now === null || before === null ? null : now - before;
}

/** Точка недели — точность за всё время на её конец; неделя без ответов — разрыв линии, а не ноль. */
export function weekPoints(weeks: readonly ProgressWeek[]): (number | null)[] {
  return weeks.map((week) => accuracyPercent(week.correct, week.total));
}

/**
 * Деления оси: самый мелкий шаг из 10, 20, 25, 50, при котором делений не больше пяти; минимум три, внутри 0–100.
 * Шкала берётся по данным, а не 0–100: иначе рост с 58 до 68 % был бы почти плоской линией.
 */
export function trendTicks(values: readonly number[]): number[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  for (const step of [10, 20, 25, 50]) {
    let low = Math.floor(min / step) * step;
    let high = Math.ceil(max / step) * step;
    if (high - low < step * 2) { high = Math.min(100, low + step * 2); low = high - step * 2; }
    if ((high - low) / step <= 4) return Array.from({ length: (high - low) / step + 1 }, (_, index) => high - index * step);
  }
  return [100, 50, 0];
}

export interface TrendPoint { x: number; y: number }
export interface TrendSeries { section: Section; paths: string[]; markers: TrendPoint[]; last: TrendPoint | null }
export interface TrendLayout { ticks: { value: number; y: number }[]; x: number[]; series: TrendSeries[] }

/** Тренд есть, когда хотя бы у одного раздела ответы есть в двух неделях: одна точка — ещё не линия. */
export function hasTrend(sections: readonly Pick<ProgressSection, 'weeks'>[]): boolean {
  return sections.some((section) => section.weeks.filter((week) => week.total > 0).length >= 2);
}

/** Деления по всем линиям графика: у разделов общая шкала. */
export function sectionTicks(sections: readonly Pick<ProgressSection, 'weeks'>[]): number[] {
  return trendTicks(sections.flatMap((section) => weekPoints(section.weeks).filter((value): value is number => value !== null)));
}

/**
 * Геометрия графика в пикселях настоящего размера: так у подписей роли шрифта из токенов, а у линий — ровная толщина
 * и пунктир при любой ширине. Отрезок — только между соседними неделями с ответами; одиночная неделя — точка.
 * Размер ещё не измерен или тренда нет — null.
 */
export function trendLayout(sections: readonly Pick<ProgressSection, 'section' | 'weeks'>[], width: number, height: number): TrendLayout | null {
  if (width <= 0 || height <= 0 || !hasTrend(sections)) return null;
  const points = sections.map((section) => ({ section: section.section, values: weekPoints(section.weeks) }));
  const ticks = sectionTicks(sections);
  const high = ticks[0]!;
  const low = ticks.at(-1)!;
  const count = Math.max(...points.map((series) => series.values.length));
  const x = Array.from({ length: count }, (_, index) => count === 1 ? width / 2 : index * width / (count - 1));
  const y = (value: number) => (high - value) / (high - low) * height;
  return {
    ticks: ticks.map((value) => ({ value, y: y(value) })), x,
    series: points.map(({ section, values }) => {
      const runs: TrendPoint[][] = [];
      values.forEach((value, index) => {
        if (value === null) return;
        const point = { x: x[index]!, y: y(value) };
        if (index > 0 && values[index - 1] !== null) runs.at(-1)!.push(point);
        else runs.push([point]);
      });
      return {
        section,
        paths: runs.filter((run) => run.length > 1).map((run) => run.map((point, index) => `${index ? 'L' : 'M'}${round(point.x)} ${round(point.y)}`).join(' ')),
        markers: runs.filter((run) => run.length === 1).map((run) => run[0]!),
        last: runs.at(-1)?.at(-1) ?? null,
      };
    }),
  };
}

const round = (value: number) => Math.round(value * 10) / 10;

/** Календарный месяц ГГГГ-ММ — по местному времени устройства, той же зоне tz, что уходит в запросы. */
export function monthOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const index = year * 12 + number - 1 + delta;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}

/** Назад — до месяца первого ответа (раньше листать нечего), вперёд — до текущего. Строки ГГГГ-ММ сравниваются как даты. */
export function monthBounds(month: string, current: string, first: string | null): { previous: boolean; next: boolean } {
  return { previous: first !== null && month > first, next: month < current };
}

/** Оттенок дня с занятиями; 0 — занятий не было. */
export type PracticeLevel = 0 | 1 | 2 | 3;

/**
 * Оттенок по минутам дня (решение Даши 06.12.2026, как в макете G1): меньше 15 минут, от 15 до 45 включительно,
 * больше 45. День с ответами, но без учтённых минут (один ответ), — всё равно светлый оттенок, а не пустая клетка.
 */
export function practiceLevel(minutes: number): Exclude<PracticeLevel, 0> {
  return minutes < 15 ? 1 : minutes <= 45 ? 2 : 3;
}

export interface MonthCell { day: number; level: PracticeLevel; today: boolean; future: boolean }

/**
 * Сетка месяца с понедельника: всегда шесть недель, чтобы высота карточки не прыгала при смене месяца.
 * null — клетка вне месяца. Пропуски не отмечаются: у дня без занятий нет своего состояния (PRODUCT.md, «Статистика»).
 */
export function monthGrid(month: string, days: readonly CalendarDay[], today: Date): (MonthCell | null)[][] {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const lead = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const current = monthOf(today);
  const practiced = new Map(days.map((entry) => [entry.day, practiceLevel(entry.minutes)]));
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
    const day = week * 7 + weekday - lead + 1;
    if (day < 1 || day > length) return null;
    return { day, level: practiced.get(day) ?? 0, today: month === current && day === today.getDate(), future: month > current || month === current && day > today.getDate() };
  }));
}

const calendarDate = (month: string, day = 1) => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1, day, 12));
};
const capitalize = (text: string, locale: Locale) => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** «Декабрь», а за другой год — «Декабрь 2025 г.»: месяц в именительном падеже, как заголовок. */
export function monthTitle(month: string, current: string, locale: Locale): string {
  const sameYear = month.slice(0, 4) === current.slice(0, 4);
  return capitalize(new Intl.DateTimeFormat(locale, { month: 'long', ...(!sameYear && { year: 'numeric' }), timeZone: 'UTC' }).format(calendarDate(month)), locale);
}

/** Дни недели с понедельника: короткие — в шапку сетки, полные — диктору. 1 января 2024 года — понедельник. */
export function weekdays(locale: Locale): { short: string; long: string }[] {
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(2024, 0, 1 + index, 12));
    return { short: capitalize(short.format(date), locale), long: long.format(date) };
  });
}

/** Дни с занятиями одной фразой: «1, 3 и 4 декабря», “December 1, 3, and 4” — порядок дня и месяца берётся из Intl. */
export function practiceDates(month: string, days: readonly number[], locale: Locale): string {
  const list = new Intl.ListFormat(locale, { type: 'conjunction' }).format(days.map(String));
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).formatToParts(calendarDate(month))
    .map((part) => part.type === 'day' ? list : part.value).join('');
}

/** Понедельник недели из договора (местная дата) — короткой датой: «31 авг.», “Aug 31”. */
export function weekDate(date: string, locale: Locale): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

/** Строка истории крупно: тип, а если типов несколько — раздел. */
export function historyTitle(item: Pick<TrainingHistoryItem, 'section' | 'questionTypes'>, t: Dict): string {
  return item.questionTypes.length === 1 ? TYPE_LABELS[item.questionTypes[0]!] : t.sections[item.section];
}

const localDate = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Сегодня или вчера по местным датам устройства, а не «меньше 24 часов назад»; иначе null. */
function relativeDay(date: Date, now: Date): 'today' | 'yesterday' | null {
  if (localDate(date) === localDate(now)) return 'today';
  return localDate(date) === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime() ? 'yesterday' : null;
}

const longDate = (date: Date, now: Date, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) }).format(date);

/** Время начала по часам устройства: «14:20», “2:20 PM”. */
export function historyTime(startedAt: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(startedAt));
}

/** Когда: «Сегодня, 14:20», «Вчера», дата; другой год — с годом. Сравниваются местные даты, а не 24 часа. */
export function historyWhen(startedAt: string, now: Date, locale: Locale, t: Dict): string {
  const started = new Date(startedAt);
  const day = relativeDay(started, now);
  if (day === 'today') return t.progress.today(historyTime(startedAt, locale));
  return day === 'yesterday' ? t.progress.yesterday : longDate(started, now, locale);
}

/** Сколько длилась законченная: минуты — как в итоге тренировки (TrainingRules.summaryMinutes), не меньше одной. */
const historyDuration = (item: TrainingHistoryItem, t: Dict) =>
  item.durationSeconds === undefined ? undefined : t.home.duration(TrainingRules.summaryMinutes(item.durationSeconds).minutes);

/**
 * Подпись под строкой истории: когда · сколько длилась. Незаконченная — с пометкой «не закончена · 4 из 10»
 * (решение Даши 17.11.2026).
 */
export function historyMeta(item: TrainingHistoryItem, now: Date, locale: Locale, t: Dict): string {
  const when = historyWhen(item.startedAt, now, locale, t);
  if (!item.finishedAt) return `${when} · ${t.progress.unfinished(item.answered, item.size)}`;
  const duration = historyDuration(item, t);
  return duration === undefined ? when : `${when} · ${duration}`;
}

/** Строка «Всей истории» (G7): день уже в заголовке над строками, поэтому время · режим · длительность или ход. */
export function historyRowMeta(item: TrainingHistoryItem, locale: Locale, t: Dict): string {
  const mode = item.mode === 'check' ? t.training.mode_check : t.training.mode_practice;
  const tail = item.finishedAt ? historyDuration(item, t) : t.progress.unfinished(item.answered, item.size);
  return [historyTime(item.startedAt, locale), mode, tail].filter(Boolean).join(' · ');
}

export interface HistoryDay { key: string; title: string; items: TrainingHistoryItem[] }

/**
 * Строки G7 по местным дням: «Сегодня», «Вчера», дата (другой год — с годом). Порядок сервера (новые сверху)
 * сохраняется; день, разорванный страницами «Показать ещё», остаётся одним.
 */
export function historyDays(items: readonly TrainingHistoryItem[], now: Date, locale: Locale, t: Dict): HistoryDay[] {
  const days = new Map<number, HistoryDay>();
  for (const item of items) {
    const started = new Date(item.startedAt);
    const key = localDate(started);
    const day = days.get(key);
    if (day) { day.items.push(item); continue; }
    const relative = relativeDay(started, now);
    const title = relative === 'today' ? t.progress.todayTitle : relative === 'yesterday' ? t.progress.yesterday : longDate(started, now, locale);
    days.set(key, { key: String(key), title, items: [item] });
  }
  return [...days.values()];
}

/**
 * Фильтр истории — только разделы, где есть задания (решение Даши 05.12.2026): эссе и пробников пока нет. Раздел из
 * адреса остаётся в списке, даже если заданий в нём больше нет: иначе его нельзя было бы снять.
 */
export function historyFilters(options: TrainingOptions | undefined, current: Section | undefined): Section[] {
  const sections = [...new Set(options ? startableTypes(options).map((type) => type.section) : [])];
  return current && !sections.includes(current) ? [...sections, current] : sections;
}
