// Куда пишет shell-команда — для protect-gates.mjs (правка охраняемых файлов через Bash) и block-no-verify.mjs
// (chmod и rm у git-хуков). Ревью 10.12.2026 (s6/security.md, находки 2 и 5): правка через Bash обходила охрану.
// Это эвристика без исполнения, разбор — тот же сканер shell-scan.cjs, что у block-no-verify. Ложное «пишет»
// допустимо (хук только спросит Дашу), ложное «не пишет» на очевидных формах — нет. Не видно: содержимое скриптов
// (python x.py, sh x.sh, patch < x.diff, git apply), пути, собранные кодом по частям, и правки командами git,
// которые путей не называют (merge, rebase, reset, stash).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createBudget, scanShell } = require('./shell-scan.cjs');

/**
 * @typedef {{ value: string, raw?: string, dynamic?: boolean }} Word
 * @typedef {{ dir: string | null, dirText: string }} Place
 * @typedef {object} WriteTarget
 * @property {string} op — чем пишет: '>', 'sed -i', 'cp', 'chmod', 'git checkout'…
 * @property {string} value — слово после снятия кавычек
 * @property {boolean} dynamic — в слове подстановка ($x, $(…)): путь заранее не известен
 * @property {string | null} dir — папка, от которой считать относительный путь; null — не известна (cd "$X")
 * @property {string} dirText — та же папка текстом, как в команде: для поиска по тексту, когда dir не известна
 * @property {'target' | 'source' | 'dest' | 'read'} role — read: источник копии (cp), сам файл не меняется
 * @property {boolean} recursive
 * @property {string} [mode] — режим chmod
 * @typedef {{ text: string, dir: string | null }} OpaqueWrite
 * @typedef {{ targets: WriteTarget[], opaque: OpaqueWrite[], tooComplex: boolean }} WriteScan
 */

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETER = /^(?:python[0-9.]*|pypy[0-9.]*|perl[0-9.]*|node|nodejs|ruby[0-9.]*|deno|bun|php[0-9.]*|osascript|lua[0-9.]*|tclsh|pwsh|powershell|rscript|julia|awk|gawk|mawk|nawk)$/;
const DELETE = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash']);
const COPY = new Set(['cp', 'gcp', 'install', 'ginstall', 'ln', 'gln', 'rsync', 'ditto', 'scp']);
const MOVE = new Set(['mv', 'gmv']);
const EDITORS = new Set(['ed', 'ex', 'vi', 'vim', 'nvim', 'nano', 'emacs', 'pico', 'mg']);
const WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'ionice', 'timeout', 'gtimeout', 'stdbuf', 'caffeinate', 'arch', 'sudo', 'doas', 'env', 'xargs', 'unbuffer', 'chronic']);
// Опции обёрток с отдельным значением: sudo -u user, xargs -I {}, env -u NAME …
const WRAPPER_VALUES = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-T', '-R', '-D', '-U']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P']),
  nice: new Set(['-n']),
  ionice: new Set(['-c', '-n', '-p']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  gtimeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  xargs: new Set(['-I', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '-J', '-R', '-S']),
  caffeinate: new Set(['-t', '-w']),
  exec: new Set(['-a']),
  time: new Set(['-f', '-o']),
};
// Код интерпретатора, который пишет в файлы или зовёт другие программы (тогда возможно всё).
const WRITE_API = new RegExp(
  [
    String.raw`\bopen\w*\s*\(\s*[^,()]+,\s*(?:mode\s*=\s*)?[rbt]*['"][rbt]*[wax+]`, // python open(p, 'w'), fs.openSync(p, 'a')
    String.raw`\bopen\b[^;\n]*?['"]\s*(?:>|\+<|\|)`, // perl open(F, '>', p), open(F, ">p")
    String.raw`\b(?:write|append)\w*\s*\(`, // writeFileSync, write_text, appendFile, f.write(
    String.raw`\b(?:copy|cp|rename|move|unlink|remove|rm|rmdir|rmtree|truncate|chmod|chown|symlink|link|utime)\w*\s*\(`,
    String.raw`\b(?:system|exec\w*|spawn\w*|popen\w*)\s*\(`,
    String.raw`\bshutil\.|\bsubprocess\b|\bchild_process\b|\bcreateWriteStream\b|\bsysopen\b|\bFile\.(?:write|open)|\bIO\.write`,
    String.raw`\bprint[^;\n]*>`, // awk: print > "file"
  ].join('|'),
);

