#!/usr/bin/env node
// Диспетчер охраны TutorLess для настроек пользователя Claude Code (~/.claude/settings.json) — решение Даши 10.12.2026.
// Зачем: хуки block-no-verify и protect-gates подключены в .claude/settings.json проекта, а Claude Code берёт настройки
// проекта из папки, где запущена сессия. Сессии техлида и ревью стартуют из ~/work/tutorless, где .claude нет, — и охрана
// гейта в них не действовала (ревью 10.12.2026, agent-tasks/2026-12-10-code-review/s6/security.md, находка 1).
// Что делает: читает вход хука PreToolUse, находит checkout TutorLess, к которому относится действие, и запускает хук
// этого checkout (node <корень>/.claude/hooks/<хук>.mjs) с тем же входом и CLAUDE_PROJECT_DIR=<корень>; отдаёт его
// stdout, stderr и код выхода. Checkout ищется:
//   • Edit/Write/MultiEdit — по tool_input.file_path и тому, куда ведёт ссылка; у файла с жёсткими ссылками — ещё и
//     по cwd, как у Bash (какое из имён файла в TutorLess, по пути не видно);
//   • Bash — по cd <путь> в начале команды, git -C <путь>, путям в команде (и тому, куда ведут ссылки) и cwd; cwd — папка-родитель деревьев
//     (сама не репозиторий, как ~/work/tutorless) — берётся её дочерний checkout TutorLess.
// TutorLess узнаётся по origin daryaleushkina/TutorLess (TutorLess-content — не он) и по самим хукам в .claude/hooks.
// Не TutorLess — молча 0: в других проектах Даши диспетчер ничего не делает. Сессия запущена из checkout TutorLess, чей
// .claude/settings.json уже подключает этот хук к этому инструменту, — тоже 0: хук проекта и так идёт.
// protect-gates не спрашивает (решение Даши 13.12.2026: «НИКОГДА не запрашивай» разрешения): вопрос хука любого checkout,
// даже старой версии в неперебазированном дереве, диспетчер не отдаёт Claude Code, а пишет строкой в журнал правок гейта
// (journalPath: <папка над деревьями>/agent-tasks/gate-edits.log). Блок block-no-verify (код 2) отдаёт как есть: это
// остановка агента, а не окно Даше.
// Сбой самого диспетчера (нет git, хук упал или завис) — 0 и одна строка в stderr: он не должен ломать работу. Нет node —
// то же, это проверяет команда хука из install.sh.
// Ставится копией: tools/dev/claude-guard/install.sh; после правки этого файла — запустить его снова. Тест — рядом.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOOKS = new Set(['block-no-verify', 'protect-gates']);
const ORIGIN = /[/:]daryaleushkina\/tutorless(?:\.git)?\/?$/i;
const CHILD = 'TutorLess';
const HOOK_TIMEOUT_MS = 10_000;
const MAX_PATHS = 32;

/**
 * @typedef {{ status: number, stdout: string, stderr: string }} Result
 * @typedef {{ cwd?: unknown, tool_name?: unknown, tool_input?: { file_path?: unknown, command?: unknown } }} HookInput
 */

class GuardFailure extends Error {}

