// Разбор отчётов для gate-diff-cover: порог покрытия изменённых строк и список новых копий в тестах.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { coverageVerdict, lineRanges, mapRange, newClonesSince, parseDiff, type DiffCoverReport, type JscpdClone, type JscpdReport } from './diff-checks.ts';
import { asEntryWithoutMain } from './run-as-entry.ts';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));

/** Отчёт diff-cover с одним файлом: сколько строк покрыто и какие нет. */
const oneFile = (covered: number, uncovered: number[]): DiffCoverReport => ({
  src_stats: {
    'server/internal/a.go': { covered_lines: Array.from({ length: covered }, (_, i) => 100 + i), violation_lines: uncovered },
  },
});

describe('lineRanges', () => {
  it.each([
    [[], ''],
    [[7], '7'],
    [[3, 1, 2, 7, 9, 10], '1-3, 7, 9-10'],
    [[5, 5, 6], '5-6'],
  ])('%j → «%s»', (lines, text) => {
    expect(lineRanges(lines)).toBe(text);
  });
});

describe('coverageVerdict — порог 90 % от 5 строк (решение Даши 10.12.2026)', () => {
  it.each([
    { covered: 9, uncovered: [1], red: false, percent: '90.00' },
    { covered: 8, uncovered: [1, 2], red: true, percent: '80.00' },
    // Меньше 5 покрываемых строк — порог не применяется, даже если не покрыто ничего.
    { covered: 0, uncovered: [1, 2, 3, 4], red: false, percent: '0.00' },
    { covered: 4, uncovered: [1], red: true, percent: '80.00' },
    // 2 из 3 — 66,666…: процент отбрасывается до сотых, а не округляется.
    { covered: 18, uncovered: [1, 2, 3, 4, 5, 6, 7, 8, 9], red: true, percent: '66.66' },
  ])('$covered покрыто, $uncovered.length нет → красный: $red', ({ covered, uncovered, red, percent }) => {
    const v = coverageVerdict(oneFile(covered, uncovered));
    expect(v).toMatchObject({ red, percent, covered, measured: covered + uncovered.length });
  });

  it('89,99 % — красный: порог сравнивается целыми числами, без округления', () => {
    // 8999 из 10000 строк.
    const v = coverageVerdict(oneFile(8999, Array.from({ length: 1001 }, (_, i) => i + 1)));
    expect(v.percent).toBe('89.99');
    expect(v.red).toBe(true);
  });

  it('строки считаются по всем файлам, непокрытые — диапазонами и по алфавиту файлов', () => {
    const v = coverageVerdict({
      src_stats: {
        'apps/web/src/b.ts': { covered_lines: [1, 2, 3], violation_lines: [10, 11, 12, 20] },
        'apps/android/app/src/main/kotlin/A.kt': { covered_lines: [5], violation_lines: [] },
        'apps/apple/GrePrep/A.swift': { covered_lines: [], violation_lines: [4] },
      },
    });
    expect(v).toMatchObject({ measured: 9, covered: 4, red: true });
    expect(v.uncovered).toEqual([
      ['apps/apple/GrePrep/A.swift', '4'],
      ['apps/web/src/b.ts', '10-12, 20'],
    ]);
  });

  it('в правке нет покрываемых строк — зелёный, 100 %', () => {
    expect(coverageVerdict({ src_stats: {} })).toMatchObject({ measured: 0, red: false, percent: '100.00' });
  });
});

// Разница git для сопоставления копий по месту: правка в середине файла, вставка сверху, переименование, удаление.
const DIFF = [
  'diff --git a/a.test.ts b/a.test.ts',
  '--- a/a.test.ts',
  '+++ b/a.test.ts',
  '@@ -0,0 +1,2 @@',
  '+// две',
  '+// строки сверху',
  '@@ -10,2 +12,3 @@',
  '-old',
  '-old',
  '+new',
  '+new',
  '+new',
  'diff --git a/old.test.ts b/new.test.ts',
  'similarity index 100%',
  'rename from old.test.ts',
  'rename to new.test.ts',
  'diff --git a/gone.test.ts b/gone.test.ts',
  '--- a/gone.test.ts',
  '+++ /dev/null',
  '@@ -1,30 +0,0 @@',
  '',
].join('\n');

describe('mapRange: строки прежнего файла в новом', () => {
  const files = parseDiff(DIFF);
  it.each([
    ['выше правки — сдвиг на вставку сверху', 'a.test.ts', 3, 5, { name: 'a.test.ts', start: 5, end: 7 }],
    ['внутри правки — на всю правку', 'a.test.ts', 10, 11, { name: 'a.test.ts', start: 12, end: 14 }],
    ['ниже правки — сдвиг на обе', 'a.test.ts', 20, 21, { name: 'a.test.ts', start: 23, end: 24 }],
    ['переименован без правки — новый путь, те же строки', 'old.test.ts', 4, 9, { name: 'new.test.ts', start: 4, end: 9 }],
    ['не менялся — как есть', 'same.test.ts', 4, 9, { name: 'same.test.ts', start: 4, end: 9 }],
  ])('%s', (_, file, start, end, want) => {
    expect(mapRange(files, file, start, end)).toEqual(want);
  });
  it('удалённый файл — места нет', () => {
    expect(mapRange(files, 'gone.test.ts', 1, 5)).toBeNull();
  });
});