const basename = (/** @type {string} */ value) => value.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
const isOption = (/** @type {Word} */ word) => word.value.startsWith('-') && word.value !== '-';

/** ~ и ~/… — домашняя папка; ~user не разворачиваем. */
export function expandTilde(value, home = os.homedir()) {
  if (value === '~') return home;
  if (value.startsWith('~/')) return path.join(home, value.slice(2));
  return value;
}

/** Склейка пути текстом (без диска): для папки, которую задала подстановка, — cd "$ROOT/scripts". */
export function joinText(base, value) {
  if (!base || value.startsWith('/') || value.startsWith('~')) return value;
  return `${base.replace(/\/+$/, '')}/${value}`;
}

/**
 * Куда пишет команда.
 * @param {string} command
 * @param {string | null | undefined} cwd — папка, в которой она запущена
 * @returns {WriteScan}
 */
export function shellWrites(command, cwd) {
  /** @type {WriteScan} */
  const out = { targets: [], opaque: [], tooComplex: false };
  if (typeof command !== 'string' || !command) return out;
  const start = { dir: cwd ? path.resolve(cwd) : null, dirText: cwd ?? '' };
  const budget = createBudget(command.length);
  try {
    scanText(command, start, out, budget, 0, command);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    out.tooComplex = true;
  }
  // `>| файл`: сканер принимает | за конвейер и теряет цель перенаправления.
  for (const m of command.matchAll(/>\|\s*([^\s;&|<>()]+)/g)) {
    const raw = m[1] ?? '';
    add(out, '>|', { value: raw.replace(/^['"]|['"]$/g, ''), dynamic: /[$`]/.test(raw) }, start, 'target');
  }
  return out;
}

/** @param {WriteScan} out @param {string} op @param {Word} word @param {Place} place @param {WriteTarget['role']} role */
function add(out, op, word, place, role, extra = {}) {
  const dynamic = Boolean(word.dynamic) || word.value.includes('\u0000');
  out.targets.push({ op, value: word.value, dynamic, dir: place.dir, dirText: place.dirText, role, recursive: false, ...extra });
}

function scanText(text, place, out, budget, depth, top) {
  if (depth > 8) {
    out.opaque.push({ text, dir: place.dir });
    return;
  }
  const { commands } = scanShell(text, budget);
  let here = { ...place };
  for (const command of commands) {
    if (command.scopeExit) continue;
    for (const nested of command.nested) scanText(nested, here, out, budget, depth + 1, top);
    for (const redirect of command.redirects) {
      const op = redirect.operator;
      if (op === '>' || op === '>>' || (op === '>&' && !/^(?:\d+|-)$/.test(redirect.word.value))) add(out, op, redirect.word, here, 'target');
    }
    const { words, fromStdin, dir } = unwrap(command.words, here);
    if (dir) here = dir;
    if (!words.length) continue;
    const name = basename(words[0].value);
    if (name === 'cd' || name === 'pushd') {
      here = changeDir(here, words.slice(1));
      continue;
    }
    const writes = classify(name, words, command, here, out, budget, depth, top);
    // xargs и find -exec: цели приходят со входа — смотреть все пути команды целиком.
    if (writes && fromStdin) out.opaque.push({ text: top, dir: place.dir });
  }
}

/** Снимает обёртки (sudo, env, xargs, nohup…) и присваивания перед командой. */
function unwrap(words, place) {
  let i = 0;
  let fromStdin = false;
  /** @type {Place | null} */
  let dir = null;
  while (i < words.length) {
    const word = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word.raw ?? word.value)) {
      i++;
      continue;
    }
    const name = basename(word.value);
    if (!WRAPPERS.has(name)) break;
    i++;
    if (name === 'xargs') fromStdin = true;
    const values = WRAPPER_VALUES[name];
    while (i < words.length && isOption(words[i])) {
      const option = words[i].value;
      i++;
      if (option === '--') break;
      if (values?.has(option)) {
        if (name === 'env' && (option === '-C' || option === '--chdir') && words[i]) dir = changeDir(dir ?? place, [words[i]]);
        i++;
      }
    }
    if ((name === 'timeout' || name === 'gtimeout') && i < words.length) i++; // срок
  }
  return { words: words.slice(i), fromStdin, dir };
}

/** cd: литерал — новая папка; подстановка — папка не известна, но её текст запоминаем. */
function changeDir(place, args) {
  const arg = args.find((word) => !/^-[LPe@]+$/.test(word.value));
  if (!arg) return { dir: os.homedir(), dirText: '~' };
  if (arg.value === '-') return { dir: null, dirText: place.dirText };
  const dynamic = Boolean(arg.dynamic) || arg.value.includes('\u0000');
  const value = expandTilde(arg.value);
  const dirText = joinText(place.dirText, value);
  if (dynamic) return { dir: null, dirText };
  if (path.isAbsolute(value)) return { dir: path.resolve(value), dirText };
  return { dir: place.dir === null ? null : path.resolve(place.dir, value), dirText };
}

/** Пути команды: всё, что не опция. */
const operands = (/** @type {Word[]} */ args) => args.filter((word) => !isOption(word));

/**
 * Пишет ли команда и куда. Возвращает true для команд, которые пишут (даже если цели не видны).
 * @returns {boolean}
 */
function classify(name, words, command, place, out, budget, depth, top) {
  const args = words.slice(1);
  const optionValues = (/** @type {RegExp} */ flag) => args.flatMap((word, i) => (flag.test(word.value) && args[i + 1] ? [args[i + 1]] : []));
  const targets = (/** @type {string} */ op, /** @type {Word[]} */ list, extra = {}) => {
    for (const word of list) add(out, op, word, place, 'target', extra);
    return true;
  };
  if (name === 'sed' || name === 'gsed' || name === 'yq') {
    if (!args.some((word) => /^-[A-Za-z]*i/.test(word.value) || /^--in-?place/.test(word.value))) return false;
    return targets(`${name} -i`, operands(args));
  }
  if ((name === 'perl' || name === 'ruby') && args.some((word) => /^-[A-Za-z0-9]*i/.test(word.value))) return targets(`${name} -i`, operands(args));
  if (name === 'tee' || name === 'sponge') return targets(name, operands(args));
  if (COPY.has(name) || MOVE.has(name)) {
    const list = operands(args);
    const explicit = [...optionValues(/^(?:-t|--target-directory)$/), ...args.filter((w) => w.value.startsWith('--target-directory=')).map((w) => ({ ...w, value: w.value.slice('--target-directory='.length) }))];
    const dest = explicit.length ? explicit : list.slice(-1);
    const sources = explicit.length ? list.filter((w) => !explicit.includes(w)) : list.slice(0, -1);
    for (const word of sources) add(out, name, word, place, MOVE.has(name) ? 'source' : 'read');
    for (const word of dest) add(out, name, word, place, 'dest');
    return true;
  }
  if (DELETE.has(name)) return targets(name, operands(args), { recursive: args.some((w) => /^-[A-Za-z]*[rR]/.test(w.value) || w.value === '--recursive') });
  if (name === 'truncate') return targets(name, operands(args));
  if (name === 'dd') return targets(name, args.filter((w) => w.value.startsWith('of=')).map((w) => ({ ...w, value: w.value.slice(3) })));
  if (name === 'chmod' || name === 'chown' || name === 'chgrp' || name === 'chflags') {
    let i = 0;
    while (i < args.length && (/^-[RfvhHLPEN]+$/.test(args[i].value) || args[i].value === '--')) i++;
    const flags = args.slice(0, i).map((w) => w.value).join('');
    const mode = args[i]?.value;
    return targets(name, args.slice(i + 1), { recursive: flags.includes('R'), ...(name === 'chmod' && mode !== undefined ? { mode } : {}) });
  }
  if (name === 'curl' || name === 'wget') return targets(name, optionValues(/^(?:-o|--output|-O|--output-document)$/));
  if (EDITORS.has(name)) return targets(name, operands(args));
  if (name === 'git') return gitWrites(args, place, out);
  if (name === 'npm' || name === 'pnpm' || name === 'yarn') {
    const pkg = args.findIndex((w) => w.value === 'pkg');
    if (pkg < 0 || !['set', 'delete', 'fix'].includes(args[pkg + 1]?.value ?? '')) return false;
    const prefix = optionValues(/^(?:--prefix|-C|--dir)$/)[0];
    const where = prefix ? changeDir(place, [prefix]) : place;
    add(out, `${name} pkg`, { value: 'package.json' }, where, 'target');
    return true;
  }
  if (name === 'find') return findWrites(args, command, place, out, budget, depth, top);
  if (SHELLS.has(name)) return shellCodeWrites(args, command, place, out, budget, depth, top);
  if (name === 'eval') {
    scanText(args.map((w) => w.value).join(' '), place, out, budget, depth + 1, top);
    return false;
  }
  if (INTERPRETER.test(name)) return interpreterWrites(name, args, command, place, out);
  return false;
}

function gitWrites(args, place, out) {
  let i = 0;
  let here = place;
  for (; i < args.length && isOption(args[i]); i++) {
    const option = args[i].value;
    if (option === '-C' && args[i + 1]) here = changeDir(here, [args[i + 1]]);
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path'].includes(option)) i++;
  }
  const sub = args[i]?.value ?? '';
  if (!['checkout', 'restore', 'rm', 'mv'].includes(sub)) return false;
  // git restore --staged (без --worktree) трогает только индекс: файлы на месте, в коммит идёт прежнее. git rm --cached
  // файл тоже оставляет, но коммит его удалит — это отдельная операция: protect-gates спрашивает, block-no-verify — нет
  // (хук на диске работает).
  const flags = args.slice(i + 1).map((w) => w.value);
  const staged = flags.some((f) => f === '--staged' || /^-[A-Za-z]*S/.test(f)) && !flags.some((f) => f === '--worktree' || /^-[A-Za-z]*W/.test(f));
  if (sub === 'restore' && staged) return false;
  const op = sub === 'rm' && flags.includes('--cached') ? 'git rm --cached' : `git ${sub}`;
  // Магия путей git (:/путь, :(icase)путь) — снимаем, путь остаётся.
  const list = operands(args.slice(i + 1)).map((w) => ({ ...w, value: w.value.replace(/^:(?:\([^)]*\)|[!^/]*)/, '') }));
  if (sub === 'mv') {
    for (const word of list.slice(0, -1)) add(out, 'git mv', word, here, 'source');
    for (const word of list.slice(-1)) add(out, 'git mv', word, here, 'dest');
    return true;
  }
  for (const word of list) add(out, op, word, here, 'target');
  return true;
}

function findWrites(args, command, place, out, budget, depth, top) {
  const starts = [];
  for (const word of args) {
    if (/^[-(!]/.test(word.value)) break;
    starts.push(word);
  }
  const roots = starts.length ? starts : [{ value: '.' }];
  let writes = false;
  if (args.some((w) => w.value === '-delete')) {
    for (const word of roots) add(out, 'find -delete', word, place, 'target', { recursive: true });
    writes = true;
  }
  const exec = args.findIndex((w) => /^-(?:exec|execdir|ok|okdir)$/.test(w.value));
  if (exec >= 0) {
    let end = args.findIndex((w, i) => i > exec && (w.value === ';' || w.value === '+'));
    if (end < 0) end = args.length;
    const inner = args.slice(exec + 1, end);
    // {} — найденные файлы: подставляем начальные папки find (рекурсивно).
    const expanded = inner.flatMap((w) => (w.value === '{}' ? roots : [w]));
    const probe = { targets: [], opaque: [], tooComplex: false };
    const innerName = basename(inner[0]?.value ?? '');
    if (innerName && classify(innerName, expanded, { ...command, redirects: [], pipeFrom: null }, place, probe, budget, depth + 1, top)) {
      for (const target of probe.targets) out.targets.push({ ...target, recursive: true });
      out.opaque.push(...probe.opaque);
      writes = true;
    }
  }
  return writes;
}

function shellCodeWrites(args, command, place, out, budget, depth, top) {
  let code = null;
  for (let i = 0; i < args.length; i++) {
    const option = args[i].value;
    if (option === '--') break;
    if (!/^[-+]/.test(option)) break;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(option)) {
      code = args.slice(i + 1).find((w) => !/^[-+]/.test(w.value))?.value ?? null;
      break;
    }
  }
  if (code !== null) {
    scanText(code, place, out, budget, depth + 1, top);
    return false;
  }
  let fed = false;
  for (const redirect of command.redirects) {
    if (redirect.operator === '<<<') scanText(redirect.word.value, place, out, budget, depth + 1, top);
    else if (redirect.operator === '<<' || redirect.operator === '<<-') scanText(redirect.body, place, out, budget, depth + 1, top);
    else continue;
    fed = true;
  }
  // `… | sh`: код приходит из конвейера — смотреть все пути команды.
  if (!fed && command.pipeFrom && !operands(args).length) {
    out.opaque.push({ text: top, dir: place.dir });
    return true;
  }
  return false;
}

function interpreterWrites(name, args, command, place, out) {
  const code = [];
  for (let i = 0; i < args.length; i++) {
    if (/^(?:-[A-Za-z]*[ceEr]|--eval|--print|-p)$/.test(args[i].value) && args[i + 1]) code.push(args[i + 1].value);
  }
  if (/awk$/.test(name)) {
    const program = args.find((w) => !isOption(w));
    if (program) code.push(program.value);
    if (args.some((w) => w.value === 'inplace')) {
      for (const word of operands(args).slice(1)) add(out, `${name} -i inplace`, word, place, 'target');
      return true;
    }
  }
  if (name === 'deno' && args[0]?.value === 'eval' && args[1]) code.push(args[1].value);
  for (const redirect of command.redirects) {
    if (redirect.operator === '<<<') code.push(redirect.word.value);
    else if (redirect.operator === '<<' || redirect.operator === '<<-') code.push(redirect.body);
  }
  if (!code.some((text) => WRITE_API.test(text))) return false;
  const words = [name, ...args.map((w) => w.value), ...code].join('\n');
  out.opaque.push({ text: words, dir: place.dir });
  return true;
}

/** Слова текста, похожие на пути: для кода интерпретатора и команд, чьи цели не видны. */
export function pathTokens(text) {
  const tokens = new Set();
  for (const token of text.split(/[\s'"`;|&<>(){}[\],:=]+/)) {
    if (!token || token.startsWith('-') || token === '.' || token === '..') continue;
    tokens.add(token);
    if (tokens.size >= 400) break;
  }
  return [...tokens];
}

/** {a,b} — как в bash, без вложенных групп внутри; не больше 64 вариантов. */
export function expandBraces(value) {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(value);
  if (!m) return [value];
  const head = value.slice(0, m.index);
  const tail = value.slice(m.index + m[0].length);
  const variants = [];
  for (const part of (m[1] ?? '').split(',')) {
    for (const rest of expandBraces(`${head}${part}${tail}`)) {
      variants.push(rest);
      if (variants.length >= 64) return variants;
    }
  }
  return variants;
}

/**
 * Маска пути на диске. Сегменты с * ? [ сравниваются без учёта регистра (bash на Маке — с учётом, так что мы видим не
 * меньше него), точечные файлы тоже попадают. Не нашлось — путь как есть: bash тоже передаёт маску буквально.
 */
export function expandGlob(abs) {
  if (!/[*?[]/.test(abs)) return [abs];
  const parts = abs.split('/').filter(Boolean);
  let current = ['/'];
  for (const part of parts) {
    if (!/[*?[]/.test(part)) {
      current = current.map((dir) => path.join(dir, part));
      continue;
    }
    const source = part.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^');
    let re;
    try {
      re = new RegExp(`^${source}$`, 'i');
    } catch {
      return [abs];
    }
    const next = [];
    for (const dir of current) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const entry of entries) if (re.test(entry)) next.push(path.join(dir, entry));
      if (next.length > 256) break;
    }
    current = next;
    if (!current.length) return [abs];
  }
  return current;
}

/**
 * Пути на диске, в которые попадает цель: ~, {a,b} и маски раскрыты. null — путь не известен (подстановка, cd "$X").
 * @param {WriteTarget} target
 * @returns {string[] | null}
 */
export function expandTarget(target, home = os.homedir()) {
  if (target.dynamic) return null;
  if (target.value === '') return [];
  const value = expandTilde(target.value, home);
  const base = path.isAbsolute(value) ? '/' : target.dir;
  if (base === null) return null;
  return expandBraces(path.resolve(base, value)).flatMap(expandGlob);
}
