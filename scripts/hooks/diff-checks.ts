// Разбор отчётов для scripts/hooks/gate-diff-cover: покрытие изменённых строк (JSON diff-cover) и новые копии в тестах
// (JSON jscpd). Решения Даши 10.12.2026: изменённых покрываемых строк от 5 — покрыто не меньше 90 %; новая копия в
// тестах от 100 токенов — красный.
//   node scripts/hooks/diff-checks.ts coverage <отчёт diff-cover> [порог %] [строк не меньше]
//   node scripts/hooks/diff-checks.ts clones <отчёт jscpd>
// Код выхода 1 — красный, 0 — зелёный; строки «gate:» — на stderr, как у остальных частей гейта.
import fs from 'node:fs';
import { isEntry } from './entry.ts';

export interface DiffCoverReport {
  src_stats: Record<string, { violation_lines: number[]; covered_lines: number[] }>;
}

export interface CoverageVerdict {
  measured: number;
  covered: number;
  /** Отброшенный (не округлённый) до сотых процент: 89,996 не должно печататься как 90,00 и проходить порог. */
  percent: string;
  red: boolean;
  /** Файл → непокрытые строки диапазонами: «12-14, 20». */
  uncovered: [string, string][];
}

/** Подряд идущие номера — диапазоном: [1, 2, 3, 7] → «1-3, 7». */
export function lineRanges(lines: number[]): string {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === (sorted[j] ?? 0) + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/** Считаем сами по строкам файлов: итог diff-cover округлён до целых. */
export function coverageVerdict(report: DiffCoverReport, min = 90, minLines = 5): CoverageVerdict {
  let measured = 0;
  let covered = 0;
  const uncovered: [string, string][] = [];
  for (const [file, stats] of Object.entries(report.src_stats).sort(([a], [b]) => a.localeCompare(b))) {
    measured += stats.covered_lines.length + stats.violation_lines.length;
    covered += stats.covered_lines.length;
    if (stats.violation_lines.length > 0) uncovered.push([file, lineRanges(stats.violation_lines)]);
  }
  const hundredths = measured === 0 ? 10000 : Math.floor((10000 * covered) / measured);
  return {
    measured,
    covered,
    percent: (hundredths / 100).toFixed(2),
    // Целыми числами, без деления: 90 % от 7 строк — 6,3, и 6 покрытых — уже меньше.
    red: measured >= minLines && covered * 100 < min * measured,
    uncovered,
  };
}

interface JscpdFragment {
  name: string;
  start: number;
  end: number;
}

export interface JscpdReport {
  duplicates: { format: string; lines: number; tokens: number; isNew?: boolean; firstFile: JscpdFragment; secondFile: JscpdFragment }[];
}

/** Новые копии (их не было на базе), по строке на копию: «файл:строки ↔ файл:строки (N токенов)». */
export function newClones(report: JscpdReport): string[] {
  const where = (f: JscpdFragment) => `${f.name}:${f.start}-${f.end}`;
  return report.duplicates
    .filter((clone) => clone.isNew === true)
    .map((clone) => `${where(clone.firstFile)} ↔ ${where(clone.secondFile)} (${clone.tokens} токенов, ${clone.lines} строк)`)
    .sort();
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asDiffCover(value: unknown): DiffCoverReport {
  if (!isRecord(value) || !isRecord(value.src_stats)) throw new Error('отчёт diff-cover без src_stats');
  for (const [file, stats] of Object.entries(value.src_stats)) {
    if (!isRecord(stats) || !Array.isArray(stats.violation_lines) || !Array.isArray(stats.covered_lines)) {
      throw new Error(`отчёт diff-cover: у ${file} нет violation_lines и covered_lines`);
    }
  }
  return value as unknown as DiffCoverReport;
}

function asJscpd(value: unknown): JscpdReport {
  if (!isRecord(value) || !Array.isArray(value.duplicates)) throw new Error('отчёт jscpd без duplicates');
  return value as unknown as JscpdReport;
}

function main(args: string[]): number {
  const [command, file, min = '90', minLines = '5'] = args;
  if (command === 'coverage' && file) {
    const v = coverageVerdict(asDiffCover(readJson(file)), Number(min), Number(minLines));
    if (v.measured === 0) {
      console.error('gate: изменения — в правке нет строк, которые меряет покрытие');
      return 0;
    }
    const summary = `покрыто ${v.percent}% изменённых строк (${v.covered} из ${v.measured})`;
    if (!v.red) {
      const small = v.measured < Number(minLines) ? `, правка меньше ${minLines} строк — порог не применяется` : '';
      console.error(`gate: изменения — ${summary}${small}`);
      return 0;
    }
    console.error(`gate: изменения — ${summary}, порог ${min}% — дописать тесты на непокрытые строки:`);
    for (const [path, lines] of v.uncovered) console.error(`  ${path}: ${lines}`);
    return 1;
  }
  if (command === 'clones' && file) {
    const clones = newClones(asJscpd(readJson(file)));
    if (clones.length === 0) return 0;
    console.error(`gate: изменения — новые копии в тестах (${clones.length}): общую подготовку — в помощник, случаи — в таблицу`);
    for (const clone of clones) console.error(`  ${clone}`);
    return 1;
  }
  console.error('использование: node scripts/hooks/diff-checks.ts coverage <json> [порог] [строк] | clones <json>');
  return 2;
}

if (isEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