describe('newClonesSince: новая копия — та, которой не было на том же месте', () => {
  const clone = (a: [string, number, number], b: [string, number, number], fragment = 'текст'): JscpdClone => ({
    format: 'typescript', lines: a[2] - a[1] + 1, tokens: 120, fragment,
    firstFile: { name: a[0], start: a[1], end: a[2] }, secondFile: { name: b[0], start: b[1], end: b[2] },
  });
  const report = (...duplicates: JscpdClone[]): JscpdReport => ({ duplicates });
  const files = parseDiff(DIFF);

  it('старая пара, правленая внутри и сдвинутая, — не новая; отпечаток содержимого у неё уже другой', () => {
    const base = report(clone(['a.test.ts', 8, 12], ['b.test.ts', 1, 5], 'было'));
    const head = report(clone(['b.test.ts', 1, 5], ['a.test.ts', 10, 15], 'стало'));
    expect(newClonesSince(base, head, files)).toEqual([]);
  });

  // Вставка внутрь старой копии растягивает её место на всю правку (mapRange): с ним пересекаются и старая пара, и
  // новый экземпляр. Одна пара базы оправдывает одну пару HEAD — ту, у которой с её местом больше общих строк.
  it('новый экземпляр, вставленный внутрь старой копии, — новая копия, а старая пара — нет', () => {
    const base = report(clone(['a.test.ts', 8, 14], ['b.test.ts', 1, 5], 'было'));
    const head = report(clone(['a.test.ts', 15, 17], ['b.test.ts', 1, 5], 'вставка'), clone(['a.test.ts', 10, 14], ['b.test.ts', 1, 5], 'стало'));
    expect(newClonesSince(base, head, files)).toEqual(['a.test.ts:15-17 ↔ b.test.ts:1-5 (120 токенов, 3 строк)']);
  });

  it('старая пара, выросшая за прежние границы в обоих файлах, — новая копия; сдвиг края на 2 строки — нет', () => {
    const base = report(clone(['same.test.ts', 4, 9], ['other.test.ts', 4, 9], 'было'));
    const grown = report(clone(['same.test.ts', 4, 40], ['other.test.ts', 4, 40], 'выросло'));
    expect(newClonesSince(base, grown, files)).toEqual(['same.test.ts:4-40 ↔ other.test.ts:4-40 (120 токенов, 37 строк)']);
    const jitter = report(clone(['same.test.ts', 3, 11], ['other.test.ts', 2, 9], 'край сдвинулся'));
    expect(newClonesSince(base, jitter, files)).toEqual([]);
  });

  // Пара базы, уже оправдавшая свою пару HEAD по месту, второй раз не считается: правленая старая пара и прежний текст,
  // скопированный в новые файлы, — новая копия.
  it('старая пара на месте и её прежний текст в новых файлах — новая копия', () => {
    const base = report(clone(['same.test.ts', 4, 9], ['other.test.ts', 4, 9], 'прежний'));
    const head = report(clone(['same.test.ts', 4, 9], ['other.test.ts', 4, 9], 'правленый'), clone(['c.test.ts', 1, 6], ['d.test.ts', 1, 6], 'прежний'));
    expect(newClonesSince(base, head, files)).toEqual(['c.test.ts:1-6 ↔ d.test.ts:1-6 (120 токенов, 6 строк)']);
  });

  it('третий экземпляр старого куска — новая копия, хотя текст тот же', () => {
    const base = report(clone(['b.test.ts', 1, 5], ['c.test.ts', 1, 5]));
    const head = report(clone(['b.test.ts', 1, 5], ['c.test.ts', 1, 5]), clone(['b.test.ts', 1, 5], ['d.test.ts', 7, 11]));
    expect(newClonesSince(base, head, files)).toEqual(['b.test.ts:1-5 ↔ d.test.ts:7-11 (120 токенов, 5 строк)']);
  });

  it('старая копия, переехавшая в переименованный файл или на другое место, — не новая', () => {
    const base = report(clone(['old.test.ts', 4, 9], ['c.test.ts', 1, 6], 'кусок'), clone(['c.test.ts', 30, 35], ['e.test.ts', 1, 6], 'другой'));
    const head = report(clone(['new.test.ts', 4, 9], ['c.test.ts', 1, 6], 'кусок'), clone(['c.test.ts', 50, 55], ['e.test.ts', 1, 6], 'другой'));
    expect(newClonesSince(base, head, files)).toEqual([]);
  });

  it('пара, одна сторона которой была в удалённом файле, — новая', () => {
    const base = report(clone(['gone.test.ts', 1, 5], ['c.test.ts', 1, 5], 'из удалённого'));
    const head = report(clone(['f.test.ts', 1, 5], ['c.test.ts', 1, 5], 'другой текст'));
    expect(newClonesSince(base, head, files)).toEqual(['f.test.ts:1-5 ↔ c.test.ts:1-5 (120 токенов, 5 строк)']);
  });
});

// engines разрешает Node 24.0, а import.meta.main появился только в 24.2: там его нет, и проверка молча проходила бы
// зелёной. Модуль, загруженный не как точка входа, а с argv[1] на себя, — та же картина на любом Node.
describe('запуск из командной строки', () => {
  it('без import.meta.main CLI всё равно работает: красный отчёт — код 1', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-diff-checks-'));
    try {
      const report = path.join(dir, 'report.json');
      fs.writeFileSync(report, JSON.stringify({ src_stats: { 'a.go': { covered_lines: [], violation_lines: [1, 2, 3, 4, 5] } } }));
      const r = asEntryWithoutMain(path.join(HOOKS, 'diff-checks.ts'), ['coverage', report]);
      expect(r.status, r.stderr).toBe(1);
      expect(r.stderr).toContain('покрыто 0.00% изменённых строк (0 из 5)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
