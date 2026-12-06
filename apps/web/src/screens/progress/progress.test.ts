import { schemas, type ProgressWeek, type TrainingHistoryItem } from '@greprep/api-client';
import { trainingOptions } from '../../test/training';
import { describe, expect, it } from 'vitest';
import { dictionaries } from '../../i18n/dict';
import { accuracyPercent } from '../home/home';
import {
  answeredSections, hasTrend, sectionNameLang, historyDays, historyFilters, historyMeta, historyRowMeta, historyTime, historyTitle, historyWhen, monthBounds, monthGrid, monthOf, monthTitle, practiceDates, practiceLevel, sectionDelta,
  sectionTicks, shiftMonth, trendLayout, trendTicks, weekDate, weekdays, weekPoints,
} from './progress';

const ru = dictionaries.ru;
const en = dictionaries.en;
// Даты недель в расчётах не участвуют; [верных, всего] или null — неделя без ответов.
const weeks = (values: readonly ([number, number] | null)[]): ProgressWeek[] => values.map((value, index) => ({
  start: `2026-09-${String(index + 1).padStart(2, '0')}`, total: value?.[1] ?? 0, correct: value?.[0] ?? 0 }));
// Пробел перед AM/PM у разных версий ICU — обычный или узкий неразрывный.
const plain = (text: string) => text.replace(/\s/gu, ' ');

describe('точность и её изменение', () => {
  it('целые проценты, как на главной: сначала умножение, без ответов — нет числа', () => {
    expect(accuracyPercent(57, 200)).toBe(29);
    expect(accuracyPercent(37, 50)).toBe(74);
    expect(accuracyPercent(0, 0)).toBeNull();
  });
  it('изменение — разность округлённых точностей, в обе стороны и ноль', () => {
    expect(sectionDelta({ correct: 68, total: 100, before: { correct: 31, total: 50 } })).toBe(6);
    expect(sectionDelta({ correct: 2, total: 3, before: { correct: 7, total: 10 } })).toBe(-3);
    expect(sectionDelta({ correct: 7, total: 10, before: { correct: 7, total: 10 } })).toBe(0);
  });
  it('две недели назад ответов не было — изменения нет', () => {
    expect(sectionDelta({ correct: 5, total: 8, before: { correct: 0, total: 0 } })).toBeNull();
  });
  it('названия разделов экзамена — английские, эссе и слова — на языке интерфейса', () => {
    expect(sectionNameLang('verbal')).toBe('en');
    expect(sectionNameLang('essay')).toBeUndefined();
    expect(sectionNameLang('words')).toBeUndefined();
  });
  it('показываются только разделы с ответами', () => {
    const empty = { correct: 0, total: 0, before: { correct: 0, total: 0 }, weeks: weeks(Array(8).fill(null)) };
    expect(answeredSections([{ section: 'verbal', ...empty, total: 3, correct: 2 }, { section: 'essay', ...empty }]).map((s) => s.section)).toEqual(['verbal']);
  });
});