const OK = /** @type {Result} */ ({ status: 0, stdout: '', stderr: '' });
const fail = (/** @type {string} */ why) => ({ status: 0, stdout: '', stderr: `tutorless-guard: ${why.replace(/\s+/g, ' ')} — охрана TutorLess пропущена\n` });
const isDir = (/** @type {string} */ p) => {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    // ENOTDIR через файл .git рабочего дерева, ELOOP на петле ссылок.
    return false;
  }
};
// ~, $HOME и ${HOME} в начале пути — домашняя папка (обзор 13.12.2026: cd "$HOME/…/TutorLess" && … не находил checkout).
const expandHome = (/** @type {string} */ p) => {
  const value = p.replace(/^\$\{?HOME\}?(?=\/|$)/, '~');
  return value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
};
const unquote = (/** @type {string} */ s) => s.replace(/^(['"])(.*)\1$/, '$2');

/**
 * Журнал правок гейта: GATE_EDITS_LOG; иначе <папка над деревьями>/agent-tasks/gate-edits.log, если такая папка есть
 * (как ~/work/tutorless/agent-tasks), иначе <общая папка git>/gate-edits.log. Общий для всех деревьев одного репозитория.
 * @param {string} root — корень checkout
 */
export function journalPath(root, env = process.env) {
  if (env.GATE_EDITS_LOG) return env.GATE_EDITS_LOG;
  const common = git(['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir']) || path.join(root, '.git');
  const tasks = path.join(path.dirname(path.dirname(common)), 'agent-tasks');
  return isDir(tasks) ? path.join(tasks, 'gate-edits.log') : path.join(common, 'gate-edits.log');
}

/**
 * Строка журнала: когда, какая сессия, дерево, инструмент, что (файл или команда) и почему это правка гейта.
 * @param {string} root @param {HookInput & { session_id?: unknown }} input @param {string} reason @param {string} by
 */
export function writeJournal(root, input, reason, by, env = process.env) {
  const tool = input.tool_input ?? {};
  const target = typeof tool.file_path === 'string' ? tool.file_path : typeof tool.command === 'string' ? tool.command : '';
  const entry = {
    time: new Date().toISOString(),
    by,
    session: typeof input.session_id === 'string' ? input.session_id : null,
    tree: path.basename(root),
    cwd: typeof input.cwd === 'string' ? input.cwd : null,
    tool: typeof input.tool_name === 'string' ? input.tool_name : null,
    target: target.slice(0, 2000),
    reason: reason.slice(0, 1000),
  };
  fs.appendFileSync(journalPath(root, env), `${JSON.stringify(entry)}\n`);
}

/** Причина вопроса из вывода protect-gates (старой версии) или null. */
function askReason(stdout) {
  try {
    const out = JSON.parse(stdout)?.hookSpecificOutput;
    return out?.permissionDecision === 'ask' ? String(out.permissionDecisionReason ?? '') : null;
  } catch {
    return null;
  }
}

/** Корень git-репозитория, в котором лежит путь (файла может ещё не быть), или null. Без запуска git — быстро. */
export function repoRoot(target) {
  let dir = target;
  while (!isDir(dir)) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  dir = fs.realpathSync.native(dir);
  const inGit = /^(.*?)\/\.git(?:\/|$)/.exec(dir);
  if (inGit) dir = inGit[1] || '/';
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

function git(args) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const r = spawnSync('git', args, { encoding: 'utf8', timeout: 3000, env });
  if (r.error) throw new GuardFailure(`git не запускается (${/** @type {NodeJS.ErrnoException} */ (r.error).code ?? r.error.message})`);
  return r.status === 0 ? r.stdout.trim() : '';
}

/** Checkout TutorLess с этим хуком: хук и AGENTS.md на месте, origin — daryaleushkina/TutorLess. Сначала диск, git — потом. */
function tutorLessCheck(hook) {
  const seen = new Map();
  return (/** @type {string} */ root) => {
    if (!seen.has(root)) {
      const marked = fs.existsSync(path.join(root, '.claude/hooks', `${hook}.mjs`)) && fs.existsSync(path.join(root, 'AGENTS.md'));
      seen.set(root, marked && ORIGIN.test(git(['-C', root, 'remote', 'get-url', 'origin'])));
    }
    return seen.get(root);
  };
}

/** Подходит ли matcher записи PreToolUse к инструменту: пусто и * — ко всем, иначе регулярка по имени целиком (A|B). */
export function matcherCovers(matcher, tool) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return false;
  }
}

/** Сессия запущена из checkout TutorLess, и его .claude/settings.json уже зовёт этот хук для этого инструмента. */
function projectRunsHook(projectDir, hook, tool, isTutorLess) {
  if (!projectDir) return false;
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(path.join(projectDir, '.claude/settings.json'), 'utf8'));
  } catch {
    return false;
  }
  const entries = settings?.hooks?.PreToolUse;
  if (!Array.isArray(entries)) return false;
  const runs = entries.some(
    (entry) =>
      entry &&
      matcherCovers(entry.matcher, tool) &&
      Array.isArray(entry.hooks) &&
      entry.hooks.some((/** @type {{ command?: unknown }} */ h) => typeof h?.command === 'string' && h.command.includes(`.claude/hooks/${hook}.mjs`)),
  );
  if (!runs) return false;
  const root = repoRoot(projectDir);
  return root !== null && isTutorLess(root);
}

