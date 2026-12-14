// Куда пишет shell-команда — для protect-gates.mjs (правка охраняемых файлов через Bash) и block-no-verify.mjs
// (chmod и rm у git-хуков). Ревью 10.12.2026 (s6/security.md, находки 2 и 5): правка через Bash обходила охрану.
// Это эвристика без исполнения, разбор — тот же сканер shell-scan.cjs, что у block-no-verify. Принцип (третий круг
// ревью, 11.12.2026): неуверен — спроси. Сужать цель можно только тем, что смоделировано точно; где разбор не может
// доказать, что охраняемое не задето (логика find, незнакомая опция обёртки, папка не известна), — цель шире, хук
// спрашивает или блокирует. Ложное «пишет» допустимо, ложное «не пишет» на очевидных формах — нет. Не видно: содержимое скриптов
// (python x.py, sh x.sh, patch < x.diff, git apply), пути, собранные кодом по частям, и правки командами git,
// которые путей не называют (merge, rebase, reset, stash).
import { spawnSync } from 'node:child_process';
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
 * @property {'target' | 'source' | 'dest' | 'read' | 'link'} role — read: источник копии (cp), сам файл не меняется;
 *   link: на что ставится ссылка (ln, cp -l/-s) — через неё файл можно править
 * @property {boolean} recursive
 * @property {string} [mode] — режим chmod
 * @property {boolean} [under] — цель — папка и всё под ней (найденное find, шаблон xargs -I папка/{})
 * @property {boolean} [unknown] — путь не известен совсем (пути со входа xargs)
 * @property {string} [suffix] — у пути с неизвестной подстановкой: литеральный хвост после неё ($X/out.log → out.log)
 * @property {string} [raw] — у пути с подстановкой: слово как в команде, с $(…) — чтобы показать его Даше
 * @property {string} [hint] — у пути с неизвестной подстановкой: тексты неизвестного (присваивания переменных, код
 *   подстановок) — для разбора по тексту: d=$(git -C x rev-parse --git-common-dir)/gate-consent; echo > "$d/…"
 * @typedef {{ text: string, dir: string | null, code?: boolean }} OpaqueWrite — code: текст — код интерпретатора
 *   (python, node…), а не команды оболочки: * в нём не маска файлов, слова — не обязательно пути
 * @typedef {{ targets: WriteTarget[], opaque: OpaqueWrite[], tooComplex: boolean }} WriteScan
 */

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETER = /^(?:python[0-9.]*|pypy[0-9.]*|perl[0-9.]*|node|nodejs|ruby[0-9.]*|deno|bun|php[0-9.]*|osascript|lua[0-9.]*|tclsh|pwsh|powershell|rscript|julia|awk|gawk|mawk|nawk|tsx|ts-node|esno)$/;
const DELETE = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash']);
const COPY = new Set(['cp', 'gcp', 'install', 'ginstall', 'ln', 'gln', 'link', 'rsync', 'ditto', 'scp']);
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
  noglob: {},
  nocorrect: {},
  // Обёртки из двух слов: fnm exec --using=24 — обычный префикс команд этого проекта (обзор 13.12.2026: cp и node за
  // ним разбор не видел). Незнакомая опция — как у остальных: разбор не уверен и ищет команду дальше по словам.
  'fnm exec': { long: ['--using'], withValue: ['--using'] },
  'pnpm exec': { flags: /^-[rc]+$/, long: ['--recursive', '--parallel', '--no-bail', '--filter', '--workspace-root', '--shell-mode'], withValue: ['--filter'] },
  'yarn exec': {},
  'npm exec': { long: ['--yes', '--no', '--package', '--call'], withValue: ['--package'] },
  'uv run': { long: ['--with', '--python', '--project', '--directory', '--no-project', '--frozen', '--locked', '--isolated'], withValue: ['--with', '--python', '--project', '--directory'], chdir: ['--directory'] },
  'poetry run': {},
  npx: { values: ['-p'], flags: /^-[yq]+$/, long: ['--yes', '--no', '--package', '--quiet', '--call'], withValue: ['--package'] },
  'bundle exec': {},
};
// Код интерпретатора, который пишет в файлы или зовёт другие программы (тогда возможно всё).
const WRITE_API = new RegExp(
  [
    String.raw`\bopen\w*\s*\(\s*[^,()]+,\s*(?:mode\s*=\s*)?[rbt]*['"][rbt]*[wax+]`, // python open(p, 'w'), fs.openSync(p, 'a')
    String.raw`\bopen\b[^;\n]*?['"]\s*(?:>|\+<|\|)`, // perl open(F, '>', p), open(F, ">p")
    String.raw`\b(?:write|append)\w*\s*\(`, // writeFileSync, write_text, appendFile, f.write(
    String.raw`\b(?:copy|cp|rename|move|unlink|remove|rm|rmdir|rmtree|truncate|chmod|chown|symlink|link|utime)\w*\s*\(`,
    String.raw`\bos\.replace\s*\(`, // os.replace('/tmp/g', 'scripts/hooks/gate') — перенос поверх
    // Path('scripts').replace('old') — перенос; у str.replace аргументов два (обзор 14.12.2026).
    String.raw`\.replace\s*\(\s*[^,()=\s][^,()=]*\)`,
    String.raw`\b(?:system|exec\w*|spawn\w*|popen\w*)\s*\(`,
    String.raw`\bshutil\.|\bsubprocess\b|\bchild_process\b|\bcreateWriteStream\b|\bsysopen\b|\bFile\.(?:write|open)|\bIO\.write`,
    String.raw`\bprint[^;\n]*>`, // awk: print > "file"
  ].join('|'),
);
// Запись и запуск в perl и ruby без скобок вызова: обратные кавычки, qx{…}, %x(…), Open3, PTY.spawn и встроенные
// вызовы без скобок — system "…", unlink '…', chmod 0600, '…' (обзор 14.12.2026). Только для их кода: в node обратные
// кавычки — шаблонные строки. Не после точки и сигилов: $system, obj.exec — не вызов.
const SCRIPT_WRITES = /\x60|\bqx\s*[^\w\s]|%x[^\w\s]|\bOpen3\b|\bPTY\.spawn\b|(?:^|[^.\w$@%&])(?:system|exec|unlink|rename|rmdir|chmod|chown|truncate|symlink|link|utime)\s+[^\s=,;)]/;