describe('график', () => {
  it('неделя без ответов — разрыв, а не ноль', () => {
    expect(weekPoints(weeks([null, null, [1, 2], [3, 4]]))).toEqual([null, null, 50, 75]);
  });
  it('деления по данным: шаг 10, минимум три, внутри 0–100, широкий разброс — крупнее', () => {
    expect(trendTicks([58, 74])).toEqual([80, 70, 60, 50]);
    expect(trendTicks([68])).toEqual([80, 70, 60]);
    expect(trendTicks([100])).toEqual([100, 90, 80]);
    expect(trendTicks([0])).toEqual([20, 10, 0]);
    expect(trendTicks([0, 100])).toEqual([100, 75, 50, 25, 0]);
    expect(trendTicks([5, 62])).toEqual([80, 60, 40, 20, 0]);
  });
  it('одна неделя с ответами — тренда нет, график не рисуется', () => {
    const single = [{ section: 'verbal' as const, weeks: weeks([...Array(7).fill(null), [6, 10]]) }];
    expect(hasTrend(single)).toBe(false);
    expect(trendLayout(single, 300, 100)).toBeNull();
  });
  it('отрезки только между соседними неделями с ответами; одиночная — маркер; конец — последняя точка', () => {
    const verbal = { section: 'verbal' as const, weeks: weeks([[5, 10], null, [6, 10], null, null, [7, 10], [8, 10], [8, 10]]) };
    const quant = { section: 'quant' as const, weeks: weeks([null, null, null, null, null, null, [3, 4], [7, 10]]) };
    expect(sectionTicks([verbal, quant])).toEqual([80, 70, 60, 50]);
    const layout = trendLayout([verbal, quant], 700, 90)!;
    expect(layout.x).toEqual([0, 100, 200, 300, 400, 500, 600, 700]);
    expect(layout.ticks).toEqual([{ value: 80, y: 0 }, { value: 70, y: 30 }, { value: 60, y: 60 }, { value: 50, y: 90 }]);
    const [v, q] = layout.series;
    expect(v!.paths).toEqual(['M500 30 L600 0 L700 0']);
    expect(v!.markers).toEqual([{ x: 0, y: 90 }, { x: 200, y: 60 }]);
    expect(v!.last).toEqual({ x: 700, y: 0 });
    expect(q!.paths).toEqual(['M600 15 L700 30']);
    expect(q!.markers).toEqual([]);
  });
  it('пока размер не измерен — геометрии нет', () => {
    expect(trendLayout([{ section: 'verbal', weeks: weeks([[1, 2], [1, 2]]) }], 0, 100)).toBeNull();
  });
  it('подписи недель — короткая дата понедельника', () => {
    expect(weekDate('2026-08-31', 'ru')).toBe('31 авг.');
    expect(weekDate('2026-10-05', 'en')).toBe('Oct 5');
  });
});

describe('календарь месяца', () => {
  const today = new Date(2026, 11, 4, 15, 0);
  it('сетка с понедельника: декабрь 2026 начинается во вторник', () => {
    const grid = monthGrid('2026-12', [{ day: 1, minutes: 0 }, { day: 3, minutes: 30 }, { day: 4, minutes: 46 }], today);
    expect(grid).toHaveLength(6);
    expect(grid[0]!.map((day) => day?.day ?? null)).toEqual([null, 1, 2, 3, 4, 5, 6]);
    expect(grid[0]![1]).toEqual({ day: 1, level: 1, today: false, future: false });
    expect(grid[0]![2]).toEqual({ day: 2, level: 0, today: false, future: false });
    expect(grid[0]![3]).toEqual({ day: 3, level: 2, today: false, future: false });
    expect(grid[0]![4]).toEqual({ day: 4, level: 3, today: true, future: false });
    expect(grid[0]![5]).toEqual({ day: 5, level: 0, today: false, future: true });
    expect(grid[4]!.map((day) => day?.day ?? null)).toEqual([28, 29, 30, 31, null, null, null]);
    expect(grid[5]!.every((day) => day === null)).toBe(true);
  });
  it('оттенок дня по минутам: меньше 15, от 15 до 45 включительно, больше 45 (решение Даши 06.12.2026)', () => {
    expect([0, 14, 15, 45, 46, 1440].map(practiceLevel)).toEqual([1, 1, 2, 2, 3, 3]);
  });
  it('день длиннее суток (сессии на двух устройствах разом считаются каждая) — ответ сервера принимается', () => {
    const month = schemas.ProgressCalendar.parse({ month: '2026-12', days: [{ day: 1, minutes: 1500 }], minutes: 1500, firstMonth: '2026-12' });
    expect(monthGrid(month.month, month.days, new Date(2026, 11, 4))[0]![1]?.level).toBe(3);
  });
  it('месяц, который начинается в воскресенье, — шесть пустых клеток перед первым днём и шесть недель', () => {
    const grid = monthGrid('2026-11', [], today);
    expect(grid[0]!.map((day) => day?.day ?? null)).toEqual([null, null, null, null, null, null, 1]);
    expect(grid[5]!.map((day) => day?.day ?? null)).toEqual([30, null, null, null, null, null, null]);
    expect(grid.flat().filter(Boolean).every((day) => !day!.today && !day!.future)).toBe(true);
  });
  it('февраль невисокосного года с понедельника — четыре недели и две пустые', () => {
    const grid = monthGrid('2027-02', [], today);
    expect(grid[0]![0]?.day).toBe(1);
    expect(grid[3]![6]?.day).toBe(28);
    expect(grid.slice(4).flat().every((day) => day === null)).toBe(true);
    expect(grid.flat().filter(Boolean).every((day) => day!.future)).toBe(true);
  });
  it('стрелки: назад — до месяца первого ответа, вперёд — до текущего', () => {
    expect(monthBounds('2026-12', '2026-12', '2026-10')).toEqual({ previous: true, next: false });
    expect(monthBounds('2026-10', '2026-12', '2026-10')).toEqual({ previous: false, next: true });
    expect(monthBounds('2026-11', '2026-12', '2026-10')).toEqual({ previous: true, next: true });
    expect(monthBounds('2026-12', '2026-12', null)).toEqual({ previous: false, next: false });
    expect(monthBounds('2026-01', '2026-12', '2025-12')).toEqual({ previous: true, next: true });
  });
  it('месяцы через границу года', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2025-12', 1)).toBe('2026-01');
    expect(shiftMonth('2026-12', -13)).toBe('2025-11');
    expect(monthOf(today)).toBe('2026-12');
  });
  it('заголовок месяца по языку интерфейса; другой год — с годом', () => {
    expect(monthTitle('2026-12', '2026-12', 'ru')).toBe('Декабрь');
    expect(monthTitle('2025-12', '2026-12', 'ru')).toBe('Декабрь 2025 г.');
    expect(monthTitle('2026-11', '2026-12', 'en')).toBe('November');
  });
  it('дни недели с понедельника и дни с занятиями одной фразой', () => {
    expect(weekdays('ru').map((day) => day.short)).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
    expect(weekdays('en')[0]).toEqual({ short: 'Mon', long: 'Monday' });
    expect(practiceDates('2026-12', [1, 3, 4], 'ru')).toBe('1, 3 и 4 декабря');
    expect(practiceDates('2026-12', [1, 3, 4], 'en')).toBe('December 1, 3, and 4');
  });
});

