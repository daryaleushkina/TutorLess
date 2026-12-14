// Разбор отчётов для scripts/hooks/gate-diff-cover: покрытие изменённых строк (JSON diff-cover) и новые копии в тестах
// (JSON jscpd). Решения Даши 10.12.2026: изменённых покрываемых строк от 5 — покрыто не меньше 90 %; новая копия в
// тестах от 100 токенов — красный.
//   node scripts/hooks/diff-checks.ts coverage <отчёт diff-cover> [порог %] [строк не меньше]
//   node scripts/hooks/diff-checks.ts clones <jscpd базы> <jscpd HEAD> <git diff -M -U0 база HEAD>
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

export interface JscpdClone {
  format: string;
  lines: number;
  tokens: number;
  fragment?: string;
  firstFile: JscpdFragment;
  secondFile: JscpdFragment;
}

export interface JscpdReport {
  duplicates: JscpdClone[];
}

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

/** Файл в разнице git: прежний путь → новый (null — удалён) и куски `@@ -a,b +c,d @@`. */
export type DiffFiles = Map<string, { newPath: string | null; hunks: Hunk[] }>;

/** Разница `git diff -M --unified=0` по прежним путям. Файла нет в разнице — он не менялся. */
export function parseDiff(text: string): DiffFiles {
  const files: DiffFiles = new Map();
  let current: { newPath: string | null; hunks: Hunk[] } | undefined;
  let oldPath: string | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = undefined;
      oldPath = null;
    } else if (line.startsWith('--- ')) {
      oldPath = line === '--- /dev/null' ? null : line.slice(6);
    } else if (line.startsWith('+++ ')) {
      current = { newPath: line === '+++ /dev/null' ? null : line.slice(6), hunks: [] };
      if (oldPath !== null) files.set(oldPath, current);
    } else if (line.startsWith('rename from ')) {
      oldPath = line.slice('rename from '.length);
    } else if (line.startsWith('rename to ')) {
      // Переименование без правки: кусков нет, но путь новый.
      if (oldPath !== null) files.set(oldPath, (current = { newPath: line.slice('rename to '.length), hunks: [] }));
    } else if (current && line.startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) current.hunks.push({ oldStart: Number(m[1]), oldLines: Number(m[2] ?? 1), newStart: Number(m[3]), newLines: Number(m[4] ?? 1) });
    }
  }
  return files;
}

/** Где строки [start, end] прежнего файла стоят в новом: сдвиг кусками выше, а строка внутри правки — на всю правку. */
export function mapRange(files: DiffFiles, file: string, start: number, end: number): JscpdFragment | null {
  const entry = files.get(file);
  if (!entry) return { name: file, start, end };
  if (entry.newPath === null) return null;
  const at = (line: number): [number, number] => {
    let delta = 0;
    for (const h of entry.hunks) {
      if (h.oldLines === 0) {
        // Вставка после строки oldStart: двигает только то, что ниже.
        if (line <= h.oldStart) break;
        delta += h.newLines;
        continue;
      }
      if (line < h.oldStart) break;
      if (line < h.oldStart + h.oldLines) return [h.newStart, h.newStart + Math.max(h.newLines, 1) - 1];
      delta += h.newLines - h.oldLines;
    }
    return [line + delta, line + delta];
  };
  const from = at(start)[0];
  const to = at(end)[1];
  return { name: entry.newPath, start: Math.min(from, to), end: Math.max(from, to) };
}

const overlaps = (a: JscpdFragment, b: JscpdFragment) => a.name === b.name && a.start <= b.end && b.start <= a.end;
/** Сколько строк границы копии могут сдвинуться у jscpd без роста самой копии: правка соседней строки меняет токены у
 *  края окна. Дальше — копия выросла, и прибавка — новое дублирование. */
const CLONE_EDGE_LINES = 2;
const within = (inner: JscpdFragment, outer: JscpdFragment) =>
  inner.name === outer.name && inner.start >= outer.start - CLONE_EDGE_LINES && inner.end <= outer.end + CLONE_EDGE_LINES;
const where = (f: JscpdFragment) => `${f.name}:${f.start}-${f.end}`;