// Команды, которые classify разбирает: после незнакомой опции обёртки ищем их дальше по словам.
const KNOWN = new Set(['sed', 'gsed', 'yq', 'perl', 'ruby', 'tee', 'sponge', ...COPY, ...MOVE, ...DELETE, 'truncate', 'dd', 'sort', 'base64', 'tar', 'unzip', 'chmod', 'chown', 'chgrp', 'chflags', 'curl', 'wget', ...EDITORS, 'git', 'npm', 'pnpm', 'yarn', 'find', ...SHELLS, 'eval']);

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
  // GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE в самой команде меняют то, что печатает git rev-parse, — хук этого не видит.
  // Любое упоминание: read -r GIT_DIR; export GIT_DIR — тоже (обзор 13.12.2026).
  gitEnvOverride = /\bGIT_(?:DIR|COMMON_DIR|WORK_TREE)\b/.test(command);
  assigned = literalAssignments(command);
  try {
    scanText(command, [start], out, budget, 0, command);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    out.tooComplex = true;
  }
  // `>| файл` (bash) и `>! файл`, `>>! файл` (zsh — оболочка Claude на Маке): сканер их не знает.
  for (const m of command.matchAll(/(>\||>>?!)\s*([^\s;&|<>()]+)/g)) {
    const raw = m[2] ?? '';
    add(out, m[1] ?? '>|', { value: raw.replace(/^['"]|['"]$/g, ''), raw, dynamic: /[$`]/.test(raw) }, [start], 'target');
  }
  return out;
}

/**
 * Переменные, заданные в этой же команде: имя → варианты значения (null — не известно) и тексты присваиваний. Текст
 * нужен, когда значение не известно: gate-consent или scripts/hooks в нём всё равно дают вопрос. У каждой переменной
 * есть и вариант «присваивание не выполнилось» (if, &&) — значение из окружения или пусто. Присваивания с папкой git
 * ($(git rev-parse --git-common-dir)…) считаются по ходу разбора, в той папке, где команда в этот момент: deferred —
 * сколько их в тексте, seen — сколько из них разбор прошёл, scanned — их значения (null — папка не известна).
 * @typedef {{ values: string[] | null, texts: string[], deferred: number, seen: number, scanned: string[] | null }} Assigned
 * @type {Map<string, Assigned>}
 */
let assigned = new Map();
let gitEnvOverride = false;
// Сколько вариантов значения хук держит. Больше — значение не известно: обрезанный список выглядел бы полным, и девятое
// слово for f in a b c d e f g h scripts/hooks/gate пропадало (обзор 13.12.2026).
const MAX_VARIANTS = 32;
/** Варианты без повторов; переполнение — null (не известно). */
const capped = (/** @type {string[]} */ list) => {
  const unique = [...new Set(list)];
  return unique.length > MAX_VARIANTS ? null : unique;
};
const TEMP = path.join(os.tmpdir(), 'mktemp');
// $(git rev-parse --git-common-dir) и т. п. — путь, который git печатает в папке, где идёт подстановка: так запись
// отметки обзора в "$(git rev-parse --git-common-dir)/agent-review/…" — это .git, а не гейт (ложные вопросы ночи
// 11.12.2026), а в рабочем дереве --git-dir — это <основной>/.git/worktrees/<имя>, и "…/../../hooks" — хуки основного
// checkout (обзор 11.12.2026, находка 2). --path-format и git -C <папка> — как в require-codex-review.sh.
const GIT_LOCATION = /^\s*git\s+(?:-C\s+("[^"$`]*"|'[^']*'|[^\s"'$`;&|()]+)\s+)?rev-parse\s+(?:(--path-format=(?:absolute|relative))\s+)?(--git-dir|--absolute-git-dir|--git-common-dir|--show-toplevel)\s*$/;
// $(git rev-parse HEAD) — хеш, только если ревизия — HEAD, @, FETCH_HEAD… или сам хеш (с ^ и ~), либо есть --verify или
// --short и ревизия — не опция. Иначе git печатает слово как есть: $(git rev-parse scripts/hooks/gate) — путь, а
// $(git rev-parse --verify --git-common-dir) — папка git (находка 6 и обзор 13.12.2026).
const REV_NAMED = String.raw`(?:HEAD|@|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|[0-9a-fA-F]{4,40})(?:[~^]\d*)*`;
const GIT_SHA = new RegExp(String.raw`^\s*git\s+rev-parse\s+(?:(?:-q|--quiet)\s+)*${REV_NAMED}\s*$`);
const GIT_SHA_VERIFIED = /^\s*git\s+rev-parse\s+(?:(?:--short(?:=\d+)?|--verify|-q|--quiet)\s+)*(?!-)[\w.^~@{}:/+-]+\s*$/;
// mktemp без шаблона или с -t префикс — файл во временной папке. С шаблоном (mktemp scripts/hooks/xXXXX) — где угодно.
const MKTEMP = /^\s*mktemp(?:\s+-[dqu]+)*(?:\s+-t\s+[\w.-]+)?(?:\s+-[dqu]+)*\s*$/;
const SHA = '0'.repeat(40);

const gitLocations = new Map();

/** Что печатает git rev-parse <флаг> в папке dir (как есть); '' — git отказал (не репозиторий); null — не запустился. */
function gitLocation(dir, ...flags) {
  const key = `${dir}\u0000${flags.join(' ')}`;
  if (!gitLocations.has(key)) {
    const env = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_COMMON_DIR;
    const r = spawnSync('git', ['-C', dir, 'rev-parse', ...flags], { encoding: 'utf8', env, timeout: 3000 });
    // Вывод как есть, как его получит оболочка: в основном checkout --git-dir — это «.git», и "./$(…)/hooks" — это
    // ./.git/hooks, а не ./<абсолютный путь> (обзор 13.12.2026). Относительный путь потом считается от папки команды.
    gitLocations.set(key, r.error || r.status === null ? null : r.status === 0 ? r.stdout.trim() : '');
  }
  return gitLocations.get(key);
}

/**
 * Варианты вывода подстановки $(…), который известен без запуска: mktemp, папка git (из папки dir, где подстановка
 * выполняется), хеш коммита; иначе null. Пустой вывод — тоже вариант: команда может упасть, и "$(…)scripts/hooks/gate"
 * станет путём гейта.
 * @param {string} code @param {string | null} dir
 * @returns {string[] | null}
 */
function knownSubstitution(code, dir) {
  if (MKTEMP.test(code)) return [TEMP, ''];
  const location = GIT_LOCATION.exec(code);
  if (location) {
    if (gitEnvOverride || dir === null) return null;
    const at = location[1] ? path.resolve(dir, expandTilde(location[1].replace(/^(['"])(.*)\1$/, '$2'))) : dir;
    // Флаги как в команде: --absolute-git-dir и --path-format=absolute печатают абсолютный путь, --git-dir в корне — «.git»
    // (обзор 13.12.2026: подмена --absolute-git-dir на --git-dir делала путь относительным).
    const found = gitLocation(at, ...[location[2], location[3]].filter((flag) => typeof flag === 'string' && flag !== ''));
    return found === null ? null : [found, ''];
  }
  if (GIT_SHA.test(code) || (GIT_SHA_VERIFIED.test(code) && /\s--(?:verify|short)\b/.test(code))) return [SHA, ''];
  return null;
}

/**
 * Значение слова с позиции from, как его соберёт оболочка: 'a'"b"c и $(…) подряд — одно слово (обзор 11.12.2026,
 * находка 1: d="$(git rev-parse --git-dir)"/hooks обрезалось на кавычке, и запись в "$d/pre-push" шла мимо охраны).
 * dir — папка, где стоит присваивание: в ней выполняются подстановки; null — не известна, и подстановка папки git
 * откладывается (deferred) до разбора по ходу команды.
 * @param {string} text @param {number} from @param {string | null} dir
 * @returns {{ variants: string[] | null, end: number, deferred: boolean }} variants null — в слове подстановка, которую
 *   хук не знает или отложил
 */
function wordValue(text, from, dir) {
  let variants = [''];
  let unknown = false;
  let deferred = false;
  const append = (/** @type {string} */ s) => (variants = variants.map((v) => v + s));
  // $( … ) с позиции j: до парной скобки, мимо кавычек внутри.
  const substitution = (/** @type {number} */ j) => {
    let depth = 0;
    let quote = null;
    for (let k = j + 1; k < text.length; k++) {
      const c = text[k];
      if (quote) {
        if (c === '\\' && quote === '"') k++;
        else if (c === quote) quote = null;
      } else if (c === "'" || c === '"') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        const code = text.slice(j + 2, k);
        const known = knownSubstitution(code, dir);
        if (known === null && dir === null && !gitEnvOverride && GIT_LOCATION.test(code)) deferred = true;
        else if (known === null) unknown = true;
        else {
          const next = capped(variants.flatMap((v) => known.map((value) => v + value)));
          if (next === null) unknown = true;
          else variants = next;
        }
        return k + 1;
      }
    }
    unknown = true;
    return text.length;
  };
  let i = from;
  while (i < text.length && !/[\s;&|()<>]/.test(text[i] ?? '')) {
    const c = text[i];
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return { variants: null, end: text.length };
      append(text.slice(i + 1, end));
      i = end + 1;
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; ) {
        if (text[i] === '\\') {
          append(text[i + 1] ?? '');
          i += 2;
        } else if (text[i] === '$' && text[i + 1] === '(') i = substitution(i);
        else if (text[i] === '$' || text[i] === '`') {
          unknown = true;
          i++;
        } else append(text[i++] ?? '');
      }
      i++;
    } else if (c === '\\') {
      append(text[i + 1] ?? '');
      i += 2;
    } else if (c === '$' && text[i + 1] === '(') i = substitution(i);
    else if (c === '$' || c === '`') {
      // $x, ${x}, `…` — значение не известно; конец слова ищем дальше.
      unknown = true;
      i++;
    } else {
      append(c ?? '');
      i++;
    }
  }
  return { variants: unknown || deferred ? null : variants, end: i, deferred: deferred && !unknown };
}

const NAME = String.raw`[A-Za-z_][A-Za-z0-9_]*`;
const ASSIGNMENT = new RegExp(String.raw`(?:^|[\s;&|({])(?:(?:export|local|readonly)\s+|(?:declare|typeset)\s+(?:-\w+\s+)*)?(${NAME})(\+?)=`, 'g');
// for x in слова; do — значения x — сами слова, если это литералы без подстановок и масок.
const FOR_LOOP = new RegExp(String.raw`\bfor\s+(${NAME})(?:\s+in\s+([^;\n]*?))?\s*(?:;|\n)\s*do\b`, 'g');
const LITERAL_WORD = /^(?:[\w./@%+,:=~-]+|'[^']*'|"[^"$`\\]*")$/;
// Как ещё оболочка задаёт переменную, кроме имя=значение: значение таких имён хук не знает.
const OTHER_ASSIGNMENTS = [
  new RegExp(String.raw`\bselect\s+(${NAME})`, 'g'),
  new RegExp(String.raw`\bprintf\s+(?:-\S+\s+)*-v\s*(${NAME})`, 'g'),
  new RegExp(String.raw`\$\{(${NAME}):?=`, 'g'),
  new RegExp(String.raw`(?:\blet\b[^;&|\n]*?|\(\([^)]*?)\b(${NAME})\s*(?:[-+*/%&|^]?=(?!=)|\+\+|--)`, 'g'),
];
// read, mapfile, readarray, getopts: имена — слова этой простой команды.
const READERS = /\b(?:read|mapfile|readarray|getopts)\b([^;&|\n]*)/g;

/**
 * Один проход по тексту команды (обзор 13.12.2026: по регулярке на имя выходило квадратично, heredoc на 5000 строк
 * шёл секунду). Присваивания с папкой git откладываются: их считает scanText в папке, где команда в этот момент
 * (обзор 13.12.2026: d=$(git rev-parse --show-toplevel); cd /tmp; echo x > "$d/scripts/hooks/gate" раскрывалось из
 * /tmp, а cd <дерево> && d=$(git rev-parse --git-common-dir)/agent-review — самая частая форма отметки обзора).
 * @param {string} text
 * @returns {Map<string, Assigned>}
 */
function literalAssignments(text) {
  /** @type {Map<string, Assigned & { first: number }>} */
  const entries = new Map();
  // Исходное значение — из окружения. У for оно остаётся вариантом, если задано: цикл в невыполненной ветке (if false;
  // then for f in /tmp/safe; …; fi) или с пустым списком переменную не меняет (обзор 14.12.2026). Незаданное — пустое
  // слово, им ничего не испортить, а в теле цикла его и не бывает.
  const entry = (/** @type {string} */ name, /** @type {number} */ at, loop = false) => {
    let found = entries.get(name);
    if (!found) {
      const initial = loop && process.env[name] === undefined ? [] : [process.env[name] ?? ''];
      found = { values: initial, texts: [], deferred: 0, seen: 0, scanned: [], first: at };
      entries.set(name, found);
    }
    return found;
  };
  const merge = (/** @type {Assigned} */ e, /** @type {string[] | null} */ more) => {
    e.values = e.values === null || more === null ? null : capped([...e.values, ...more]);
  };
  for (const m of text.matchAll(ASSIGNMENT)) {
    const name = m[1] ?? '';
    const start = (m.index ?? 0) + m[0].length;
    const { variants, end, deferred } = wordValue(text, start, null);
    const e = entry(name, m.index ?? 0);
    // имя+=…, массив имя=( … ) — значение не известно (массив хук не разбирает: rm $files — любые файлы).
    if (m[2] === '+' || text[start] === '(') merge(e, null);
    else if (deferred) e.deferred++;
    else merge(e, variants);
    e.texts.push(text.slice(start, Math.max(end, start + 1)).slice(0, 400));
  }
  for (const m of text.matchAll(FOR_LOOP)) {
    const words = m[2] === undefined ? null : m[2].trim().split(/\s+/).filter(Boolean);
    const literal = words && words.every((w) => LITERAL_WORD.test(w)) ? words.map((w) => w.replace(/^(['"])(.*)\1$/, '$2')) : null;
    const e = entry(m[1] ?? '', m.index ?? 0, true);
    merge(e, literal);
    e.texts.push((m[2] ?? '').slice(0, 400));
  }
  const poison = (/** @type {string} */ name, /** @type {number} */ at) => {
    const e = entry(name, at);
    e.values = null;
  };
  for (const re of OTHER_ASSIGNMENTS) for (const m of text.matchAll(re)) poison(m[1] ?? '', m.index ?? 0);
  // for, который FOR_LOOP не разобрал (for f (…), кавычки с ; в списке), foreach, присваивание внутри eval и элемент
  // массива f[0]=… — значение не известно (обзор 13.12.2026).
  const parsed = new Set([...text.matchAll(FOR_LOOP)].map((m) => m.index));
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:for|foreach)\s+(${NAME})\b`, 'g'))) if (!parsed.has(m.index)) poison(m[1] ?? '', m.index ?? 0);
  for (const m of text.matchAll(new RegExp(String.raw`\beval\b[^;&|\n]*?\b(${NAME})\+?=`, 'g'))) poison(m[1] ?? '', m.index ?? 0);
  for (const m of text.matchAll(new RegExp(String.raw`(?:^|[\s;&|({])(${NAME})\[[^\]\n]*\]\+?=`, 'g'))) poison(m[1] ?? '', m.index ?? 0);
  for (const m of text.matchAll(READERS)) for (const n of (m[1] ?? '').matchAll(new RegExp(String.raw`(?:^|\s)(${NAME})(?=\s|$)`, 'g'))) poison(n[1] ?? '', m.index ?? 0);
  // Читается раньше присваивания — там значение из окружения, хук его не знает.
  const firstUse = new Map();
  for (const m of text.matchAll(new RegExp(String.raw`\$\{?(${NAME})`, 'g'))) if (!firstUse.has(m[1])) firstUse.set(m[1], m.index ?? 0);
  for (const [name, e] of entries) if ((firstUse.get(name) ?? Infinity) < e.first) e.values = null;
  return new Map([...entries].map(([name, { first: _first, ...rest }]) => [name, rest]));
}

/**
 * Значения переменной для подстановки: null — не известно. Отложенные присваивания (папка git) засчитываются, только
 * если разбор прошёл каждое из них и папка в каждом была известна.
 * @param {Assigned} e
 */
function assignedValues(e) {
  if (e.values === null) return null;
  if (!e.deferred) return e.values;
  if (e.scanned === null || e.seen < e.deferred) return null;
  return capped([...e.values, ...e.scanned]);
}

const ASSIGNMENT_WORD = new RegExp(String.raw`^(${NAME})(\+?)=`);
const DECLARE = /^(?:export|local|readonly|declare|typeset|-\w+)$/;

/** Присваивания в начале простой команды (d=… cmd, export d=…): отложенные — в папках places, где команда сейчас. */
function scanAssignments(words, places) {
  for (const word of words) {
    const raw = word.raw ?? word.value;
    const m = ASSIGNMENT_WORD.exec(raw);
    if (!m) {
      // time d=… cmd, nohup, command, env — присваивание после них тоже стоит в начале команды.
      if (!word.quoted && (KEYWORDS.has(word.value) || DECLARE.test(word.value) || /^(?:time|nohup|command|builtin|env)$/.test(word.value))) continue;
      break;
    }
    const e = assigned.get(m[1] ?? '');
    if (!e || !e.deferred) continue;
    e.seen++;
    for (const place of places) {
      const { variants } = wordValue(raw, m[0].length, place.dir);
      if (variants === null) e.scanned = null;
      else if (e.scanned) e.scanned = capped([...e.scanned, ...variants]);
    }
  }
}

// Переменные окружения, значение которых хук видит так же, как оболочка Claude.
const ENV_NAMES = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP']);

/**
 * Значения слова с подстановками в папке dir: $имя из этой же команды, $(mktemp), $(git rev-parse …), $HOME и $TMPDIR
 * — известны; остальное не известно — тогда хвост после последней неизвестной подстановки (по нему хук иногда может
 * доказать «не охраняемое») и тексты неизвестного (присваивания переменных, код подстановок) — для разбора по тексту.
 * @param {Word} word @param {string | null} dir
 * @returns {{ values: string[] } | { suffix: string, hints: string[] }}
 */
function resolveWord(word, dir) {
  const raw = word.raw ?? word.value;
  const token = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|\$\(([^()]*)\)|`([^`]*)`|\$\{[^}]*\}|\$\([^]*\)|\$./g;
  let variants = [''];
  let suffix = null;
  /** @type {string[]} */
  const hints = [];
  let last = 0;
  const literal = (/** @type {string} */ text) => text.replace(/["']/g, '');
  for (const m of raw.matchAll(token)) {
    const text = literal(raw.slice(last, m.index));
    variants = variants.map((v) => v + text);
    if (suffix !== null) suffix += text;
    last = (m.index ?? 0) + m[0].length;
    const name = m[1] ?? m[2];
    const code = m[3] ?? m[4];
    /** @type {string[] | null} */
    let known = null;
    if (name) {
      const e = assigned.get(name);
      known = e ? assignedValues(e) : ENV_NAMES.has(name) && process.env[name] ? [process.env[name] ?? ''] : null;
      if (!known && e) hints.push(...e.texts);
    } else if (code !== undefined) known = knownSubstitution(code, dir);
    if (!known) {
      if (!name) hints.push(m[0]);
      suffix = '';
      continue;
    }
    const list = known;
    const next = capped(variants.flatMap((v) => list.map((k) => v + k)));
    if (next === null) {
      if (name) hints.push(...(assigned.get(name)?.texts ?? []));
      suffix = '';
      continue;
    }
    variants = next;
    if (suffix !== null) suffix = '';
  }
  const tail = literal(raw.slice(last));
  if (suffix !== null) return { suffix: (suffix + tail).replace(/^\/+/, ''), hints };
  return { values: variants.map((v) => v + tail) };
}

/**
 * Цель записи — для каждого варианта текущей папки. Слово с подстановкой — её известные значения в этой папке, иначе
 * цель «не известна» с литеральным хвостом и текстами неизвестного.
 * @param {WriteScan} out @param {string} op @param {Word} word @param {Place[]} places @param {WriteTarget['role']} role
 */
function add(out, op, word, places, role, extra = {}) {
  const dynamic = Boolean(word.dynamic) || word.value.includes('\u0000');
  const flags = { ...(word.under ? { under: true } : {}), ...(word.unknown ? { unknown: true } : {}) };
  for (const place of places) {
    const base = { op, dir: place.dir, dirText: place.dirText, role, recursive: false, ...flags, ...extra };
    const resolved = dynamic ? resolveWord(word, place.dir) : { values: [word.value] };
    if (!('values' in resolved)) {
      out.targets.push({ ...base, value: word.value, ...(word.raw ? { raw: word.raw } : {}), dynamic: true, suffix: resolved.suffix, ...(resolved.hints.length ? { hint: resolved.hints.join(' ') } : {}) });
      continue;
    }
    for (const value of resolved.values) out.targets.push({ ...base, value, dynamic: false });
  }
}

/** Настоящий путь папки (ссылки по пути раскрыты); нет её на диске — как есть. */
export function realDir(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return dir;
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
    scanAssignments(command.words, here);
    for (const nested of command.nested) scanText(nested, here, out, budget, depth + 1, top);
    for (const redirect of command.redirects) {
      const op = redirect.operator;
      if (op === '>' || op === '>>' || (op === '>&' && !/^(?:\d+|-)$/.test(redirect.word.value))) add(out, op, redirect.word, here, 'target');
    }
    // env -C, sudo -D — только для этой команды и по очереди (env -C scripts env -C hooks — scripts/hooks).
    const { words, fromStdin, chdirs, splits, replace, uncertain } = unwrap(command.words);
    let own = here;
    for (const chdir of chdirs) own = samePlaces(own.flatMap((place) => changeDir(place, [chdir])));
    // Незнакомая опция обёртки: папка тоже может быть другой.
    if (uncertain) own = samePlaces([...own, UNKNOWN]);
    for (const split of splits) scanText(split, own, out, budget, depth + 1, top);
    if (!words.length) continue;
    const name = basename(words[0].value);
    if (name === 'cd' || name === 'pushd' || name === 'popd') {
      if (command.pipeFrom || command.pipeTo || command.background) continue;
      const next = name === 'popd' ? [UNKNOWN] : own.flatMap((place) => changeDir(place, words.slice(1)));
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
    // yarn node -e … — это node.
    if (name === 'yarn' && words[i + 1]?.value === 'node') {
      i++;
      continue;
    }
    // pnpm --filter web exec …, pnpm -C apps/web exec … (-C ещё и меняет папку): общие опции до exec (обзор 13.12.2026).
    let at = i + 1;
    if ((name === 'pnpm' || name === 'npm' || name === 'yarn') && words[at] && isOption(words[at])) {
      /** @type {Word[]} */
      const dirs = [];
      while (at < words.length && isOption(/** @type {Word} */ (words[at]))) {
        const option = words[at]?.value ?? '';
        if (/^(?:-C|--dir|--prefix|--cwd)$/.test(option) && words[at + 1]) {
          dirs.push(/** @type {Word} */ (words[at + 1]));
          at += 2;
        } else if (/^(?:--dir|--prefix|--cwd)=/.test(option)) {
          dirs.push({ ...(/** @type {Word} */ (words[at])), value: option.slice(option.indexOf('=') + 1) });
          at++;
        } else if (/^(?:--filter|-F|--workspace)$/.test(option) && words[at + 1]) at += 2;
        else at++;
      }
      if (words[at]?.value === 'exec') chdirs.push(...dirs);
      else at = i + 1;
    }
    // Обёртка из двух слов: второе слово (exec, run) — сразу или после общих опций.
    const pair = `${name} ${words[at]?.value ?? ''}`;
    const key = Object.hasOwn(WRAPPERS, name) ? name : Object.hasOwn(WRAPPERS, pair) ? pair : null;
    const spec = key ? WRAPPERS[/** @type {keyof typeof WRAPPERS} */ (key)] : null;
    if (!spec) break;
    i = key === pair ? at + 1 : i + 1;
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

/**
 * cd: литерал — новая папка; подстановка с известным значением ($R из этой же команды, $(git rev-parse
 * --show-toplevel)) — папка по каждому варианту (обзор 11.12.2026, находка 8: cd "$(git rev-parse --show-toplevel)"
 * терял папку, и обычная правка спрашивала); остальные подстановки — папка не известна, но её текст запоминаем.
 * Пустое значение: cd "" остаётся на месте, cd $пусто — уходит домой; держим обе папки. -L, -P, -e, -@ и -- — опции.
 * @returns {Place[]}
 */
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
  const home = { dir: os.homedir(), dirText: '~' };
  if (!arg) return [home];
  if (arg.value === '-') return [UNKNOWN];
  const dynamic = Boolean(arg.dynamic) || arg.value.includes('\u0000');
  const into = (/** @type {string} */ raw) => {
    const value = expandTilde(raw);
    const dirText = joinText(place.dirText, value);
    if (path.isAbsolute(value)) return { dir: path.resolve(value), dirText };
    return { dir: place.dir === null ? null : path.resolve(place.dir, value), dirText };
  };
  if (!dynamic) return [into(arg.value)];
  const resolved = resolveWord(arg, place.dir);
  if (!('values' in resolved)) return [{ dir: null, dirText: joinText(place.dirText, expandTilde(arg.value)) }];
  return resolved.values.flatMap((value) => (value === '' ? [place, home] : [into(value)]));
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
  // Запись на месте: sed -i (GNU и BSD), BSD sed -I, yq -i. Без -e и -f первое слово — само выражение, а не файл:
  // sed -i '' "$expr" файл спрашивал про «путь из подстановки» (повтор вопросов ночи 11.12.2026). '' — расширение BSD.
  if (name === 'sed' || name === 'gsed' || name === 'yq') {
    // sed 's/a/b/w файл' и 'w файл' пишут файл и без -i (обзор 13.12.2026).
    let wrote = false;
    if (name !== 'yq') {
      for (const word of args) {
        for (const m of word.value.matchAll(/(?:^|[;\n}]|\/[gpIiMme0-9]*)\s*w\s+([^;\n}]+)/g)) {
          add(out, `${name} w`, { value: (m[1] ?? '').trim() }, places, 'target');
          wrote = true;
        }
      }
    }
    const inPlace = name === 'yq' ? /^-[A-Za-z]*i/ : /^-[A-Za-z]*[iI]/;
    if (!args.some((word) => inPlace.test(word.value) || /^--in-?place/.test(word.value))) return wrote;
    // Пути со входа xargs (unknown) не выбрасываем никогда: xargs sed -i "" — первым придёт что угодно.
    const files = operands(args).filter((word) => word.value !== '' || word.dynamic || word.unknown);
    // -e/-f в связке или слитно (-es/94/1/, -ffile, -ie у GNU — тоже может быть так): выражение дано опцией.
    // yq v4 берёт выражение и из файла: --from-file (обзор 14.12.2026) — тогда первый операнд уже YAML, а не выражение.
    const scripted = args.some((word) => /^-[A-Za-z]*[ef]/.test(word.value) || /^--(?:expression|file|from-file)(?:=|$)/.test(word.value));
    // yq v4 без выражения (yq -i -P deploy.yml) форматирует файл: единственный операнд — файл, а не выражение (обзор
    // 14.12.2026). У sed выражение обязательно.
    const script = scripted || (name === 'yq' && files.length < 2) ? -1 : files.findIndex((word) => !word.unknown);
    return targets(`${name} -i`, files.filter((_word, i) => i !== script));
  }
  // Без -i код perl и ruby смотрит interpreterWrites ниже (open(F, '>…') и т. п.).
  if (name === 'perl' || name === 'ruby') {
    const run = perlSwitches(name, args);
    if (run.inPlace) return targets(`${name} -i`, run.files);
  }
  if (name === 'tee' || name === 'sponge') return targets(name, operands(args));
  if (COPY.has(name) || MOVE.has(name)) {
    const list = operands(args);
    const explicit = [...optionValues(/^(?:-t|--target-directory)$/), ...args.filter((w) => w.value.startsWith('--target-directory=')).map((w) => ({ ...w, value: w.value.slice('--target-directory='.length) }))];
    const dest = explicit.length ? explicit : list.slice(-1);
    const sources = explicit.length ? list.filter((w) => !explicit.includes(w)) : list.slice(0, -1);
    // ln и cp -l/-s: ссылка на файл гейта — путь его правки мимо охраны (обзор 11.12.2026, находка 10). Ссылки ещё нет,
    // когда хук смотрит команду (ln -s … /tmp/g && echo x > /tmp/g), поэтому спрашиваем на самой ссылке.
    const shortFlags = args.filter((w) => /^-[A-Za-z]+$/.test(w.value)).map((w) => w.value).join('');
    const linking = name === 'ln' || name === 'gln' || name === 'link' || ((name === 'cp' || name === 'gcp') && (/[ls]/.test(shortFlags) || args.some((w) => w.value === '--link' || w.value === '--symbolic-link')));
    const symbolic = linking && (/s/.test(shortFlags) || args.some((w) => w.value === '--symbolic' || w.value === '--symbolic-link'));
    const role = linking ? 'link' : MOVE.has(name) ? 'source' : 'read';
    for (const word of sources) add(out, name, word, places, role);
    // Путь в символической ссылке считается от папки ссылки, а не от папки команды: ln -s ../scripts/hooks/gate /tmp/g.
    if (symbolic) {
      const linkDirs = dest.flatMap((d) => (d.dynamic ? [] : places.flatMap((place) => {
        if (place.dir === null && !path.isAbsolute(d.value)) return [];
        const at = realDir(path.resolve(place.dir ?? '/', expandTilde(d.value)));
        const parent = realDir(path.dirname(at));
        return [{ dir: at, dirText: at }, { dir: parent, dirText: parent }];
      })));
      for (const word of sources) if (!path.isAbsolute(word.value)) add(out, name, word, linkDirs, 'link');
    }
    for (const word of dest) add(out, name, word, places, 'dest');
    return true;
  }
  if (DELETE.has(name)) return targets(name, operands(args), { recursive: args.some((w) => /^-[A-Za-z]*[rR]/.test(w.value) || w.value === '--recursive') });
  if (name === 'truncate') return targets(name, operands(args));
  // Пишут в файл по опции или распаковывают в папку (обзор 13.12.2026): sort -o, base64 -o, tar -x -C, unzip -d.
  if (name === 'sort' || name === 'gsort' || name === 'base64' || name === 'gbase64') {
    const attached = args.filter((w) => /^(?:-o.|--output=)/.test(w.value)).map((w) => ({ ...w, value: w.value.replace(/^(?:-o|--output=)/, '') }));
    const outputs = [...optionValues(/^(?:-o|--output)$/), ...attached];
    return outputs.length ? targets(name, outputs) : false;
  }
  // tar: режим x первым словом (xzf, -xzf) или опцией (-x…, --extract, --get).
  const extracting = /^-?[A-Za-z]*x[A-Za-z]*$/.test(args[0]?.value ?? '') || args.some((w) => /^-[A-Za-z]*x[A-Za-z]*$/.test(w.value) || w.value === '--extract' || w.value === '--get');
  if ((name === 'tar' || name === 'gtar' || name === 'bsdtar') && extracting) {
    const into = [...optionValues(/^(?:-C|--directory)$/), ...args.filter((w) => w.value.startsWith('--directory=')).map((w) => ({ ...w, value: w.value.slice(12) }))];
    return targets(name, (into.length ? into : [{ value: '.' }]).map((w) => ({ ...w, under: true })));
  }
  if (name === 'unzip' && !args.some((w) => /^-[A-Za-z]*[lvtZ]/.test(w.value))) {
    const into = optionValues(/^-d$/);
    return targets(name, (into.length ? into : [{ value: '.' }]).map((w) => ({ ...w, under: true })));
  }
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
    const where = prefix ? samePlaces(places.flatMap((place) => changeDir(place, [prefix]))) : places;
    add(out, `${name} pkg`, { value: 'package.json' }, where, 'target');
    return true;
  }
  if (name === 'find') return findWrites(args, command, places, out, budget, depth, top);
  if (SHELLS.has(name)) return shellCodeWrites(args, command, places, out, budget, depth, top);
  if (name === 'eval') {
    scanText(args.map((w) => w.value).join(' '), places, out, budget, depth + 1, top);
    return false;
  }
  if (INTERPRETER.test(name)) return interpreterWrites(name, args, command, places, out, top);
  return false;
}

/**
 * Ключи perl и ruby до программы: -i (на месте; всё после i в связке — расширение копии), -e (perl -E тоже; дальше в
 * связке или следующим словом — код). Ключи разбираются только до первого слова-не-ключа: perl -e '…' xcodebuild
 * -disableAutomaticPackageResolution — это не perl -i (повтор вопросов ночи 11.12.2026). Ключи со значением (-I папка,
 * ruby -r json) съедают своё значение — иначе perl -I . -pi … терял -i (обзор 13.12.2026). Без -e первое слово — файл
 * программы, остальное — файлы для -i.
 * @param {'perl' | 'ruby'} lang
 * @returns {{ inPlace: boolean, files: Word[] }}
 */
function perlSwitches(lang, args) {
  // Код: у perl -e и -E, у ruby только -e (-E — кодировка). Значение в связке или следующим словом.
  const codeSwitch = lang === 'perl' ? /[eE]/ : /e/;
  const valued = lang === 'perl' ? /[IMm]/ : /[rICEFKTW]/;
  let inPlace = false;
  let code = false;
  let i = 0;
  for (; i < args.length; i++) {
    const value = args[i]?.value ?? '';
    if (value === '--') {
      i++;
      break;
    }
    if (!/^-./.test(value) || value.startsWith('--')) {
      if (value.startsWith('--')) continue;
      break;
    }
    for (let k = 1; k < value.length; k++) {
      const c = value[k] ?? '';
      if (c === 'i') {
        inPlace = true;
        break;
      }
      if (codeSwitch.test(c)) {
        code = true;
        if (k === value.length - 1) i++;
        break;
      }
      // -0 и -l берут восьмеричные цифры, дальше связка продолжается: -0pi — это -0 -p -i.
      if (c === '0' || c === 'l') {
        while (/[0-7]/.test(value[k + 1] ?? '')) k++;
        continue;
      }
      // Ключи со значением: остаток связки — значение; нет остатка — значение следующим словом.
      if (valued.test(c)) {
        if (k === value.length - 1) i++;
        break;
      }
      // perl -x, -d, -D, -F, -V, -C: значение только в связке.
      if (/[xdDFVC]/.test(c)) break;
    }
  }
  const rest = args.slice(i);
  return { inPlace, files: code ? rest : rest.slice(1) };
}

function gitWrites(args, places, out) {
  let i = 0;
  let here = places;
  for (; i < args.length && isOption(args[i]); i++) {
    const option = args[i].value;
    const next = args[i + 1];
    if (option === '-C' && next) here = samePlaces(here.flatMap((place) => changeDir(place, [next])));
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path'].includes(option)) i++;
  }
  const sub = args[i]?.value ?? '';
  const wrote = gitOutputs(sub, args.slice(i + 1), here, out);
  if (!['checkout', 'restore', 'rm', 'mv'].includes(sub)) return wrote;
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

/**
 * Файлы, которые git пишет по опции (обзор 11.12.2026, находка 9): --output=<файл> у log, diff, show, format-patch…;
 * format-patch -o <папка>; archive -o <файл>; config -f <файл> (кроме чтения: --get, --list…); bundle create <файл>.
 * @returns {boolean} пишет ли
 */
function gitOutputs(sub, rest, places, out) {
  let wrote = false;
  const target = (/** @type {Word | undefined} */ word, extra = {}) => {
    if (!word) return;
    add(out, `git ${sub}`, { ...word, ...extra }, places, 'target');
    wrote = true;
  };
  const tail = (/** @type {Word} */ word, /** @type {string} */ prefix) => ({ ...word, value: word.value.slice(prefix.length), ...(word.raw ? { raw: word.raw.replace(/^[^=]*=/, '') } : {}) });
  // Чтение: опции --get…, --list или подкоманда get/list первым словом (значение «get» у ключа — не чтение).
  const configRead = sub === 'config' && (rest.some((w) => /^(?:--get(?:-all|-regexp|-urlmatch|-color(?:bool)?)?|--list|-l)$/.test(w.value)) || /^(?:get|list)$/.test(rest.find((w) => !isOption(w))?.value ?? ''));
  for (let k = 0; k < rest.length; k++) {
    const word = rest[k];
    if (!word) continue;
    const v = word.value;
    if (v === '--') break;
    if (v.startsWith('--output=')) target(tail(word, '--output='));
    else if (v === '--output') target(rest[++k]);
    else if (sub === 'format-patch' && (v === '-o' || v === '--output-directory')) target(rest[++k], { under: true });
    else if (sub === 'format-patch' && v.startsWith('--output-directory=')) target(tail(word, '--output-directory='), { under: true });
    else if (sub === 'archive' && v === '-o') target(rest[++k]);
    else if (sub === 'archive' && /^-o./.test(v)) target({ ...word, value: v.slice(2) });
    else if (sub === 'config' && !configRead && (v === '-f' || v === '--file')) target(rest[++k]);
    else if (sub === 'config' && !configRead && v.startsWith('--file=')) target(tail(word, '--file='));
  }
  if (sub === 'bundle' && rest[0]?.value === 'create') target(operands(rest.slice(1))[0]);
  if (sub === 'config' && !configRead && configWrites(rest)) {
    // git config ключ значение без -f пишет в конфиг репозитория: <общая папка git>/config, с --worktree —
    // <папка git>/config.worktree. alias и core.fsmonitor там запускают код (обзор 13.12.2026). --global и --system —
    // вне репозитория (смену папки хуков там ловит block-no-verify).
    const worktree = rest.some((w) => w.value === '--worktree');
    for (const place of places) {
      const at = place.dir === null ? null : gitLocation(place.dir, worktree ? '--git-dir' : '--git-common-dir');
      if (at === '') continue;
      const file = at === null ? { value: '$(git config)', dynamic: true, hint: '.git/config' } : { value: path.join(at, worktree ? 'config.worktree' : 'config') };
      add(out, 'git config', file, [place], 'target');
      wrote = true;
    }
  }
  return wrote;
}

/** Пишет ли git config (без -f): set, unset…, --add, --unset…, или ключ со значением; --global и --system — не сюда. */
function configWrites(rest) {
  if (rest.some((w) => /^(?:--global|--system|-f|--file|--file=.*|--blob(?:=.*)?)$/.test(w.value))) return false;
  if (/^(?:set|unset|rename-section|remove-section|edit|replace-all)$/.test(rest.find((w) => !isOption(w))?.value ?? '')) return true;
  if (rest.some((w) => /^(?:--add|--unset(?:-all)?|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(w.value))) return true;
  const positionals = [];
  for (let k = 0; k < rest.length; k++) {
    const word = rest[k];
    if (!word) continue;
    if (word.value === '--') {
      positionals.push(...rest.slice(k + 1));
      break;
    }
    if (/^(?:--type|--default|--comment|-t)$/.test(word.value)) k++;
    else if (!isOption(word)) positionals.push(word);
  }
  return positionals.length >= 2;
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
 * (маски — как в оболочке, без учёта регистра); путь с .. — может. literal — слово из кода интерпретатора: * и ? там
 * не маски (обзор 11.12.2026, находка 8: * из комментария /** *\/ совпадал с любым файлом).
 */
export function suffixMatch(value, rel, literal = false) {
  const v = value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '').toLowerCase().split('/').filter((x) => x && x !== '.');
  const r = rel.toLowerCase().split('/').filter(Boolean);
  if (!v.length || v.includes('..')) return v.includes('..');
  if (v.length > r.length) return false;
  return v.every((segment, i) => {
    const target = r[r.length - v.length + i] ?? '';
    if (literal) return segment === target;
    return PLAIN_PATTERN.test(segment) ? fnmatch(segment, target) : true;
  });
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
        if (name === 'node_modules' || !isDirectory(child)) continue;
        if (test(child)) found.push(child);
        if (name !== '.git') next.push(child);
      }
    }
    level = next;
  }
  return { found, truncated: false };
}

/**
 * Папка ли это. stat бросает не только ENOENT: через файл .git рабочего дерева — ENOTDIR, на петле ссылок — ELOOP
 * (обзор 13.12.2026); хук от этого уходил в разбор по тексту и пропускал правку.
 */
export function isDirectory(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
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

function interpreterWrites(name, args, command, places, out, top) {
  const code = [];
  for (let i = 0; i < args.length; i++) {
    if (/^(?:-[A-Za-z]*[ceEr]|--eval|--print|-p)$/.test(args[i].value) && args[i + 1]) code.push(args[i + 1].value);
    // node --eval=код, --print=код
    else if (/^--(?:eval|print)=/.test(args[i].value)) code.push(args[i].value.slice(args[i].value.indexOf('=') + 1));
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
  // cat <<'EOF' | python3, echo '…' | node: код приходит из конвейера — смотрим весь текст команды (обзор 13.12.2026).
  if (!code.length && command.pipeFrom && !operands(args).some((w) => w.value !== '-')) code.push(top);
  const script = /^(?:perl|ruby)/.test(name);
  if (!code.some((text) => WRITE_API.test(text) || (script && SCRIPT_WRITES.test(text)))) return false;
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
    if (tokens.size >= 2000) break;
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
