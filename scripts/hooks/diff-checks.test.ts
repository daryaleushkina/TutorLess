// Разбор отчётов для gate-diff-cover: порог покрытия изменённых строк и список новых копий в тестах.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { coverageVerdict, lineRanges, newClones, type DiffCoverReport, type JscpdReport } from './diff-checks.ts';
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

describe('newClones', () => {
  const fragment = (name: string, start: number) => ({ name, start, end: start + 5 });
  it('только копии, которых не было на базе, — строкой «где ↔ где»', () => {
    const report: JscpdReport = {
      duplicates: [
        { format: 'go', lines: 6, tokens: 120, isNew: false, firstFile: fragment('server/a_test.go', 1), secondFile: fragment('server/b_test.go', 9) },
        { format: 'tsx', lines: 6, tokens: 101, isNew: true, firstFile: fragment('apps/web/src/b.test.tsx', 3), secondFile: fragment('apps/web/src/a.test.tsx', 40) },
        { format: 'typescript', lines: 6, tokens: 150, firstFile: fragment('e2e/x.ts', 1), secondFile: fragment('e2e/y.ts', 1) },
      ],
    };
    expect(newClones(report)).toEqual(['apps/web/src/b.test.tsx:3-8 ↔ apps/web/src/a.test.tsx:40-45 (101 токенов, 6 строк)']);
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
