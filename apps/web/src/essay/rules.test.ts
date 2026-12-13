import { schemas, type Essay, type EssayTip } from '@greprep/api-client';
import { describe, expect, it } from 'vitest';
import { bandText, countWords, essayOnDevice, marks, minutesSince, nextSavedAt, oneParagraph, paragraphs, sameText, secondsLeft, wordDiff } from './rules';

describe('абзацы как у сервера (essay.Paragraphs)', () => {
  it('непустые строки без пробелов по краям — тот же случай, что TestParagraphs в Go', () => {
    expect(paragraphs('  First one.  \n\n\nSecond\r\n   \nThird ')).toEqual(['First one.', 'Second', 'Third']);
    expect(paragraphs('   \n  ')).toEqual([]);
    expect(paragraphs('')).toEqual([]);
  });
  it('пробелы — как unicode.IsSpace: NEL и неразрывный срезаются, BOM остаётся, делит только \\n', () => {
    expect(paragraphs('\u00a0One\u2003\n\u0085\n\ufeffTwo\rstill two\n\u3000')).toEqual(['One', '\ufeffTwo\rstill two']);
  });
  it('тот же абзац с точностью до пробелов — как strings.Fields на сервере', () => {
    expect(sameText('In the end,  cities\u00a0win.', ' In the end, cities win. ')).toBe(true);
    expect(sameText('In the end, cities win.', 'In the end, cities lose.')).toBe(false);
    expect(sameText('Cities\u0085win.', 'Cities win.')).toBe(true);
  });
  it('поле правки абзаца: переводы строки — пробел', () => {
    expect(oneParagraph('One line.\n\nNext  \n line.')).toBe('One line. Next line.');
  });
  it('слова — то же правило, что счётчик сервера', () => {
    expect(countWords('It’s a well-known — fact: 3 cities.')).toBe(6);
  });
});

describe('полоса балла', () => {
  it('десятичная запятая в русском, точка в английском; одинаковые концы — одним числом', () => {
    expect(bandText({ low: 3.5, high: 4.5, nearest: 4 }, 'ru')).toEqual({ range: '3,5–4,5', low: '3,5', high: '4,5', nearest: '4' });
    expect(bandText({ low: 3.5, high: 4.5, nearest: 4 }, 'en').range).toBe('3.5–4.5');
    expect(bandText({ low: 5.5, high: 6, nearest: 5.5 }, 'ru')).toMatchObject({ range: '5,5–6', nearest: '5,5' });
    expect(bandText({ low: 4, high: 4, nearest: 4 }, 'ru').range).toBe('4');
  });
});

const tip = (paragraph: number, quote: string): EssayTip => ({ kind: 'argument', title: 't', body: 'b', more: 0, paragraph, quote });

describe('пометки советов в абзаце', () => {
  const text = 'Closing a city center to cars is presented as simple gain.';
  it('цитата подсвечена, номер — с единицы, по порядку в тексте', () => {
    expect(marks(text, [tip(0, 'as simple gain'), tip(1, 'Closing'), tip(0, 'Closing a city')], 0)).toEqual([
      { start: 0, end: 14, tips: [3] },
      { start: 43, end: 57, tips: [1] },
    ]);
  });
  it('цитата внутри другой или задевающая её — номер рядом с той же пометкой', () => {
    expect(marks(text, [tip(0, 'Closing a city center'), tip(0, 'a city'), tip(0, 'center to cars')], 0)).toEqual([{ start: 0, end: 21, tips: [1, 2, 3] }]);
  });
  it('цитаты нет в абзаце или она пустая — номер в конце абзаца', () => {
    expect(marks(text, [tip(0, 'not in the text'), tip(0, '')], 0)).toEqual([{ start: text.length, end: text.length, tips: [1, 2] }]);
    expect(marks(text, [], 0)).toEqual([]);
  });
});