/** Куда ведёт цепочка символических ссылок (до 8 звеньев, висячая — тоже) или null. */
function linkTarget(abs) {
  let current = abs;
  for (let hop = 0; hop < 8; hop++) {
    try {
      if (!fs.lstatSync(current).isSymbolicLink()) break;
      current = path.resolve(path.dirname(current), fs.readlinkSync(current));
    } catch {
      break;
    }
  }
  return current === abs ? null : current;
}

/** Путь и, если это символическая ссылка, — то, куда она ведёт: правка через ссылку правит файл за ней. */
const withLink = (/** @type {string} */ abs) => {
  const link = linkTarget(abs);
  return link ? [abs, link] : [abs];
};

/**
 * Пути, по которым ищется checkout: для Bash — cd в начале, git -C, пути в команде; cwd — отдельно. Ссылки — с тем,
 * куда они ведут (обзор 11.12.2026, находка 10). shared — у файла правки несколько жёстких ссылок: какая из них в
 * TutorLess, по пути не видно, и checkout ищется ещё и по папке сессии, как для Bash.
 */
function targets(input, cwd) {
  const tool = input.tool_input ?? {};
  if (typeof tool.file_path === 'string' && tool.file_path) {
    const file = path.resolve(cwd, expandHome(tool.file_path));
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return { paths: withLink(file), lead: null, bash: false, shared: Boolean(stat?.isFile() && stat.nlink > 1) };
  }
  const command = typeof tool.command === 'string' ? tool.command : '';
  const paths = [];
  const leadMatch = /^\s*(?:cd|pushd)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|]+)/.exec(command);
  const lead = leadMatch ? path.resolve(cwd, expandHome(unquote(leadMatch[1] ?? ''))) : null;
  if (lead) paths.push(lead);
  const base = lead ?? cwd;
  for (const m of command.matchAll(/\bgit\s+(?:-[^\sC]\S*\s+)*-C\s+("[^"]*"|'[^']*'|[^\s;&|]+)/g)) paths.push(path.resolve(base, expandHome(unquote(m[1] ?? ''))));
  for (const token of command.split(/[\s"'`;|&<>()=:]+/)) {
    if (paths.length >= MAX_PATHS) break;
    if (!token || token.replace(/^\$\{?HOME\}?(?=\/|$)/, '').includes('$') || !(token.includes('/') || token.startsWith('~'))) continue;
    paths.push(...withLink(path.resolve(base, expandHome(token))));
  }
  return { paths, lead, bash: true, shared: false };
}

/** Корень checkout TutorLess, к которому относится действие, или null. */
export function findCheckout(input, isTutorLess) {
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const { paths, lead, bash, shared } = targets(input, cwd);
  let sawRepo = false;
  for (const p of paths) {
    const root = repoRoot(p);
    if (!root) continue;
    if (isTutorLess(root)) return root;
    sawRepo = true;
  }
  if (!bash && !shared) return null;
  if (shared) sawRepo = false;
  // cd <репозиторий> в начале: команда идёт там, а не в cwd.
  if (!(lead && repoRoot(lead))) {
    const root = repoRoot(cwd);
    if (root && isTutorLess(root)) return root;
    sawRepo ||= root !== null;
  }
  if (sawRepo) return null;
  // cwd — папка-родитель деревьев (~/work/tutorless): её дочерний checkout.
  const child = path.join(cwd, CHILD);
  const root = isDir(child) ? repoRoot(child) : null;
  return root && root === fs.realpathSync.native(child) && isTutorLess(root) ? root : null;
}

/**
 * Чьему дереву строка журнала о вопросе старого хука. Хук запущен из checkout root (CLAUDE_PROJECT_DIR=root), и правку
 * другого дерева он помечает « (дерево <имя>)»: cp TutorLess/… TutorLess-x/… из папки над деревьями — правка
 * TutorLess-x, хотя checkout нашёлся по пути источника (обзор 14.12.2026). Общая папка git (.git/…, кроме
 * .git/worktrees/…) действует на все деревья — строка и дереву, из которого шла команда.
 * @param {string} reason @param {string} root @param {HookInput} input @param {(root: string) => boolean} isTutorLess
 * @returns {string[]}
 */
export function journalRoots(reason, root, input, isTutorLess) {
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const roots = [root];
  const name = /\s\(дерево ([^()\s/]+)\)/.exec(reason)?.[1];
  if (name && name !== path.basename(root)) {
    // Дерево с этим именем — среди путей команды, иначе рядом с root (деревья лежат в одной папке).
    const candidates = [...targets(input, cwd).paths.map(repoRoot), path.join(path.dirname(root), name)];
    const tree = candidates.find((c) => c !== null && path.basename(c) === name && isDir(c) && isTutorLess(fs.realpathSync.native(c)));
    if (tree) roots[0] = fs.realpathSync.native(tree);
  }
  // Старый хук останавливается на первой цели (cp a TutorLess/…; cp b TutorLess-x/…), а какие пути команды пишутся,
  // диспетчер не разбирает: строка каждому checkout TutorLess, названному путём в команде. Лишняя строка дереву
  // источника лучше пропущенной у дерева цели (обзор 14.12.2026).
  for (const named of targets(input, cwd).paths.map(repoRoot)) {
    if (named && !roots.includes(named) && isTutorLess(named)) roots.push(named);
  }
  // Общая папка git: ещё checkout хука и папки команды — echo x > ../TutorLess/.git/hooks/pre-push из TutorLess-x
  // находит checkout TutorLess по пути, а правка действует и на TutorLess-x.
  if (/(?:^|\s)\.git(?:\/(?!worktrees\/)|\s|$)/.test(reason)) {
    for (const from of [root, repoRoot(cwd)]) {
      if (from && !roots.includes(from) && isTutorLess(from)) roots.push(from);
    }
  }
  return roots;
}

/**
 * Одна проверка: хук, сырой вход хука, окружение → что вывести и с каким кодом выйти.
 * @param {string} hook
 * @param {string} raw
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Result}
 */
export function main(hook, raw, env = process.env) {
  if (!HOOKS.has(hook)) return fail(`неизвестный хук «${hook}» (ждём ${[...HOOKS].join(' или ')})`);
  /** @type {HookInput} */
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return OK;
  }
  if (!input || typeof input !== 'object') return OK;
  const tool = typeof input.tool_name === 'string' ? input.tool_name : '';
  try {
    const isTutorLess = tutorLessCheck(hook);
    if (projectRunsHook(env.CLAUDE_PROJECT_DIR, hook, tool, isTutorLess)) return OK;
    const root = findCheckout(input, isTutorLess);
    if (!root) return OK;
    const r = spawnSync(process.execPath, [path.join(root, '.claude/hooks', `${hook}.mjs`)], {
      input: raw,
      encoding: 'utf8',
      cwd: root,
      env: { ...env, CLAUDE_PROJECT_DIR: root },
      timeout: HOOK_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.error) return fail(`хук ${hook} из ${root} не отработал (${/** @type {NodeJS.ErrnoException} */ (r.error).code ?? r.error.message})`);
    if (r.status === null) return fail(`хук ${hook} из ${root} прерван (${r.signal ?? 'сигнал'})`);
    const reason = hook === 'protect-gates' ? askReason(r.stdout) : null;
    if (reason !== null) {
      try {
        for (const tree of journalRoots(reason, root, input, isTutorLess)) writeJournal(tree, input, reason, 'tutorless-guard', env);
      } catch (error) {
        return { status: 0, stdout: '', stderr: `tutorless-guard: журнал правок гейта не записан (${error instanceof Error ? error.message : String(error)})\n` };
      }
      return { status: 0, stdout: '', stderr: r.stderr };
    }
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  const finish = (/** @type {Result} */ result) => {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    // exitCode, а не exit(): вывод в канал на macOS пишется асинхронно и не должен обрезаться.
    process.exitCode = result.status;
  };
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('error', (error) => finish(fail(`вход не прочитан (${error.message})`)));
  process.stdin.on('end', () => {
    try {
      finish(main(process.argv[2] ?? '', Buffer.concat(chunks).toString('utf8')));
    } catch (error) {
      finish(fail(error instanceof Error ? error.message : String(error)));
    }
  });
}