describe('история', () => {
  const now = new Date(2026, 11, 4, 18, 0);
  const item = (over: Partial<TrainingHistoryItem> = {}): TrainingHistoryItem => ({ id: '00000000-0000-4000-8000-000000000200', section: 'verbal',
    questionTypes: ['text_completion'], mode: 'practice', startedAt: new Date(2026, 11, 4, 14, 20).toISOString(), finishedAt: new Date(2026, 11, 4, 14, 32).toISOString(),
    durationSeconds: 720, size: 10, answered: 10, correct: 8, resumable: false, ...over });
  it('когда: сегодня со временем, вчера, дата, другой год — с годом; сравниваются местные даты', () => {
    expect(historyWhen(new Date(2026, 11, 4, 14, 20).toISOString(), now, 'ru', ru)).toBe('Сегодня, 14:20');
    expect(plain(historyWhen(new Date(2026, 11, 4, 0, 5).toISOString(), now, 'en', en))).toBe('Today, 12:05 AM');
    expect(historyWhen(new Date(2026, 11, 3, 23, 59).toISOString(), now, 'ru', ru)).toBe('Вчера');
    expect(historyWhen(new Date(2026, 9, 2, 10, 0).toISOString(), now, 'ru', ru)).toBe('2 октября');
    expect(historyWhen(new Date(2025, 11, 30, 10, 0).toISOString(), now, 'en', en)).toBe('December 30, 2025');
    expect(historyWhen(new Date(2026, 11, 31, 10, 0).toISOString(), new Date(2027, 0, 1, 9, 0), 'ru', ru)).toBe('Вчера');
  });
  it('подпись: когда и сколько длилась; минуты — как в итоге тренировки', () => {
    expect(historyMeta(item(), now, 'ru', ru)).toBe('Сегодня, 14:20 · 12 мин');
    expect(historyMeta(item({ durationSeconds: 7080 }), now, 'ru', ru)).toBe('Сегодня, 14:20 · 1 ч 58 мин');
    expect(historyMeta(item({ durationSeconds: 20 }), now, 'ru', ru)).toBe('Сегодня, 14:20 · 1 мин');
    expect(historyMeta(item({ durationSeconds: undefined }), now, 'ru', ru)).toBe('Сегодня, 14:20');
  });
  it('незаконченная — с пометкой и числом отвеченных', () => {
    const unfinished = item({ finishedAt: undefined, durationSeconds: undefined, answered: 4, correct: 3, resumable: true });
    expect(historyMeta(unfinished, now, 'ru', ru)).toBe('Сегодня, 14:20 · не\u00a0закончена · 4\u00a0из\u00a010');
    expect(plain(historyMeta(unfinished, now, 'en', en))).toBe('Today, 2:20 PM · not finished · 4 of 10');
  });
  it('крупно — тип, а если типов несколько — раздел', () => {
    expect(historyTitle(item(), ru)).toBe('Text Completion');
    expect(historyTitle(item({ questionTypes: ['text_completion', 'sentence_equivalence'] }), ru)).toBe('Verbal');
  });
  it('строка всей истории: время, режим и длительность; незаконченная — ход вместо длительности', () => {
    expect(historyRowMeta(item(), 'ru', ru)).toBe('14:20 · Практика · 12 мин');
    expect(historyRowMeta(item({ mode: 'check', durationSeconds: 900 }), 'ru', ru)).toBe('14:20 · Проверка · 15 мин');
    expect(historyRowMeta(item({ durationSeconds: undefined }), 'ru', ru)).toBe('14:20 · Практика');
    const unfinished = item({ finishedAt: undefined, durationSeconds: undefined, answered: 4, resumable: true });
    expect(historyRowMeta(unfinished, 'ru', ru)).toBe('14:20 · Практика · не\u00a0закончена · 4\u00a0из\u00a010');
    expect(plain(historyRowMeta(unfinished, 'en', en))).toBe('2:20 PM · Practice · not finished · 4 of 10');
    expect(plain(historyTime(new Date(2026, 11, 4, 9, 5).toISOString(), 'en'))).toBe('9:05 AM');
  });
  it('дни: «Сегодня», «Вчера», дата; граница — местная полночь, а не 24 часа', () => {
    const at = (date: Date, id: number) => item({ id: `00000000-0000-4000-8000-0000000003${String(id).padStart(2, '0')}`, startedAt: date.toISOString() });
    const items = [at(new Date(2026, 11, 4, 0, 0), 1), at(new Date(2026, 11, 3, 23, 59), 2), at(new Date(2026, 11, 3, 0, 1), 3),
      at(new Date(2026, 11, 2, 23, 59, 59), 4), at(new Date(2025, 11, 31, 12, 0), 5)];
    const days = historyDays(items, now, 'ru', ru);
    expect(days.map((day) => day.title)).toEqual(['Сегодня', 'Вчера', '2 декабря', '31 декабря 2025 г.']);
    expect(days.map((day) => day.items.map((entry) => entry.id.slice(-2)))).toEqual([['01'], ['02', '03'], ['04'], ['05']]);
    expect(new Set(days.map((day) => day.key)).size).toBe(4);
    expect(historyDays(items, now, 'en', en).map((day) => day.title)).toEqual(['Today', 'Yesterday', 'December 2', 'December 31, 2025']);
    // Новый год: 31 декабря — вчера, а не «31 декабря».
    expect(historyDays([at(new Date(2026, 11, 31, 22, 0), 6)], new Date(2027, 0, 1, 0, 30), 'ru', ru)[0]!.title).toBe('Вчера');
  });
  it('дни: день, разорванный страницами «Показать ещё», остаётся одним', () => {
    const first = item({ startedAt: new Date(2026, 9, 2, 18, 0).toISOString() });
    const second = item({ id: '00000000-0000-4000-8000-000000000399', startedAt: new Date(2026, 9, 2, 9, 0).toISOString() });
    expect(historyDays([first, second], now, 'ru', ru)).toEqual([{ key: expect.any(String), title: '2 октября', items: [first, second] }]);
    expect(historyDays([], now, 'ru', ru)).toEqual([]);
  });
  it('фильтр — разделы, где есть задания, по порядку каталога; раздел из адреса не пропадает', () => {
    const options = trainingOptions();
    expect(historyFilters(options, undefined)).toEqual(['verbal', 'quant']);
    expect(historyFilters(options, 'quant')).toEqual(['verbal', 'quant']);
    const verbalOnly = { ...options, types: options.types.map((type) => type.section === 'quant' ? { ...type, topics: type.topics.map((topic) => ({ ...topic, available: { easy: 0, medium: 0, hard: 0 } })) } : type) };
    expect(historyFilters(verbalOnly, undefined)).toEqual(['verbal']);
    expect(historyFilters(verbalOnly, 'quant')).toEqual(['verbal', 'quant']);
    expect(historyFilters(undefined, undefined)).toEqual([]);
    expect(historyFilters(undefined, 'essay')).toEqual(['essay']);
  });
});