describe('было — стало по словам', () => {
  it('неизменённое, убранное и добавленное; сначала убранное', () => {
    expect(wordDiff('The cities where it works best are few.', 'Pontevedra shows where it works best.')).toEqual([
      { kind: 'del', text: 'The cities ' },
      { kind: 'ins', text: 'Pontevedra shows ' },
      { kind: 'same', text: 'where it works ' },
      { kind: 'del', text: 'best are few.' },
      { kind: 'ins', text: 'best.' },
    ]);
  });
  it('одно-два общих слова между правками — часть правки, а не клочок', () => {
    expect(wordDiff('one two three four five', 'uno two tres four five')).toEqual([
      { kind: 'del', text: 'one two three ' },
      { kind: 'ins', text: 'uno two tres ' },
      { kind: 'same', text: 'four five' },
    ]);
    // Короткое общее в начале и в конце — не между правками: остаётся.
    expect(wordDiff('In short, cars go.', 'In short, trees grow.')).toEqual([{ kind: 'same', text: 'In short, ' }, { kind: 'del', text: 'cars go.' }, { kind: 'ins', text: 'trees grow.' }]);
  });
  it('одинаковые абзацы — одна часть; пустые стороны', () => {
    expect(wordDiff('Same  text.', 'Same text.')).toEqual([{ kind: 'same', text: 'Same text.' }]);
    expect(wordDiff('', 'New.')).toEqual([{ kind: 'ins', text: 'New.' }]);
    expect(wordDiff('Old.', '')).toEqual([{ kind: 'del', text: 'Old.' }]);
    expect(wordDiff('', '')).toEqual([]);
  });
  it('огромные абзацы — целиком «было» и «стало», без таблицы на миллионы ячеек', () => {
    const long = 'word '.repeat(2100).trim();
    expect(wordDiff(long, `${long} more`)).toEqual([{ kind: 'del', text: long }, { kind: 'ins', text: `${long} more` }]);
  });
});

describe('таймер 30 минут', () => {
  const start = '2026-12-10T10:00:00.000Z';
  const at = (seconds: number) => Date.parse(start) + seconds * 1000;
  it('остаток — от начала эссе, не больше 30 минут и не меньше нуля', () => {
    expect(secondsLeft(start, at(0))).toBe(1800);
    expect(secondsLeft(start, at(-5))).toBe(1800);
    expect(secondsLeft(start, at(60.5))).toBe(1740);
    expect(secondsLeft(start, at(1800))).toBe(0);
    expect(secondsLeft(start, at(4000))).toBe(0);
  });
  // Фикстура браузерных тестов (test/essay) тянет vitest/browser — здесь своё минимальное эссе по схеме договора.
  const essay = (over: Partial<Essay>): Essay => schemas.Essay.parse({ id: '00000000-0000-4000-8000-0000000000e1', kind: 'training', claim: 'c',
    instructions: 'i', body: '', timed: true, startedAt: start, savedAt: start, words: 0, evaluating: false, rewrites: [], ...over });
  it('начало — по часам устройства с поправкой serverNow (#79); без serverNow и повторно — как есть', () => {
    // Часы устройства спешат на 5 минут: сервер начал эссе в 10:00 по своим часам и ответил в 10:01, устройство получило
    // ответ в 10:06 по своим — начало по часам устройства 10:05, и таймер показывает 29 минут, а не 24.
    const server = essay({ startedAt: start, serverNow: '2026-12-10T10:01:00.000Z' });
    const device = essayOnDevice(server, Date.parse('2026-12-10T10:06:00.000Z'));
    expect(device.startedAt).toBe('2026-12-10T10:05:00.000Z');
    expect(device.serverNow).toBeUndefined();
    expect(secondsLeft(device.startedAt, Date.parse('2026-12-10T10:06:00.000Z'))).toBe(1740);
    expect(essayOnDevice(device, Date.parse('2026-12-10T11:00:00.000Z'))).toBe(device);
    const old = essay({ startedAt: start });
    expect(essayOnDevice(old, Date.parse('2026-12-10T10:06:00.000Z'))).toBe(old);
  });
  it('минуты письма — вверх, от нуля до суток', () => {
    expect(minutesSince(start, at(0))).toBe(0);
    expect(minutesSince(start, at(-30))).toBe(0);
    expect(minutesSince(start, at(34 * 60 - 20))).toBe(34);
    expect(minutesSince(start, at(3 * 86400))).toBe(1440);
  });
});

describe('отметка сохранения — целые секунды, как хранит и отдаёт сервер', () => {
  const at = (iso: string) => Date.parse(iso);
  it('обычно — часы устройства, с отброшенными долями секунды', () => {
    expect(nextSavedAt(at('2026-12-10T10:00:05.700Z'), '2026-12-10T09:00:00Z', undefined)).toBe('2026-12-10T10:00:05.000Z');
  });
  it('не раньше сохранения на сервере плюс секунда и своей прошлой плюс секунда', () => {
    expect(nextSavedAt(at('2026-12-10T10:00:00.000Z'), '2026-12-10T11:00:00Z', undefined)).toBe('2026-12-10T11:00:01.000Z');
    expect(nextSavedAt(at('2026-12-10T10:00:00.000Z'), '2026-12-10T11:00:00Z', '2026-12-10T11:00:01.000Z')).toBe('2026-12-10T11:00:02.000Z');
    expect(nextSavedAt(at('2026-12-10T10:00:00.400Z'), '2026-12-10T09:00:00Z', '2026-12-10T10:00:00.000Z')).toBe('2026-12-10T10:00:01.000Z');
  });
});
