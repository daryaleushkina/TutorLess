// Покрытие приложения Apple по строкам — в Cobertura для diff-cover (scripts/hooks/gate-diff-cover). Его зовёт
// gate-apple после прогона на iPhone:
//   node scripts/hooks/xccov-cobertura.ts <xccov --report --json> <xccov --archive --json> <корень репозитория> > apple.xml
// Только файлы цели GrePrep.app — та же граница, что у порога покрытия в gate-apple (клиент договора и тесты не
// считаются); файлы вне репозитория (сгенерированные Xcode в DerivedData) — тоже нет.
// Почему Cobertura, а не LCOV: diff-cover 12 не принимает LCOV и XML в одном прогоне, а Go, веб и Android — XML.
import fs from 'node:fs';
import path from 'node:path';
import { isEntry } from './entry.ts';

const TARGET = 'GrePrep.app';

/** xccov view --report --json: цели и их файлы. */
export interface XccovReport {
  targets: { name: string; files: { path: string }[] }[];
}

/** xccov view --archive --json: путь файла → строки; у исполняемой строки есть число выполнений. */
export type XccovArchive = Record<string, { line: number; isExecutable: boolean; executionCount?: number }[]>;

/** Ссылки в пути (/tmp → /private/tmp) не должны выводить файл «за пределы» репозитория. */
const real = (file: string) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toCobertura(report: XccovReport, archive: XccovArchive, root: string): string {
  const own = new Set(report.targets.filter((t) => t.name === TARGET).flatMap((t) => t.files.map((f) => f.path)));
  const classes: string[] = [];
  let valid = 0;
  let covered = 0;
  for (const [file, lines] of Object.entries(archive).sort(([a], [b]) => a.localeCompare(b))) {
    const relative = path.relative(root, real(file));
    if (!own.has(file) || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const executable = lines.filter((l) => l.isExecutable).sort((a, b) => a.line - b.line);
    valid += executable.length;
    covered += executable.filter((l) => (l.executionCount ?? 0) > 0).length;
    const rows = executable.map((l) => `          <line number="${l.line}" hits="${l.executionCount ?? 0}"/>`);
    const name = escape(relative.split(path.sep).join('/'));
    classes.push(`      <class name="${name}" filename="${name}">\n        <lines>\n${rows.join('\n')}\n        </lines>\n      </class>`);
  }
  return [
    '<?xml version="1.0" ?>',
    `<coverage lines-valid="${valid}" lines-covered="${covered}" version="xccov">`,
    `  <sources>\n    <source>${escape(root)}</source>\n  </sources>`,
    `  <packages>\n    <package name="${TARGET}">\n    <classes>`,
    ...classes,
    '    </classes>\n    </package>\n  </packages>',
    '</coverage>',
    '',
  ].join('\n');
}

function isReport(value: unknown): value is XccovReport {
  if (typeof value !== 'object' || value === null || !('targets' in value) || !Array.isArray(value.targets)) return false;
  return value.targets.every((t: unknown) => typeof t === 'object' && t !== null && 'files' in t && Array.isArray(t.files));
}

if (isEntry(import.meta.url)) {
  const [reportFile, archiveFile, root] = process.argv.slice(2);
  if (!reportFile || !archiveFile || !root) {
    console.error('использование: node scripts/hooks/xccov-cobertura.ts <report.json> <archive.json> <корень>');
    process.exit(2);
  }
  const report: unknown = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  const archive: unknown = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
  if (!isReport(report) || typeof archive !== 'object' || archive === null || Array.isArray(archive)) {
    console.error('xccov-cobertura: не тот формат xccov — ждали targets[].files[].path и словарь файл → строки');
    process.exit(1);
  }
  process.stdout.write(toCobertura(report, archive as XccovArchive, fs.realpathSync(root)));
}
