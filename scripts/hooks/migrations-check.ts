// Миграции базы — часть гейта (scripts/hooks/gate-infra; ревью s5, пп. 10 и 28; лучшие практики —
// agent-tasks/2026-12-10-code-review/rest/PLAN.md, «D — решения 15.12»):
//   - имя — пять цифр и snake_case (goose, последовательные номера), номера без повторов;
//   - применённая миграция неизменна: файл из базы на месте и тот же — goose её второй раз не прочтёт, и свежая база
//     разошлась бы с боевой (правка схемы — новой миграцией);
//   - номер новой больше наибольшего в базе: goose без allow-missing отказывает пропущенной миграции, и две ветки с одним
//     номером встали бы только на сервере, посреди выкладки;
//   - squawk по разделу Up каждой новой миграции (правила — .squawk.toml): долгие блокировки живой базы.
// База — как у мутаций (chooseBase): pre-push даёт вершину main с GitHub, в Actions — коммит до пуша или origin/main.
//   node scripts/hooks/migrations-check.ts [база]
// squawk берётся из PATH (gate-infra кладёт туда инструменты из tools/lint) или из GATE_SQUAWK.
// Код выхода 1 — красный, 0 — зелёный; строки «gate:» — на stderr, как у остальных частей гейта.
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { isEntry } from './entry.ts';
import { chooseBase } from './gate-mutations.ts';

export const DIR = 'server/internal/migrations';
const NAME = /^(\d{5})_[a-z0-9_]+\.sql$/;

/** Имя файла миграции → id блоба git. */
export type Tree = Map<string, string>;

export interface Verdict {
  problems: string[];
  /** Новые миграции (их нет в базе) по порядку — их смотрит squawk. */
  added: string[];
}

function number(name: string): number | undefined {
  const m = NAME.exec(name);
  return m ? Number(m[1]) : undefined;
}

export function checkMigrations(base: Tree, head: Tree): Verdict {
  const problems: string[] = [];
  const seen = new Map<number, string>();
  for (const name of [...head.keys()].sort()) {
    const n = number(name);
    if (n === undefined) {
      problems.push(`${name}: имя не по образцу 00001_snake_case.sql`);
      continue;
    }
    const other = seen.get(n);
    if (other) problems.push(`${name}: номер уже занят ${other}`);
    else seen.set(n, name);
  }
  for (const [name, blob] of base) {
    if (!head.has(name)) problems.push(`${name}: применённая миграция удалена — схему меняет новая миграция`);
    else if (head.get(name) !== blob) problems.push(`${name}: применённая миграция изменена — правку внести новой миграцией`);
  }
  const last = Math.max(0, ...[...base.keys()].map((name) => number(name) ?? 0));
  const added = [...head.keys()].filter((name) => !base.has(name)).sort();
  for (const name of added) {
    const n = number(name);
    if (n !== undefined && n <= last) {
      problems.push(`${name}: номер не больше последнего в main (${String(last).padStart(5, '0')}) — переименовать в следующий свободный`);
    }
  }
  return { problems, added };
}

/** Только раздел Up: строки вне него заменены пустыми, чтобы номера строк в отчёте squawk совпадали с файлом. */
export function upSection(sql: string): string {
  let inUp = false;
  return sql
    .split('\n')
    .map((line) => {
      // Как разбирает goose: «+goose» убирается, пробелы обрезаются, регистр не важен — «-- +gooseUp» и «-- +goose up»
      // тоже раздел Up.
      const marker = /^--\s*\+goose\s*(up|down)\b/i.exec(line);
      if (marker) {
        inUp = marker[1]?.toLowerCase() === 'up';
        return '';
      }
      return inUp ? line : '';
    })
    .join('\n');
}

export function withoutTransaction(sql: string): boolean {
  return /^--\s*\+goose\s*no\s+transaction\b/im.test(sql);
}

function git(root: string, ...args: string[]) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

/** Файлы миграций в коммите: `git ls-tree -z` — имя и блоб, без рабочей папки. Записи через нулевой байт: имя с
 *  кириллицей иначе пришло бы в кавычках и выпало из проверки. */