/**
 * Новые копии против базы, по строке на копию: «файл:строки ↔ файл:строки (N токенов)». Копия старая, если обе её
 * части стоят там же, где части копии на базе (пути и строки — через разницу git): правка внутри старой пары меняет
 * содержимое, но не делает её новой. Иначе — старая, если такой же текст был копией на базе и его там не меньше:
 * так узнаётся старая копия, переехавшая в другое место; третий экземпляр старого куска — новый. На месте — значит, внутри
 * прежних границ (с допуском CLONE_EDGE_LINES): старая пара, выросшая за них, — новое дублирование. Пара базы оправдывает
 * одну пару HEAD: вставка нового экземпляра внутрь старой копии растягивает её место на всю правку, и с ним
 * пересекались бы обе пары. Пары сводятся по наибольшему числу общих строк.
 */
export function newClonesSince(base: JscpdReport, head: JscpdReport, diff: DiffFiles): string[] {
  // Место каждой пары базы в HEAD; i — её номер в base.duplicates (удалённый файл места не даёт).
  const moved = base.duplicates
    .map((clone, i) => ({ i, pair: [mapRange(diff, clone.firstFile.name, clone.firstFile.start, clone.firstFile.end), mapRange(diff, clone.secondFile.name, clone.secondFile.start, clone.secondFile.end)] as const }))
    .filter((m): m is { i: number; pair: readonly [JscpdFragment, JscpdFragment] } => m.pair[0] !== null && m.pair[1] !== null);
  const shared = (a: JscpdFragment, b: JscpdFragment) => (overlaps(a, b) ? Math.min(a.end, b.end) - Math.max(a.start, b.start) + 1 : 0);
  // Общих строк у пары HEAD с местом пары базы; 0 — не на месте (одна из частей вышла за прежние границы).
  const fit = (clone: JscpdClone, [a, b]: readonly [JscpdFragment, JscpdFragment]) => {
    const straight = within(clone.firstFile, a) && within(clone.secondFile, b) ? shared(clone.firstFile, a) + shared(clone.secondFile, b) : 0;
    const crossed = within(clone.firstFile, b) && within(clone.secondFile, a) ? shared(clone.firstFile, b) + shared(clone.secondFile, a) : 0;
    return Math.max(straight, crossed);
  };
  const candidates = head.duplicates
    .flatMap((clone, h) => moved.map(({ i, pair }) => ({ h, b: i, score: fit(clone, pair) })))
    .filter((c) => c.score > 0)
    .sort((x, y) => y.score - x.score || x.h - y.h || x.b - y.b);
  const inPlace = new Set<number>();
  const used = new Set<number>();
  for (const c of candidates) {
    if (inPlace.has(c.h) || used.has(c.b)) continue;
    inPlace.add(c.h);
    used.add(c.b);
  }
  // Переехавшей старой копией может оказаться только пара базы, которая не нашлась на своём месте: пара, уже оправдавшая
  // свою пару HEAD по месту, второй раз не считается.
  const budget = new Map<string, number>();
  for (const [i, clone] of base.duplicates.entries()) {
    if (!used.has(i) && clone.fragment !== undefined) budget.set(clone.fragment, (budget.get(clone.fragment) ?? 0) + 1);
  }
  const pending = head.duplicates.filter((_, h) => !inPlace.has(h));
  const fresh: JscpdClone[] = [];
  for (const clone of pending) {
    const left = clone.fragment === undefined ? 0 : (budget.get(clone.fragment) ?? 0);
    if (left > 0) budget.set(clone.fragment!, left - 1);
    else fresh.push(clone);
  }
  return fresh.map((clone) => `${where(clone.firstFile)} ↔ ${where(clone.secondFile)} (${clone.tokens} токенов, ${clone.lines} строк)`).sort();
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
  const [, , headFile, diffFile] = args;
  if (command === 'clones' && file && headFile && diffFile) {
    const clones = newClonesSince(asJscpd(readJson(file)), asJscpd(readJson(headFile)), parseDiff(fs.readFileSync(diffFile, 'utf8')));
    if (clones.length === 0) return 0;
    console.error(`gate: изменения — новые копии в тестах (${clones.length}): общую подготовку — в помощник, случаи — в таблицу`);
    for (const clone of clones) console.error(`  ${clone}`);
    return 1;
  }
  console.error('использование: node scripts/hooks/diff-checks.ts coverage <json> [порог] [строк] | clones <база.json> <HEAD.json> <diff>');
  return 2;
}

if (isEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
