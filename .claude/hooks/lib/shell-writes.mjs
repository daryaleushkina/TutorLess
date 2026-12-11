// Куда пишет shell-команда — для protect-gates.mjs (правка охраняемых файлов через Bash) и block-no-verify.mjs
// (chmod и rm у git-хуков). Ревью 10.12.2026 (s6/security.md, находки 2 и 5): правка через Bash обходила охрану.
// Это эвристика без исполнения, разбор — тот же сканер shell-scan.cjs, что у block-no-verify. Принцип (третий круг
// ревью, 11.12.2026): неуверен — спроси. Сужать цель можно только тем, что смоделировано точно; где разбор не может
// доказать, что охраняемое не задето (логика find, незнакомая опция обёртки, папка не известна), — цель шире, хук
// спрашивает или блокирует. Ложное «пишет» допустимо, ложное «не пишет» на очевидных формах — нет. Не видно: содержимое скриптов
// (python x.py, sh x.sh, patch < x.diff, git apply), пути, собранные кодом по частям, и правки командами git,
// которые путей не называют (merge, rebase, reset, stash).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createBudget, scanShell } = require('./shell-scan.cjs');

/**
 * @typedef {{ value: string, raw?: string, dynamic?: boolean, quoted?: boolean, under?: boolean, unknown?: boolean }} Word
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
 * @property {boolean} [under] — цель — папка и всё под ней (найденное find, шаблон xargs -I папка/{})
 * @property {boolean} [unknown] — путь не известен совсем (пути со входа xargs)
 * @property {string} [suffix] — у пути с неизвестной подстановкой: литеральный хвост после неё ($X/out.log → out.log)
 * @typedef {{ text: string, dir: string | null, code?: boolean }} OpaqueWrite — code: текст — код интерпретатора
 *   (python, node…), а не команды оболочки: * в нём не маска файлов, слова — не обязательно пути
 * @typedef {{ targets: WriteTarget[], opaque: OpaqueWrite[], tooComplex: boolean }} WriteScan
 */

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETER = /^(?:python[0-9.]*|pypy[0-9.]*|perl[0-9.]*|node|nodejs|ruby[0-9.]*|deno|bun|php[0-9.]*|osascript|lua[0-9.]*|tclsh|pwsh|powershell|rscript|julia|awk|gawk|mawk|nawk)$/;
const DELETE = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash']);
const COPY = new Set(['cp', 'gcp', 'install', 'ginstall', 'ln', 'gln', 'rsync', 'ditto', 'scp']);
const MOVE = new Set(['mv', 'gmv']);
const EDITORS = new Set(['ed', 'ex', 'vi', 'vim', 'nvim', 'nano', 'emacs', 'pico', 'mg']);
// Служебные слова оболочки перед командой (вне кавычек): if true; then chmod …; fi — команда здесь chmod.
const KEYWORDS = new Set(['!', 'if', 'then', 'elif', 'else', 'do', 'while', 'until', '{', '}']);
// Сколько вариантов текущей папки держим (cd в условной ветке: была и стала). Больше — первая, последние и «не известна».
const MAX_PLACES = 12;
/** Папка, которую разбор не знает (cd -, popd, переполнение): относительные цели в ней хук сверяет по имени. */
const UNKNOWN = Object.freeze({ dir: null, dirText: '' });
// Обёртки команды и их опции: values — со значением (отдельным или слитным -Xзначение), flags — без значения, long —
// длинные (--x=значение; withValue — ещё и отдельным словом). chdir, split, replace — опции, которые меняют папку,
// содержат команду (env -S) или задают подстановку xargs. Незнакомая опция — разбор не уверен, где команда.
const WRAPPERS = {
  command: { flags: /^-[pvV]+$/ },
  builtin: {},
  exec: { values: ['-a'], flags: /^-[cl]+$/ },
  nohup: {},
  time: { values: ['-f', '-o'], flags: /^-[pavq]+$/ },
  nice: { values: ['-n'], flags: /^-\d+$/, long: ['--adjustment'], withValue: ['--adjustment'] },
  ionice: { values: ['-c', '-n', '-p'], flags: /^-t$/ },
  timeout: { values: ['-s', '-k'], flags: /^-v$/, long: ['--signal', '--kill-after', '--preserve-status', '--foreground', '--verbose'], withValue: ['--signal', '--kill-after'], operand: true },
  gtimeout: { values: ['-s', '-k'], flags: /^-v$/, long: ['--signal', '--kill-after', '--preserve-status', '--foreground', '--verbose'], withValue: ['--signal', '--kill-after'], operand: true },
  stdbuf: { values: ['-i', '-o', '-e'], long: ['--input', '--output', '--error'], withValue: ['--input', '--output', '--error'] },
  caffeinate: { values: ['-t', '-w'], flags: /^-[dimsu]+$/ },
  arch: { values: ['-e'], flags: /^-(?:arm64e?|x86_64h?|i386|32|64|c|d)$/ },
  sudo: {
    values: ['-u', '-g', '-h', '-p', '-C', '-T', '-R', '-D', '-U', '-r', '-t'],
    flags: /^-[nEHSkKbAsiBPlvN]+$/,
    long: ['--user', '--group', '--chdir', '--host', '--prompt', '--preserve-env', '--non-interactive', '--login', '--shell', '--set-home', '--background', '--askpass', '--stdin'],
    withValue: ['--user', '--group', '--chdir', '--host', '--prompt'],
    chdir: ['-D', '--chdir'],
  },
  doas: { values: ['-u', '-C'], flags: /^-[ns]+$/ },
  env: {
    values: ['-u', '-C', '-S', '-P'],
    flags: /^-[i0v]+$/,
    long: ['--unset', '--chdir', '--split-string', '--ignore-environment', '--null', '--debug'],
    withValue: ['--unset', '--chdir', '--split-string'],
    chdir: ['-C', '--chdir'],
    split: ['-S', '--split-string'],
  },
  xargs: {
    values: ['-I', '-J', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '-R', '-S'],
    flags: /^-[0tprxo]+$/,
    long: ['--null', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--no-run-if-empty', '--verbose', '--max-lines', '--interactive'],
    withValue: ['--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines'],
    replace: ['-I', '-J'],
  },
  unbuffer: { flags: /^-p$/ },
  chronic: { flags: /^-[ev]+$/ },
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

// Команды, которые classify разбирает: после незнакомой опции обёртки ищем их дальше по словам.
const KNOWN = new Set(['sed', 'gsed', 'yq', 'perl', 'ruby', 'tee', 'sponge', ...COPY, ...MOVE, ...DELETE, 'truncate', 'dd', 'chmod', 'chown', 'chgrp', 'chflags', 'curl', 'wget', ...EDITORS, 'git', 'npm', 'pnpm', 'yarn', 'find', ...SHELLS, 'eval']);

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
  const start = cwd ? { dir: path.resolve(cwd), dirText: cwd } : UNKNOWN;
  const budget = createBudget(command.length);
  assigned = literalAssignments(command);
  try {
    scanText(command, [start], out, budget, 0, command);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    out.tooComplex = true;
  }
  // `>| файл`: сканер принимает | за конвейер и теряет цель перенаправления.
  for (const m of command.matchAll(/>\|\s*([^\s;&|<>()]+)/g)) {
    const raw = m[1] ?? '';
    add(out, '>|', { value: raw.replace(/^['"]|['"]$/g, ''), dynamic: /[$`]/.test(raw) }, [start], 'target');
  }
  return out;
}

/** Литеральные значения переменных, заданных в этой же команде: f=scripts/hooks/gate; tmp=$(mktemp) — временный файл. */
let assigned = new Map();
const TEMP = path.join(os.tmpdir(), 'mktemp');
/**
 * Папка git того checkout, где идёт команда: $(git rev-parse --git-common-dir), --git-dir, --absolute-git-dir. Метка
 * в начале значения; в add() она становится путём «<корень>/.git» для каждого варианта папки. Так запись отметки
 * обзора в "$(git rev-parse --git-common-dir)/agent-review/…" — это .git, а не гейт (ложные вопросы ночи 11.12.2026),
 * а "$(git rev-parse --git-dir)/hooks/pre-push" — по-прежнему .git/hooks.
 */
const GIT_DIR_MARK = '\u0001';
const GIT_DIR = /^\s*git\s+rev-parse\s+--(?:git-common-dir|git-dir|absolute-git-dir)\s*$/;
// $(git rev-parse HEAD), --short, --verify: вывод — шестнадцатеричный хеш, простое имя без косой черты.
const GIT_SHA = /^\s*git\s+rev-parse\s+(?:(?:--short(?:=\d+)?|--verify|-q|--quiet)\s+)*[A-Za-z0-9_@][\w.^~@{}:/-]*\s*$/;
const SHA = '0'.repeat(40);

/** Значение подстановки $(…), которое известно без запуска: mktemp, папка git, хеш коммита; иначе null. */
function knownSubstitution(code) {
  if (/^\s*mktemp\b/.test(code)) return TEMP;
  if (GIT_DIR.test(code)) return GIT_DIR_MARK;
  if (GIT_SHA.test(code)) return SHA;
  return null;
}

function literalAssignments(text) {
  const values = new Map();
  const set = (/** @type {string} */ name, /** @type {string} */ value) => values.set(name, [...new Set([...(values.get(name) ?? []), value])].slice(0, 4));
  const head = String.raw`(?:^|[\s;&|({])(?:export\s+|local\s+|declare\s+(?:-\w+\s+)*)?([A-Za-z_][A-Za-z0-9_]*)=`;
  for (const m of text.matchAll(new RegExp(`${head}("?\\$\\(\\s*mktemp\\b[^()$\`]*\\)"?|"[^"$\`\\\\]*"|'[^']*'|[^\\s;&|()$\`'"\\\\]+)`, 'g'))) {
    const raw = m[2] ?? '';
    set(m[1] ?? '', /mktemp/.test(raw) && raw.includes('$(') ? TEMP : raw.replace(/^(['"])(.*)\1$/, '$2'));
  }
  // d="$(git rev-parse --git-common-dir)/agent-review": все подстановки известны — значение известно.
  for (const m of text.matchAll(new RegExp(`${head}("[^"\`\\\\]*\\$\\([^()]*\\)[^"\`\\\\]*"|\\$\\([^()]*\\)[^\\s;&|()$\`'"\\\\]*)`, 'g'))) {
    let unknown = false;
    const value = (m[2] ?? '').replace(/^"(.*)"$/, '$1').replace(/\$\(([^()]*)\)/g, (_all, code) => {
      const known = knownSubstitution(code);
      if (known === null) unknown = true;
      return known ?? '';
    });
    if (!unknown && !/[$`]/.test(value)) set(m[1] ?? '', value);
  }
  return values;
}

// Переменные окружения, значение которых хук видит так же, как оболочка Claude.
const ENV_NAMES = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP']);

/**
 * Значения слова с подстановками: $имя из этой же команды, $(mktemp), $HOME и $TMPDIR — известны; остальное не
 * известно — тогда хвост после последней неизвестной подстановки (по нему хук иногда может доказать «не охраняемое»).
 * @returns {{ values: string[] } | { suffix: string }}
 */
function resolveWord(word) {
  const raw = word.raw ?? word.value;
  const token = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|\$\(([^()]*)\)|`([^`]*)`|\$\{[^}]*\}|\$\([^]*\)|\$./g;
  let variants = [''];
  let suffix = null;
  let last = 0;
  const literal = (/** @type {string} */ text) => text.replace(/["']/g, '');
  for (const m of raw.matchAll(token)) {
    const text = literal(raw.slice(last, m.index));
    variants = variants.map((v) => v + text);
    if (suffix !== null) suffix += text;
    last = (m.index ?? 0) + m[0].length;
    const name = m[1] ?? m[2];
    const code = m[3] ?? m[4];
    let known = name ? (assigned.get(name) ?? (ENV_NAMES.has(name) && process.env[name] ? [process.env[name]] : null)) : null;
    const substituted = code === undefined ? null : knownSubstitution(code);
    if (substituted !== null) known = [substituted];
    if (!known) {
      suffix = '';
      continue;
    }
    variants = variants.flatMap((v) => known.map((k) => v + k)).slice(0, 8);
    if (suffix !== null) suffix = '';
  }
  const tail = literal(raw.slice(last));
  if (suffix !== null) return { suffix: (suffix + tail).replace(/^\/+/, '') };
  return { values: variants.map((v) => v + tail) };
}

/**
 * Цель записи — для каждого варианта текущей папки. Слово с подстановкой — её известные значения, иначе цель
 * «не известна» с литеральным хвостом.
 * @param {WriteScan} out @param {string} op @param {Word} word @param {Place[]} places @param {WriteTarget['role']} role
 */
function add(out, op, word, places, role, extra = {}) {
  const dynamic = Boolean(word.dynamic) || word.value.includes('\u0000');
  const resolved = dynamic ? resolveWord(word) : { values: [word.value] };
  const flags = { ...(word.under ? { under: true } : {}), ...(word.unknown ? { unknown: true } : {}) };
  for (const place of places) {
    const base = { op, dir: place.dir, dirText: place.dirText, role, recursive: false, ...flags, ...extra };
    if (!('values' in resolved)) {
      out.targets.push({ ...base, value: word.value, dynamic: true, suffix: resolved.suffix });
      continue;
    }
    for (const value of resolved.values) {
      if (!value.includes(GIT_DIR_MARK)) {
        out.targets.push({ ...base, value, dynamic: false });
        continue;
      }
      // Папка git — от корня checkout над папкой команды; метка не в начале или корня нет — путь не известен.
      const root = value.startsWith(GIT_DIR_MARK) && place.dir ? gitRoot(place.dir) : null;
      if (root) out.targets.push({ ...base, value: path.join(root, '.git') + value.slice(GIT_DIR_MARK.length), dynamic: false });
      else out.targets.push({ ...base, value: word.value, dynamic: true, suffix: '' });
    }
  }
}

/** Ближайшая папка над dir, где есть .git (папка у основного checkout, файл у рабочего дерева), или null. */
function gitRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** Варианты папки без повторов; переполнение — первая, последние и «не известна», чтобы настоящая не потерялась. */
function samePlaces(list) {
  const unique = [...new Map(list.map((p) => [`${p.dir}\u0000${p.dirText}`, p])).values()];
  if (unique.length <= MAX_PLACES) return unique;
  const first = unique[0] ?? UNKNOWN;
  return [first, ...unique.slice(-(MAX_PLACES - 2)).filter((p) => p !== UNKNOWN && p !== first), UNKNOWN];
}

/**
 * Папка, в которой идёт каждая команда, — по областям оболочки: ( … ) — своя копия, cd внутри наружу не выходит;
 * { … } — та же папка. cd в конвейере или в фоне идёт в подоболочке и папку не меняет; cd в условной ветке (if, &&, ||)
 * может не выполниться — держим обе папки, была и стала.
 */
function scanText(text, places, out, budget, depth, top) {
  if (depth > 8) {
    for (const place of places) out.opaque.push({ text, dir: place.dir });
    return;
  }
  const { commands, rootScope } = scanShell(text, budget);
  const holders = new Map([[rootScope, { places: [...places] }]]);
  const holderOf = (scope) => {
    if (!holders.has(scope)) {
      const parent = holderOf(scope.parent ?? rootScope);
      holders.set(scope, scope.isolated ? { places: [...parent.places] } : parent);
    }
    return holders.get(scope);
  };
  for (const command of commands) {
    if (command.scopeExit) continue;
    const holder = holderOf(command.scope);
    const here = holder.places;
    for (const nested of command.nested) scanText(nested, here, out, budget, depth + 1, top);
    for (const redirect of command.redirects) {
      const op = redirect.operator;
      if (op === '>' || op === '>>' || (op === '>&' && !/^(?:\d+|-)$/.test(redirect.word.value))) add(out, op, redirect.word, here, 'target');
    }
    // env -C, sudo -D — только для этой команды и по очереди (env -C scripts env -C hooks — scripts/hooks).
    const { words, fromStdin, chdirs, splits, replace, uncertain } = unwrap(command.words);
    let own = here;
    for (const chdir of chdirs) own = own.map((place) => changeDir(place, [chdir]));
    // Незнакомая опция обёртки: папка тоже может быть другой.
    if (uncertain) own = samePlaces([...own, UNKNOWN]);
    for (const split of splits) scanText(split, own, out, budget, depth + 1, top);
    if (!words.length) continue;
    const name = basename(words[0].value);
    if (name === 'cd' || name === 'pushd' || name === 'popd') {
      if (command.pipeFrom || command.pipeTo || command.background) continue;
      const next = name === 'popd' ? [UNKNOWN] : own.map((place) => changeDir(place, words.slice(1)));
      let conditional = false;
      for (let scope = command.scope; scope; scope = scope.parent) conditional ||= scope.conditional;
      holder.places = samePlaces(conditional ? [...here, ...next] : next);
      continue;
    }
    // xargs: пути со входа известны, только если это литералы этой же команды (echo a b | xargs rm). Иначе цель не
    // известна (четвёртый круг ревью: сужение по find, ls, git ls-files давало обходы). Шаблон -I папка/{} — всё
    // под этой папкой; {} в начале слова — путь не известен совсем.
    const fed = fromStdin && command.pipeFrom ? pipedLiterals(command.pipeFrom) : null;
    const unknownWord = { value: '', unknown: true };
    let effective = words;
    if (fromStdin && replace !== null) {
      effective = words.flatMap((w) => {
        if (!w.value.includes(replace)) return [w];
        if (fed) return fed.map((f) => ({ ...f, value: w.value.split(replace).join(f.value) }));
        const head = w.value.slice(0, w.value.indexOf(replace));
        const dir = head.includes('/') ? head.slice(0, head.lastIndexOf('/')) || '/' : '';
        return dir ? [{ ...w, value: dir, under: true }] : [unknownWord];
      });
    } else if (fromStdin) effective = [...words, ...(fed ?? [unknownWord])];
    const writes = classify(name, effective, command, own, out, budget, depth, top);
    if (writes && fromStdin) for (const place of own) out.opaque.push({ text: top, dir: place.dir });
    // Незнакомая опция обёртки: команда может начинаться дальше — разбираем и оттуда.
    if (uncertain) {
      for (let j = 1; j < effective.length; j++) {
        const later = basename(effective[j]?.value ?? '');
        if (KNOWN.has(later) || INTERPRETER.test(later)) classify(later, effective.slice(j), command, own, out, budget, depth, top);
      }
    }
  }
}

/** Снимает служебные слова, обёртки (sudo, env, xargs, nohup…) и присваивания перед командой. */
function unwrap(words) {
  let i = 0;
  let fromStdin = false;
  let uncertain = false;
  /** @type {string | null} */
  let replace = null;
  /** @type {Word[]} */
  const chdirs = [];
  /** @type {string[]} */
  const splits = [];
  while (i < words.length) {
    const word = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word.raw ?? word.value) || (!word.quoted && KEYWORDS.has(word.value))) {
      i++;
      continue;
    }
    const name = basename(word.value);
    const spec = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
    if (!spec) break;
    i++;
    // Внутри одной обёртки побеждает последний -C (env -C /tmp -C hooks — это ./hooks); между вложенными — по очереди.
    /** @type {Word | null} */
    let ownChdir = null;
    if (name === 'xargs') fromStdin = true;
    while (i < words.length && isOption(words[i])) {
      const option = words[i].value;
      i++;
      if (option === '--') break;
      // GNU xargs -i[замена] и --replace[=замена]: значение только слитно.
      if (name === 'xargs' && /^-i/.test(option)) {
        replace = option.slice(2) || '{}';
        continue;
      }
      if (name === 'xargs' && /^--replace(?:=|$)/.test(option)) {
        replace = option.includes('=') ? option.slice(option.indexOf('=') + 1) : '{}';
        continue;
      }
      let key = option;
      /** @type {Word | null} */
      let value = null;
      if (option.startsWith('--')) {
        const eq = option.indexOf('=');
        key = eq < 0 ? option : option.slice(0, eq);
        if (!spec.long?.includes(key)) {
          uncertain = true;
          continue;
        }
        if (eq >= 0) value = { ...words[i - 1], value: option.slice(eq + 1) };
        else if (spec.withValue?.includes(key)) value = words[i++] ?? null;
      } else if (spec.values?.includes(option)) value = words[i++] ?? null;
      else if (spec.values?.includes(option.slice(0, 2))) {
        key = option.slice(0, 2);
        value = { ...words[i - 1], value: option.slice(2) };
      } else if (!spec.flags?.test(option)) {
        uncertain = true;
        continue;
      }
      if (value && spec.chdir?.includes(key)) ownChdir = value;
      if (value && spec.split?.includes(key)) splits.push(value.value);
      if (value && spec.replace?.includes(key)) replace = value.value;
    }
    if (ownChdir) chdirs.push(ownChdir);
    if (spec.operand && i < words.length) i++; // срок timeout
  }
  return { words: words.slice(i), fromStdin, chdirs, splits, replace, uncertain };
}

/** Пути на входе xargs, если это литералы этой же команды (echo, printf без подстановок); иначе null — не известны. */
function pipedLiterals(upstream) {
  const { words } = unwrap(upstream.words);
  const name = basename(words[0]?.value ?? '');
  const args = words.slice(1);
  if ((name !== 'echo' && name !== 'printf') || upstream.pipeFrom || upstream.redirects.length) return null;
  if (args.some((w) => w.dynamic || w.value.includes('\u0000'))) return null;
  return operands(args);
}

/** cd: литерал — новая папка; подстановка — папка не известна, но её текст запоминаем. -L, -P, -e, -@ и -- — опции. */
function changeDir(place, args) {
  let arg;
  for (let i = 0; i < args.length; i++) {
    const value = args[i]?.value ?? '';
    if (value === '--') {
      arg = args[i + 1];
      break;
    }
    if (/^-[LPe@]+$/.test(value)) continue;
    arg = args[i];
    break;
  }
  if (!arg) return { dir: os.homedir(), dirText: '~' };
  if (arg.value === '-') return UNKNOWN;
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
function classify(name, words, command, places, out, budget, depth, top) {
  const args = words.slice(1);
  const optionValues = (/** @type {RegExp} */ flag) => args.flatMap((word, i) => (flag.test(word.value) && args[i + 1] ? [args[i + 1]] : []));
  const targets = (/** @type {string} */ op, /** @type {Word[]} */ list, extra = {}) => {
    for (const word of list) add(out, op, word, places, 'target', extra);
    return true;
  };
  // Запись на месте: sed -i (GNU и BSD), BSD sed -I, yq -i.
  if (name === 'sed' || name === 'gsed' || name === 'yq') {
    const inPlace = name === 'yq' ? /^-[A-Za-z]*i/ : /^-[A-Za-z]*[iI]/;
    if (!args.some((word) => inPlace.test(word.value) || /^--in-?place/.test(word.value))) return false;
    return targets(`${name} -i`, operands(args));
  }
  if ((name === 'perl' || name === 'ruby') && args.some((word) => /^-[A-Za-z0-9]*i/.test(word.value))) return targets(`${name} -i`, operands(args));
  if (name === 'tee' || name === 'sponge') return targets(name, operands(args));
  if (COPY.has(name) || MOVE.has(name)) {
    const list = operands(args);
    const explicit = [...optionValues(/^(?:-t|--target-directory)$/), ...args.filter((w) => w.value.startsWith('--target-directory=')).map((w) => ({ ...w, value: w.value.slice('--target-directory='.length) }))];
    const dest = explicit.length ? explicit : list.slice(-1);
    const sources = explicit.length ? list.filter((w) => !explicit.includes(w)) : list.slice(0, -1);
    for (const word of sources) add(out, name, word, places, MOVE.has(name) ? 'source' : 'read');
    for (const word of dest) add(out, name, word, places, 'dest');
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
  if (name === 'git') return gitWrites(args, places, out);
  if (name === 'npm' || name === 'pnpm' || name === 'yarn') {
    const pkg = args.findIndex((w) => w.value === 'pkg');
    if (pkg < 0 || !['set', 'delete', 'fix'].includes(args[pkg + 1]?.value ?? '')) return false;
    const prefix = optionValues(/^(?:--prefix|-C|--dir)$/)[0];
    const where = prefix ? places.map((place) => changeDir(place, [prefix])) : places;
    add(out, `${name} pkg`, { value: 'package.json' }, where, 'target');
    return true;
  }
  if (name === 'find') return findWrites(args, command, places, out, budget, depth, top);
  if (SHELLS.has(name)) return shellCodeWrites(args, command, places, out, budget, depth, top);
  if (name === 'eval') {
    scanText(args.map((w) => w.value).join(' '), places, out, budget, depth + 1, top);
    return false;
  }
  if (INTERPRETER.test(name)) return interpreterWrites(name, args, command, places, out);
  return false;
}

function gitWrites(args, places, out) {
  let i = 0;
  let here = places;
  for (; i < args.length && isOption(args[i]); i++) {
    const option = args[i].value;
    const next = args[i + 1];
    if (option === '-C' && next) here = here.map((place) => changeDir(place, [next]));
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

const FIND_ACTION = /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;
// Маска, которую переводим точно: *, ?, [набор] без классов [:…:], обратной косой и ^. Иначе — «совпадает всё».
const PLAIN_PATTERN = /^(?:[^\\[\]]|\[!?[^\][\\:^]+\])*$/;

/**
 * find пишет в найденное: -delete, -exec/-execdir/-ok с пишущей командой над {}, -fprint. Найденным считается вся
 * начальная папка, без разбора -name, -path, -o (решение четвёртого круга ревью, 11.12.2026: сужение по выражению
 * find каждый раз давало обход, а лишний вопрос на такой команде дешёв).
 */
function findSpec(args) {
  let i = 0;
  const starts = [];
  while (i < args.length && /^-[HLPEXdsx]+$/.test(args[i]?.value ?? '')) i++;
  while (args[i]?.value === '-f' && args[i + 1]) {
    starts.push(args[i + 1]);
    i += 2;
  }
  for (; i < args.length && !/^[-(!]/.test(args[i]?.value ?? ''); i++) starts.push(args[i]);
  const roots = (starts.length ? starts : [{ value: '.' }]).map((w) => ({ ...w, under: true }));
  return { roots, action: args.findIndex((w, k) => k >= i && FIND_ACTION.test(w.value)) };
}

function findWrites(args, command, places, out, budget, depth, top) {
  const { roots, action } = findSpec(args);
  let writes = false;
  for (let k = action; action >= 0 && k < args.length; k++) {
    const v = args[k]?.value ?? '';
    if (v === '-delete') {
      for (const word of roots) add(out, 'find -delete', word, places, 'target');
      writes = true;
    } else if (/^-(?:fprint0?|fprintf|fls)$/.test(v) && args[k + 1]) {
      add(out, `find ${v}`, args[k + 1], places, 'target');
      writes = true;
      k += v === '-fprintf' ? 2 : 1;
    } else if (/^-(?:exec|execdir|ok|okdir)$/.test(v)) {
      let end = args.findIndex((w, j) => j > k && (w.value === ';' || w.value === '+'));
      if (end < 0) end = args.length;
      const inner = args.slice(k + 1, end);
      k = end;
      // {} — найденные файлы: подставляем начальные папки find целиком.
      const expanded = inner.flatMap((w) => (w.value === '{}' ? roots : [w]));
      const probe = { targets: [], opaque: [], tooComplex: false };
      const innerName = basename(inner[0]?.value ?? '');
      if (innerName && classify(innerName, expanded, { ...command, redirects: [], pipeFrom: null }, places, probe, budget, depth + 1, top)) {
        out.targets.push(...probe.targets);
        out.opaque.push(...probe.opaque);
        writes = true;
      }
      // sh -c '… "$1"' _ {} или python -c: найденный путь код получает аргументом — целью считаем найденное.
      if (innerName && (SHELLS.has(innerName) || INTERPRETER.test(innerName)) && (probe.targets.length || probe.opaque.length)) {
        const code = inner.slice(1).map((w) => w.value).join(' ');
        const mode = /\bchmod\s+(?:-[RfvhHLPEN]+\s+)*(\S+)/.exec(code)?.[1];
        const op = /\b(?:rm|rmdir|unlink|shred)\b|remove|unlink/.test(code) ? 'rm' : mode ? 'chmod' : /\bmv\b|rename/.test(code) ? 'mv' : `find -exec ${innerName}`;
        const recursive = /\b(?:chmod|rm)\s+-\w*[rR]|rmtree|recursive/.test(code);
        for (const word of roots) add(out, op, word, places, op === 'mv' ? 'source' : 'target', { recursive, ...(mode ? { mode: mode.replace(/^['"]|['"]$/g, '') } : {}) });
        writes = true;
      }
    }
  }
  return writes;
}

/** Маска find (fnmatch без FNM_PATHNAME: * и / тоже) без учёта регистра, как APFS. Сюда идут только PLAIN_PATTERN. */
function fnmatch(pattern, text) {
  const source = pattern.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^');
  try {
    return new RegExp(`^${source}$`, 'i').test(text);
  } catch {
    return true;
  }
}

/**
 * Может ли относительный путь из неизвестной папки (cd -, cd "$X") быть охраняемым rel: последние сегменты совпали
 * (маски — как в оболочке, без учёта регистра); путь с .. — может.
 */
export function suffixMatch(value, rel) {
  const v = value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '').toLowerCase().split('/').filter((x) => x && x !== '.');
  const r = rel.toLowerCase().split('/').filter(Boolean);
  if (!v.length || v.includes('..')) return v.includes('..');
  if (v.length > r.length) return false;
  return v.every((segment, i) => (PLAIN_PATTERN.test(segment) ? fnmatch(segment, r[r.length - v.length + i] ?? '') : true));
}

/**
 * Папки ниже start (до depth уровней, без node_modules и внутренностей .git), для которых test — true. truncated —
 * обход упёрся в предел: тогда хук решает консервативно.
 */
export function dirsBelow(start, depth, test, limit = 2000) {
  const found = [];
  let seen = 0;
  let level = [start];
  for (let d = 0; d < depth && level.length; d++) {
    const next = [];
    for (const dir of level) {
      for (const child of listDir(dir)) {
        if (++seen > limit) return { found, truncated: true };
        const name = path.basename(child);
        if (name === 'node_modules' || !fs.statSync(child, { throwIfNoEntry: false })?.isDirectory()) continue;
        if (test(child)) found.push(child);
        if (name !== '.git') next.push(child);
      }
    }
    level = next;
  }
  return { found, truncated: false };
}

/** Содержимое папки (на один уровень) полными путями; нет папки — пусто. */
export function listDir(dir) {
  try {
    return fs.readdirSync(dir).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function shellCodeWrites(args, command, places, out, budget, depth, top) {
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
    scanText(code, places, out, budget, depth + 1, top);
    return false;
  }
  let fed = false;
  for (const redirect of command.redirects) {
    if (redirect.operator === '<<<') scanText(redirect.word.value, places, out, budget, depth + 1, top);
    else if (redirect.operator === '<<' || redirect.operator === '<<-') scanText(redirect.body, places, out, budget, depth + 1, top);
    else continue;
    fed = true;
  }
  // `… | sh`: код приходит из конвейера — смотреть все пути команды.
  if (!fed && command.pipeFrom && !operands(args).length) {
    for (const place of places) out.opaque.push({ text: top, dir: place.dir });
    return true;
  }
  return false;
}

function interpreterWrites(name, args, command, places, out) {
  const code = [];
  for (let i = 0; i < args.length; i++) {
    if (/^(?:-[A-Za-z]*[ceEr]|--eval|--print|-p)$/.test(args[i].value) && args[i + 1]) code.push(args[i + 1].value);
  }
  if (/awk$/.test(name)) {
    const program = args.find((w) => !isOption(w));
    if (program) code.push(program.value);
    if (args.some((w) => w.value === 'inplace')) {
      for (const word of operands(args).slice(1)) add(out, `${name} -i inplace`, word, places, 'target');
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
  for (const place of places) out.opaque.push({ text: words, dir: place.dir, code: true });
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
    // Классы [[:alpha:]], обратная косая, [^…] не переводим — такой сегмент совпадает со всем (шире, но не мимо).
    const source = PLAIN_PATTERN.test(part) ? part.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^') : '.*';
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
  if (target.dynamic || target.unknown) return null;
  if (target.value === '') return [];
  const value = expandTilde(target.value, home);
  const base = path.isAbsolute(value) ? '/' : target.dir;
  if (base === null) return null;
  return expandBraces(path.resolve(base, value)).flatMap(expandGlob);
}