export function readTree(root: string, rev: string): Tree {
  const r = git(root, 'ls-tree', '-z', rev, '--', `${DIR}/`);
  if (r.status !== 0) throw new Error(`git ls-tree ${rev}: ${r.stderr.trim()}`);
  const tree: Tree = new Map();
  for (const entry of r.stdout.split('\0')) {
    const [, blob, file] = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
    if (!blob || !file) continue;
    const name = file.slice(DIR.length + 1);
    if (name.endsWith('.sql')) tree.set(name, blob);
  }
  return tree;
}

/** База должна быть в клоне. В Actions клон неглубокий — докачиваем один коммит; на Маке полный клон и общий .git
 *  всех рабочих деревьев: там не докачиваем (fetch с --depth сделал бы его неглубоким), а просим git fetch. */
function haveBase(root: string, base: string, env: NodeJS.ProcessEnv): boolean {
  const present = () => git(root, 'cat-file', '-e', `${base}^{commit}`).status === 0;
  if (present()) return true;
  if (env.GITHUB_ACTIONS !== 'true') return false;
  const want = base === 'origin/main' ? '+refs/heads/main:refs/remotes/origin/main' : base;
  git(root, 'fetch', '--no-tags', '--quiet', '--depth=1', 'origin', want);
  return present();
}

export interface Squawk {
  (file: string, upSql: string, inTransaction: boolean): { status: number | null; output: string };
}

function squawk(root: string, bin: string): Squawk {
  return (file, upSql, inTransaction) => {
    // Обычный отчёт, а не gcc: в gcc squawk считает строки с нуля, и номер расходился бы с файлом. Цвет и ссылки
    // терминала он печатает всегда (NO_COLOR не слушает) — в журнале гейта они только мусор.
    const args = ['--config', '.squawk.toml', '--stdin-filepath', file];
    if (!inTransaction) args.push('--no-assume-in-transaction');
    const r = spawnSync(bin, args, { cwd: root, input: upSql, encoding: 'utf8' });
    if (r.error) return { status: null, output: `${bin}: ${r.error.message}` };
    return { status: r.status, output: stripVTControlCharacters(`${r.stdout}${r.stderr}`).trim() };
  };
}

export function main(args: string[], env: NodeJS.ProcessEnv = process.env, lint?: Squawk): number {
  const say = (s: string) => process.stderr.write(`gate: миграции — ${s}\n`);
  const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
  if (top.status !== 0) {
    say(`не в репозитории git: ${top.stderr.trim()}`);
    return 1;
  }
  const root = top.stdout.trim();
  const chosen = args[0] ? { base: args[0], why: 'из командной строки' } : chooseBase(env);
  let base: Tree = new Map();
  if (chosen.base) {
    if (!haveBase(root, chosen.base, env)) {
      say(`красный: базы ${chosen.base} нет в клоне — git fetch origin и повторить`);
      return 1;
    }
    base = readTree(root, chosen.base);
  } else {
    say(`${chosen.why} — проверены только имена и номера`);
  }
  const verdict = checkMigrations(base, readTree(root, 'HEAD'));
  for (const p of verdict.problems) say(p);
  if (verdict.problems.length > 0) return 1;
  if (!chosen.base) return 0;
  const run = lint ?? squawk(root, env.GATE_SQUAWK || 'squawk');
  let red = false;
  for (const name of verdict.added) {
    const file = `${DIR}/${name}`;
    const shown = git(root, 'show', `HEAD:${file}`);
    if (shown.status !== 0) throw new Error(`git show HEAD:${file}: ${shown.stderr.trim()}`);
    const up = upSection(shown.stdout);
    // Раздела Up не нашлось — squawk получил бы пустоту и промолчал, а goose такой файл исполнит или отвергнет.
    if (up.trim() === '') {
      red = true;
      say(`${name}: нет раздела «-- +goose Up» с SQL — проверять нечего`);
      continue;
    }
    const r = run(file, up, !withoutTransaction(shown.stdout));
    if (r.status !== 0) {
      red = true;
      say(`${name}: squawk нашёл опасное для живой базы (исключение — «-- squawk-ignore <правило>» с причиной):`);
      process.stderr.write(`${r.output}\n`);
    }
  }
  if (red) return 1;
  say(verdict.added.length > 0 ? `новых ${verdict.added.length}, зелёный (${chosen.why})` : `новых нет (${chosen.why})`);
  return 0;
}

if (isEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
