#!/usr/bin/env node
// PreToolUse (Edit | Write | MultiEdit | Bash): правку того, что держит гейт перед продом, агент делает только с
// согласия Даши — хук отвечает permissionDecision "ask", и Claude Code спрашивает её. AGENTS.md: «Правка хуков, CI и
// порога — только с согласия Даши». Это защита от ошибки агента, а не замок (решение Даши 10.12.2026).
//   • всегда: scripts/hooks/**, .github/workflows/**, .claude/hooks/**, .claude/settings*.json, tools/dev/claude-guard/**,
//     .git/hooks/**, .git/config;
//   • vitest.config.ts — порог опускается, убирается или становится не числом; меняются coverage (include, exclude…),
//     тесты выпадают из прогона (include, exclude), включается allowOnly, меняется retry. Поднимать порог — можно;
//   • playwright.config.ts — сравнение снимков, нестабильные и забытые .only тесты, повторы, пропуск тестов;
//   • package.json в корне — скрипты, которые зовёт гейт (coverage, test, lint, typecheck, build, generate, e2e*);
//   • server/.golangci.yml и .oxlintrc.json — правило выключается или удаляется (строки исчезли, появились off,
//     disable, none, exclude…);
//   • Bash — команда пишет в охраняемый путь (lib/shell-writes.mjs): >, sed -i, tee, cp, mv, rm, chmod, git checkout --,
//     git … --output, ln на файл гейта…
//     Код интерпретатора (python3 - <<EOF, node -e) спрашивает, только если в нём назван путь гейта или .claude, .github,
//     .git, или код сам узнаёт папку git (--git-dir, --git-common-dir) или пишет разрешение (gate-consent): * в нём не
//     маска файлов, а слово server или имя дерева — не папка над гейтом (ложные вопросы ночи 11.12.2026). Код, который
//     зовёт оболочку, удаляет, переносит или обходит папки, меняет папку, — как оболочка: маски и все папки над гейтом,
//     shutil.rmtree('scripts') спрашивает (два уровня — решение Даши 11.12.2026, подтверждено 13.12.2026);
//   • .git — всё, кроме отметок обзора (agent-review) и info/exclude: hooks, config, commondir рабочего дерева…;
//   • правка через символическую или жёсткую ссылку — как правка файла за ней.
// Разрешение Даши на дерево: файл <git-common-dir>/gate-consent/<имя дерева>, в первой строке — дата «до»
// (ГГГГ-ММ-ДД включительно, по часам Мака). Пока оно действует, правка гейта в этом дереве идёт без вопросов — кроме
// самой охраны (.claude/hooks, .claude/settings*, tools/dev/claude-guard) и .git. Ставит его только Даша командой `!`;
// запись туда агентом — вопрос (решение Даши 11.12.2026: исполнители правят гейт по её списку, пока её нет).
// Корень — checkout TutorLess, в котором лежит файл (git rev-parse от ближайшей папки над ним, в корне есть
// .claude/hooks/protect-gates.mjs и AGENTS.md), а не папка сессии: соседние деревья TutorLess-* охраняются так же.
// Пути — без учёта регистра (APFS к нему не чувствителен). Файлы вне checkout TutorLess не трогаем. Непонятный вход —
// пропускаем; сам хук упал, а вход упоминает охраняемое — спрашиваем.
// Из сессий вне проекта (~/work/tutorless) хук зовёт диспетчер tools/dev/claude-guard/tutorless-guard.mjs.
// Тест: .claude/hooks/protect-gates.test.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dirsBelow, expandBraces, expandGlob, expandTarget, expandTilde, isDirectory, joinText, listDir, pathTokens, realDir, shellWrites, suffixMatch } from './lib/shell-writes.mjs';

/**
 * @typedef {{ root: string, rel: string }} Location
 * @typedef {{ locate?: (abs: string) => Location | null, readFile?: (abs: string) => string, cwd?: string | null, projectDir?: string | null, consent?: (root: string) => string | null, now?: () => Date }} Deps
 */

const ASK = ' Правка только с согласия Даши.';
/** @type {[string, string][]} */
const ALWAYS = [
  ['scripts/hooks', 'git-хук, часть гейта перед продом (typecheck → coverage → e2e → сборка → деплой).'],
  ['.github/workflows', 'проверка и деплой в GitHub Actions (гейт для пушей из облака).'],
  ['.claude/hooks', 'хук Claude, который охраняет гейт.'],
  ['.claude/settings.json', 'настройки Claude в проекте: хуки охраны и запреты.'],
  ['.claude/settings.local.json', 'настройки Claude в проекте: хуки охраны и запреты.'],
  ['tools/dev/claude-guard', 'диспетчер охраны гейта для сессий вне проекта.'],
  ['.git/hooks', 'git-хуки репозитория.'],
  ['.git/config', 'конфиг git: core.hooksPath и алиасы.'],
  ['.git/gate-consent', 'разрешение Даши на правку гейта в дереве: ставит его только она.'],
];
// Папки, внутри которых лежит охраняемое: rm -rf .claude, chmod -R scripts, git checkout -- . задевают его целиком.
const ANCESTORS = new Set(['', 'scripts', '.github', '.claude', 'tools', 'tools/dev', 'server', '.git']);
// Для простого кода интерпретатора (open, write) — только папки с точкой: «server», «scripts», «tools» и имя дерева там
// обычные слова.
const CODE_ANCESTORS = new Set(['.github', '.claude', '.git']);
// Код второго уровня (решение Даши 11.12.2026, подтверждено 13.12.2026): зовёт оболочку, удаляет, переносит, копирует
// или обходит папки, меняет папку — проверяется как оболочка. str.replace() и regex.exec() сюда не попадают: это не
// перенос и не запуск.
const BROAD_CODE = new RegExp(
  [
    String.raw`\bos\.(?:system|popen|exec\w*|spawn\w*|chdir|rename|renames|replace|removedirs|rmdir|walk|scandir|listdir)\b`,
    String.raw`\bsubprocess\b|\bshutil\.|\bchild_process\b|\bglob\b|\bFileUtils\b|\bDir\.|\bDeno\.|\bBun\.`,
    String.raw`\.(?:execSync|execFile\w*|spawn\w*|rmSync|rmdirSync|renameSync|cpSync|readdirSync|opendirSync|iterdir|rglob)\s*\(`,
    String.raw`\b(?:fs|fsp|promises)\.(?:rm|rmdir|rename|cp|readdir|opendir)\s*\(`,
    String.raw`\bprocess\.chdir\b|\bPath\([^)\n]*\)\.(?:rename|replace|rmdir)\b`,
  ].join('|'),
);
// То же для perl и ruby — только для их кода: в python и node слова move, exec и обратные кавычки бывают в обычном тексте
// (правка заметок скриптом), и ночные правки снова спрашивали бы (повтор вопросов 10–11.12.2026).
const BROAD_SCRIPT = /(?:^|[^.\w])(?:system|exec|qx|rmtree|remove_tree|chdir|rename|move|unlink)\s*[(\s'"]|\x60|%x\{|\bFile::(?:Path|Copy)\b/;
// Код, который сам узнаёт папку git или пишет разрешение Даши: куда он запишет, по словам не видно (обзор 11.12.2026,
// находка 3: subprocess git rev-parse --git-common-dir + open(…/gate-consent/<дерево>) выдавал разрешение без вопроса).
const CODE_MARKERS = ['gate-consent', 'git-common-dir', 'git-dir', 'git-path'];
// Слово кода с неизвестной папкой: только пути охраняемых папок, а не package.json или vitest.config — apps/web/package.json
// в коде — не гейт; сам package.json сверяется по имени (byName).
const CODE_PATH_MARKERS = ['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/settings', 'tools/dev/claude-guard', '.git/hooks', '.git/config', 'gate-consent'];
// Операции, которые меняют саму ссылку, а не файл за ней.
const NO_FOLLOW = /^(?:rm|rmdir|unlink|shred|srm|trash|mv|gmv|ln|gln|find -delete|git (?:rm|mv|checkout|restore))\b/;
// Что может найти find под своей папкой: охраняемое и папки над ним; у папок с хуками и CI — ещё и содержимое.
const FIND_CANDIDATES = ['scripts', 'scripts/hooks', '.github', '.github/workflows', '.claude', '.claude/hooks', '.claude/hooks/lib', '.claude/settings.json', '.claude/settings.local.json', 'tools', 'tools/dev', 'tools/dev/claude-guard', 'server', 'server/.golangci.yml', '.git', '.git/hooks', '.git/config', '.git/gate-consent', 'vitest.config.ts', 'playwright.config.ts', 'package.json', '.oxlintrc.json'];
const FIND_LISTED = new Set(['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/hooks/lib', 'tools/dev/claude-guard', '.git/hooks', '.git/gate-consent']);
// По тексту — когда путь не известен заранее (подстановка, cd "$X") или сам хук упал.
const MARKERS = ['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/settings', 'tools/dev/claude-guard', 'vitest.config', 'playwright.config', 'package.json', '.golangci', '.oxlintrc', '.git/hooks', '.git/config', 'gate-consent', 'git-common-dir', 'git-dir'];
// Сама охрана и .git: разрешение на дерево их не открывает.
const SELF = ['.claude/hooks', '.claude/settings.json', '.claude/settings.local.json', 'tools/dev/claude-guard', '.git'];
const NUMBER = /^\d+(?:\.\d+)?$/;

const lower = (/** @type {string} */ rel) => rel.toLowerCase().replace(/\/+$/, '');
const under = (/** @type {string} */ rel, /** @type {string} */ prefix) => rel === prefix || rel.startsWith(`${prefix}/`);
// В .git агент пишет только отметки обзора (agent-review, в общей папке или в папке дерева) и info/exclude. Остальное —
// устройство репозитория: commondir и config.worktree рабочего дерева подменяют папку git и её конфиг вместе с путём
// хуков (обзор 13.12.2026), HEAD и refs — то, что уходит в пуш.
const GIT_FREE = /^\.git\/(?:worktrees\/[^/]+\/)?agent-review(?:\/|$)|^\.git\/info\/exclude$/;
const alwaysReason = (/** @type {string} */ rel) => {
  const r = lower(rel);
  const found = ALWAYS.find(([prefix]) => under(r, prefix))?.[1];
  if (found) return found;
  return r.startsWith('.git/') && !GIT_FREE.test(r) ? 'устройство репозитория git (commondir, config.worktree, HEAD, refs…): правится командами git, а не руками.' : null;
};

/** Первый охраняемый признак в тексте (без учёта регистра) или null. */
export function marker(text) {
  const value = String(text ?? '').toLowerCase();
  return MARKERS.find((m) => value.includes(m)) ?? null;
}

// ─── Текст конфигов: комментарии, значения ключей, скобки ───

// Убирает комментарии (строчные и блочные) вне строк — закомментированный порог не должен считаться настоящим.
export function stripComments(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    out += c;
  }
  return out;
}

/** Значение с позиции from: скобка — до парной, иначе — до запятой, закрывающей скобки или конца строки на глубине 0. */
function valueAt(text, from) {
  let i = from;
  while (i < text.length && /[ \t]/.test(text[i] ?? '')) i++;
  const begin = i;
  let depth = 0;
  let quote = null;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      if (depth === 0) break;
      depth--;
      if (depth === 0 && /[{[(]/.test(text[begin] ?? '')) {
        i++;
        break;
      }
    } else if (depth === 0 && (c === ',' || c === '\n' || c === ';')) break;
  }
  return { value: text.slice(begin, i).trim(), start: begin, end: i };
}

/** Все значения ключа key: (или key =) в тексте без комментариев; упоминание без значения — сам ключ. */
function keyValues(text, key) {
  const values = [];
  for (const m of text.matchAll(new RegExp(`\\b${key}\\b(\\s*[:=](?!=))?`, 'g'))) {
    if (!m[1]) {
      values.push({ value: key, start: m.index, end: m.index + key.length });
      continue;
    }
    values.push(valueAt(text, m.index + m[0].length));
  }
  return values;
}

/** Элементы верхнего уровня внутри скобок {…} или […]: по запятым на глубине 0. */
function items(block) {
  const body = block.slice(1, -1);
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

const squash = (/** @type {string} */ s) => s.replace(/\s+/g, '');

// ─── vitest.config.ts ───

/** Пороги последнего блока thresholds как текст: { lines: '98.9', … }; нет блока — null. */
function thresholdEntries(text) {
  const blocks = keyValues(stripComments(text), 'thresholds').filter((v) => v.value !== 'thresholds');
  const last = blocks.at(-1);
  if (!last) return null;
  if (!last.value.startsWith('{')) return { '…': last.value };
  /** @type {Record<string, string>} */
  const entries = {};
  for (const item of items(last.value)) {
    const colon = item.indexOf(':');
    if (colon < 0) entries[item] = item;
    else entries[item.slice(0, colon).trim().replace(/^['"]|['"]$/g, '')] = item.slice(colon + 1).trim();
  }
  return entries;
}

/** Числовые пороги из текста vitest.config.ts: { lines: 99.5, … }. Нет блока — пустой объект. */
export function thresholds(text) {
  const entries = thresholdEntries(text) ?? {};
  return Object.fromEntries(Object.entries(entries).filter(([, v]) => NUMBER.test(v)).map(([k, v]) => [k, Number(v)]));
}

/** Какие пороги правка опускает, убирает или делает не числом: ['lines', …]. */
export function loweredThresholds(before, after) {
  const was = thresholds(before);
  const now = thresholdEntries(after) ?? {};
  return Object.keys(was).filter((k) => {
    const value = now[k];
    return value === undefined || !NUMBER.test(value) || Number(value) < (was[k] ?? 0);
  });
}

/** coverage без порогов (их сравнивает loweredThresholds) — одной строкой без пробелов. */
function coverageShape(text) {
  return keyValues(text, 'coverage')
    .filter((v) => v.value.startsWith('{'))
    .map((v) => squash(v.value.replace(/\bthresholds\s*:\s*\{[^]*?\}/, 'thresholds:{}')))
    .join('|');
}

/** Текст без блоков coverage: include и exclude, которые остались, — про то, какие тесты идут. */
function withoutCoverage(text) {
  let out = text;
  for (const v of keyValues(text, 'coverage').filter((x) => x.value.startsWith('{')).reverse()) out = out.slice(0, v.start) + out.slice(v.end);
  return out;
}

function vitestReasons(before, after) {
  const b = stripComments(before);
  const a = stripComments(after);
  const reasons = [];
  const lowered = loweredThresholds(before, after);
  if (lowered.length) reasons.push(`опускает, убирает или делает не числом порог покрытия (${lowered.join(', ')}) — AGENTS.md: «Порог не опускать»`);
  const wasEntries = thresholdEntries(before) ?? {};
  const strange = Object.entries(thresholdEntries(after) ?? {}).filter(([k, v]) => !NUMBER.test(v) && !lowered.includes(k) && wasEntries[k] !== v);
  if (strange.length) reasons.push(`порог не числом (${strange.map(([k, v]) => `${k}: ${v}`).join(', ')})`);
  if (keyValues(b, 'thresholds').length !== keyValues(a, 'thresholds').length) reasons.push('меняется число блоков thresholds');
  if (coverageShape(b) !== coverageShape(a)) reasons.push('меняет настройки coverage (include, exclude…): убрать файл из покрытия — то же, что опустить порог');
  const tests = (t) => keyValues(withoutCoverage(t), 'include').flatMap((v) => (v.value.startsWith('[') ? items(v.value) : [v.value]));
  const kept = new Set(tests(a));
  const dropped = tests(b).filter((x) => !kept.has(x));
  if (dropped.length) reasons.push(`тесты выпадают из прогона (include без ${dropped.join(', ')})`);
  const excludes = (t) => keyValues(withoutCoverage(t), 'exclude').map((v) => squash(v.value)).join('|');
  if (excludes(b) !== excludes(a)) reasons.push('меняет exclude тестов');
  const only = (t) => keyValues(t, 'allowOnly').map((v) => squash(v.value));
  const wasOnly = new Set(only(b));
  if (only(a).some((v) => v !== 'false' && !wasOnly.has(v))) reasons.push('включает allowOnly: забытый .only сузит прогон');
  if (only(b).join('|') !== only(a).join('|') && !reasons.some((r) => r.includes('allowOnly')) && only(a).length < only(b).length) reasons.push('убирает allowOnly: false');
  const retry = (t) => keyValues(t, 'retry').map((v) => squash(v.value)).join('|');
  if (retry(b) !== retry(a)) reasons.push('меняет retry: повтор прячет нестабильные тесты');
  return reasons.length ? `vitest.config.ts: ${reasons.join('; ')}.` : null;
}

// ─── playwright.config.ts ───

const PLAYWRIGHT_KEYS = ['maxDiffPixels', 'maxDiffPixelRatio', 'threshold', 'failOnFlakyTests', 'forbidOnly', 'retries', 'ignoreSnapshots', 'updateSnapshots', 'testIgnore', 'grepInvert'];

function playwrightReasons(before, after) {
  const b = stripComments(before);
  const a = stripComments(after);
  const shape = (t, key) => keyValues(t, key).map((v) => squash(v.value)).sort().join('|');
  const changed = PLAYWRIGHT_KEYS.filter((key) => shape(b, key) !== shape(a, key));
  return changed.length ? `playwright.config.ts: меняются ${changed.join(', ')} — сравнение снимков, нестабильные и забытые .only тесты, повторы, пропуск тестов.` : null;
}

// ─── package.json ───

const GATE_SCRIPTS = /^(?:pre|post)?(?:coverage|test|lint|typecheck|build|generate|e2e.*)$/;

function packageReasons(before, after) {
  const parse = (/** @type {string} */ t) => {
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  };
  const next = parse(after);
  if (next === undefined) return 'package.json после правки не разбирается — скрипты гейта не проверить.';
  const scripts = (/** @type {unknown} */ pkg) => {
    const s = pkg && typeof pkg === 'object' ? /** @type {{ scripts?: unknown }} */ (pkg).scripts : undefined;
    return s && typeof s === 'object' ? /** @type {Record<string, unknown>} */ (s) : {};
  };
  const was = scripts(parse(before));
  const now = scripts(next);
  const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => GATE_SCRIPTS.test(k) && was[k] !== now[k]);
  return changed.length ? `package.json: меняются скрипты гейта (${changed.join(', ')}) — их зовёт scripts/hooks/gate-web.` : null;
}

// ─── server/.golangci.yml, .oxlintrc.json ───

const WEAKENING = /\b(?:off|allow|disabled?|disable-all|none|false|exclu\w*|skip\w*|ignore\w*|nolint\w*)\b|"0"|:\s*0\b/i;

function lintReasons(before, after, rel) {
  const lines = (/** @type {string} */ t) => t.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#') && !s.startsWith('//'));
  const left = lines(after);
  const removed = [];
  for (const line of lines(before)) {
    const at = left.indexOf(line);
    if (at < 0) removed.push(line);
    else left.splice(at, 1);
  }
  const weak = left.filter((line) => WEAKENING.test(line));
  if (!removed.length && !weak.length) return null;
  const parts = [];
  if (removed.length) parts.push(`исчезли строки (${removed.slice(0, 3).join(' | ')})`);
  if (weak.length) parts.push(`появилось выключение (${weak.slice(0, 3).join(' | ')})`);
  return `${rel}: ${parts.join('; ')} — так выключают правило линтера.`;
}

/** @type {Record<string, (before: string, after: string, rel: string) => string | null>} */
const CONTENT = {
  'vitest.config.ts': vitestReasons,
  'playwright.config.ts': playwrightReasons,
  'package.json': packageReasons,
  'server/.golangci.yml': lintReasons,
  '.oxlintrc.json': lintReasons,
};

// ─── Где лежит файл ───

/** Текст файла после правки: Write — новое содержимое, Edit и MultiEdit — замены по очереди. */
export function applyEdit(current, toolName, input) {
  if (toolName === 'Write') return typeof input.content === 'string' ? input.content : current;
  const edits = toolName === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits : []) : [input];
  let next = current;
  for (const e of edits) {
    if (typeof e?.old_string !== 'string' || typeof e.new_string !== 'string' || e.old_string === '') continue;
    next = e.replace_all ? next.split(e.old_string).join(e.new_string) : next.replace(e.old_string, () => e.new_string);
  }
  return next;
}

const isDir = isDirectory;
const toplevels = new Map();

/** git rev-parse --show-toplevel; нет git — ближайшая папка выше с .git. */
function toplevel(dir) {
  if (toplevels.has(dir)) return toplevels.get(dir);
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', env, timeout: 3000 });
  let top = null;
  if (r.error) {
    for (let d = dir; ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, '.git'))) {
        top = d;
        break;
      }
      if (path.dirname(d) === d) break;
    }
  } else if (r.status === 0 && r.stdout.trim()) top = fs.realpathSync.native(r.stdout.trim());
  toplevels.set(dir, top);
  return top;
}

/**
 * Checkout TutorLess, в котором лежит путь (файл может ещё не существовать), и путь от его корня. Последнее звено не
 * разыменовывается: ссылка scripts/hooks/gate → /tmp/x — это всё ещё scripts/hooks/gate.
 * @param {string} abs
 * @returns {Location | null}
 */
export function locate(abs) {
  const tail = [];
  let probe = abs;
  if (!isDir(abs) || fs.lstatSync(abs).isSymbolicLink()) {
    tail.push(path.basename(abs));
    probe = path.dirname(abs);
  }
  while (!isDir(probe)) {
    tail.unshift(path.basename(probe));
    const up = path.dirname(probe);
    if (up === probe) return null;
    probe = up;
  }
  const real = fs.realpathSync.native(probe);
  // Внутри .git rev-parse корня не даёт: корень — папка над .git.
  const inGit = /^(.*?)\/\.git(?:\/|$)/.exec(real);
  const top = toplevel(inGit ? inGit[1] || '/' : real);
  if (!top || !fs.existsSync(path.join(top, '.claude/hooks/protect-gates.mjs')) || !fs.existsSync(path.join(top, 'AGENTS.md'))) return null;
  const rel = path.relative(top, path.join(real, ...tail)).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { root: top, rel };
}

const readFileOrEmpty = (/** @type {string} */ p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');

// ─── Разрешение Даши на дерево ───

const consents = new Map();

/**
 * Дата «до» из <git-common-dir>/gate-consent/<имя дерева> или null: файла нет, первая строка не начинается с ГГГГ-ММ-ДД.
 * @param {string} root — корень checkout
 * @returns {string | null}
 */
export function consentUntil(root) {
  if (consents.has(root)) return consents.get(root);
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', env, timeout: 3000 });
  let until = null;
  if (r.status === 0 && r.stdout.trim()) {
    const file = path.join(path.resolve(root, r.stdout.trim()), 'gate-consent', path.basename(root));
    // Первая строка: дата, после неё через пробел — пометка (за что разрешение).
    until = /^\s*(\d{4}-\d{2}-\d{2})(?:\s|$)/.exec(consentText(file))?.[1] ?? null;
  }
  consents.set(root, until);
  return until;
}

/**
 * Начало файла разрешения, только если это обычный файл. Папка на его месте роняла хук (EISDIR), и он уходил в разбор
 * по тексту, где правка гейта проходила без вопроса; канал (mkfifo) вешал чтение до тайм-аута хука; ссылка вела бы в
 * чужой файл (обзор 11.12.2026, находка 4). Не файл или не читается — разрешения нет.
 */
function consentText(file) {
  let fd = null;
  try {
    if (!fs.lstatSync(file).isFile()) return '';
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return '';
    const buffer = Buffer.alloc(256);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } catch {
    return '';
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** Сегодня по часам Мака: ГГГГ-ММ-ДД. */
const localDate = (/** @type {Date} */ now) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/**
 * Действует ли разрешение Даши на этот путь: дата не прошла, а путь — не сама охрана, не .git и не папка над ними
 * (rm -rf .claude, git checkout -- . задевают и охрану).
 * @param {Location} where @param {Required<Deps>} deps
 */
function consented(where, deps) {
  const rel = lower(where.rel);
  if (!rel || SELF.some((p) => under(rel, p) || under(p, rel))) return false;
  const until = deps.consent(where.root);
  return until !== null && until >= localDate(deps.now());
}

/** «(дерево TutorLess-fix-x)», если правка не в папке сессии. */
function treeNote(root, projectDir) {
  if (!projectDir) return '';
  try {
    if (fs.realpathSync.native(projectDir) === root) return '';
  } catch {
    // Папки сессии нет на диске — пометим дерево.
  }
  return ` (дерево ${path.basename(root)})`;
}

// ─── Ссылки на охраняемое ───

/** Охраняемое под папкой (сама папка — тоже кандидат), когда она внутри checkout: base — её путь от корня. */
function protectedUnder(start, base) {
  const found = fs.existsSync(start) ? [start] : [];
  for (const rel of FIND_CANDIDATES) {
    if (base && rel !== base && !rel.startsWith(`${base}/`)) continue;
    const abs = path.join(start, rel.slice(base.length).replace(/^\//, ''));
    if (!fs.existsSync(abs)) continue;
    if (abs !== start) found.push(abs);
    if (FIND_LISTED.has(rel)) found.push(...listDir(abs));
  }
  return found;
}

/** Куда ведёт цепочка символических ссылок (до 8 звеньев; висячая — тоже: запись создаст файл там) или null. */
function linkTarget(abs) {
  let current = abs;
  for (let hop = 0; hop < 8; hop++) {
    try {
      if (!fs.lstatSync(current).isSymbolicLink()) break;
      // От настоящей папки ссылки: D → apps/web, а в D ссылка ../../scripts/hooks/gate (обзор 13.12.2026).
      current = path.resolve(realDir(path.dirname(current)), fs.readlinkSync(current));
    } catch {
      break;
    }
  }
  return current === abs ? null : current;
}

/** Корни checkout, которые хук знает: папка команды и папка сессии. */
function knownRoots(deps) {
  const roots = new Set();
  for (const dir of [deps.cwd, deps.projectDir]) {
    const where = dir ? deps.locate(path.resolve(dir)) : null;
    if (where) roots.add(where.root);
  }
  return [...roots];
}

/**
 * Другие имена того же файла: куда ведёт символическая ссылка и охраняемые файлы известных checkout с тем же inode
 * (жёсткая ссылка). Запись через них правит гейт (обзор 11.12.2026, находка 10). locate() последнее звено не
 * разыменовывает намеренно — ссылка scripts/hooks/gate → /tmp/x остаётся scripts/hooks/gate, — поэтому смотрим обе стороны.
 * @param {string} abs @param {Required<Deps>} deps
 */
function aliases(abs, deps) {
  const out = [];
  const target = linkTarget(abs);
  if (target) out.push(target);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return out;
  }
  if (!stat.isFile() || stat.nlink < 2) return out;
  for (const candidate of knownRoots(deps).flatMap((root) => protectedUnder(root, ''))) {
    const other = fs.statSync(candidate, { throwIfNoEntry: false });
    if (other && other.ino === stat.ino && other.dev === stat.dev && candidate !== abs) out.push(candidate);
  }
  return out;
}

// ─── Решение ───

function decideEdit(input, deps) {
  const file = input?.tool_input?.file_path;
  if (typeof file !== 'string' || !file) return null;
  const abs = path.resolve(deps.cwd ?? '/', expandTilde(file));
  // Правка через ссылку пишет в файл за ней.
  for (const target of [abs, ...aliases(abs, deps)]) {
    const reason = editReason(target, input, deps);
    if (reason) return reason;
  }
  return null;
}

/** Причина спросить про правку файла abs или null. */
function editReason(abs, input, deps) {
  const where = deps.locate(abs);
  if (!where || !where.rel) return null;
  const note = treeNote(where.root, deps.projectDir);
  const always = alwaysReason(where.rel);
  let reason = always ? `${where.rel}${note} — ${always}${ASK}` : null;
  if (!reason) {
    const check = CONTENT[lower(where.rel)];
    if (!check) return null;
    const before = deps.readFile(abs);
    const found = check(before, applyEdit(before, input.tool_name, input.tool_input), lower(where.rel));
    if (!found) return null;
    reason = `${found.replace(/^([^:]+):/, `$1${note}:`)}${ASK}`;
  }
  // Разрешение Даши смотрим, только когда правка охраняемая: git rev-parse на каждую правку — лишние 7–25 мс
  // (обзор 11.12.2026, находка 7).
  return consented(where, deps) ? null : reason;
}

/**
 * Охраняемое для записи из терминала: всё из ALWAYS и CONTENT и папки над ними. ancestors — какие папки над охраняемым
 * считать: для кода интерпретатора только папки с точкой.
 */
function bashReason(rel, ancestors = ANCESTORS) {
  const r = lower(rel);
  return alwaysReason(r) ?? (CONTENT[r] ? 'часть гейта (порог, скрипты, линтер); что именно меняется, из терминала не видно.' : null) ?? (ancestors.has(r) ? 'папка, в которой лежит часть гейта.' : null);
}

/**
 * Пути из соседних строк кода: os.path.join('scripts', 'hooks', 'gate'), Path('scripts') / 'hooks' / 'gate',
 * 'scripts' + '/hooks/gate' — одной строкой через / (обзор 13.12.2026: путь гейта по частям проходил).
 * @param {string} text
 */
function joinedLiterals(text) {
  const runs = [];
  for (const m of text.matchAll(/(['"])[^'"\n]*\1(?:\s*\)?\s*(?:,|\/|\+)\s*(?:Path\(\s*)?(['"])[^'"\n]*\2)+/g)) {
    const parts = [...m[0].matchAll(/(['"])([^'"\n]*)\1/g)].map((p) => p[2] ?? '');
    runs.push(parts.join('/').replace(/\/{2,}/g, '/'));
    if (runs.length >= 200) break;
  }
  return runs;
}

/** Слово кода похоже на маску пути: есть косая черта и хотя бы одна часть без * ? [ (scripts/*\/gate, а не * или *\/). */
const codeGlob = (/** @type {string} */ token) => token.includes('/') && token.split('/').some((part) => part && !/[*?[]/.test(part));

function decideBash(command, deps) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const ask = (/** @type {string} */ op, /** @type {string} */ shown, /** @type {string} */ why) => `Команда пишет в ${shown} (${op}) — ${why}${ASK}`;
  /**
   * @param {string} abs @param {string} op @param {Set<string>} [ancestors]
   * @param {boolean} [link] — цель — то, на что ставится ссылка (ln, cp -l/-s)
   */
  const check = (abs, op, ancestors = ANCESTORS, link = false) => {
    // Запись через ссылку правит файл за ней; rm, mv и ln меняют саму ссылку. На что ставится ссылка — смотрим и
    // дальше по цепочке: ln -s /tmp/g2 /tmp/g, где /tmp/g2 → гейт.
    const follow = link || !NO_FOLLOW.test(op);
    for (const target of follow ? [abs, ...aliases(abs, deps)] : [abs]) {
      /** @type {Location | null} */
      let where;
      try {
        where = deps.locate(target);
      } catch (error) {
        // Петля ссылок или сбой диска: куда пишет команда, не разобрать (обзор 13.12.2026).
        return ask(op, target, `путь не разобрать (${error instanceof Error ? error.message : String(error)}).`);
      }
      if (!where) continue;
      // rm -rf всего checkout (уборка дерева задачи) — не правка гейта.
      if (!where.rel && /^(?:rm|rmdir|trash)$/.test(op)) continue;
      const why = bashReason(where.rel, ancestors);
      if (!why || consented(where, deps)) continue;
      const shown = `${where.rel || '.'}${treeNote(where.root, deps.projectDir)}`;
      return link ? `Команда ставит ссылку на ${shown} (${op}) — ${why} Через ссылку его можно править мимо охраны.${ASK}` : ask(op, shown, why);
    }
    return null;
  };
  const byText = (/** @type {string} */ text, /** @type {string} */ op, markers = MARKERS, shown = text) => {
    const value = text.toLowerCase();
    const found = markers.find((m) => value.includes(m));
    return found ? ask(op, shown, `путь не известен заранее, а в нём ${found}.`) : null;
  };
  // Что под папкой find (или шаблона xargs -I). Папка над деревьями (~/work/tutorless) — охраняемое каждого checkout
  // ниже; обход упёрся в предел — не знаем (null), спрашиваем.
  const underFind = (/** @type {string} */ start) => {
    const where = deps.locate(start);
    if (where) return protectedUnder(start, lower(where.rel));
    const below = dirsBelow(start, 2, (d) => fs.existsSync(path.join(d, '.claude/hooks/protect-gates.mjs')) && fs.existsSync(path.join(d, 'AGENTS.md')));
    if (below.truncated) return null;
    // Известные checkout глубже двух уровней (find ~ -name gate -delete из сессии в ~/work/tutorless) — тоже под ней.
    const real = realDir(start);
    const deeper = knownRoots(deps).filter((root) => root.startsWith(`${real}/`) && !below.found.includes(root));
    return [...below.found, ...deeper].flatMap((root) => protectedUnder(root, ''));
  };
  // Охраняемое известных checkout (папка команды и папка сессии): с ним сверяем пути из неизвестной папки (cd -, popd).
  /** @type {string[] | null} */
  let known = null;
  const knownProtected = () => {
    if (known) return known;
    known = [];
    for (const root of knownRoots(deps)) {
      for (const abs of protectedUnder(root, '')) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (rel && bashReason(rel)) known.push(rel);
      }
    }
    return known;
  };
  /** code — слово из кода интерпретатора: * в нём не маска, а папки над гейтом — только с точкой (CODE_ANCESTORS). */
  const byName = (/** @type {string} */ value, /** @type {string} */ op, code = false) => {
    const hit = knownProtected().find((rel) => (!code || bashReason(rel, CODE_ANCESTORS)) && suffixMatch(value, rel, code));
    return hit ? ask(op, value, `папка команды не известна заранее (cd -, popd, cd "$X", незнакомая опция обёртки), а это может быть ${hit}.`) : null;
  };
  const scan = shellWrites(command, deps.cwd ?? null);
  if (scan.tooComplex) return byText(command, 'слишком сложная команда');
  const opaque = [...scan.opaque];
  for (const target of scan.targets) {
    if (target.role === 'read') continue;
    // Принцип: разбор не доказал, что охраняемое не задето, — спросить.
    if (target.unknown) return ask(target.op, 'пути со входа xargs', 'какие файлы придут со входа, заранее не известно.');
    const paths = expandTarget(target);
    if (paths === null) {
      const reason = byText(joinText(target.dirText, target.value), target.op);
      if (reason) return reason;
      if (target.under) return ask(target.op, target.value, 'папка find не известна заранее, а под ней может быть что угодно.');
      if (target.dynamic) {
        // Неизвестная переменная несёт текст своего присваивания: d=$(git -C x rev-parse --git-common-dir)/gate-consent —
        // путь не известен, но в нём gate-consent.
        const hinted = target.hint ? byText(target.hint, target.op, MARKERS, target.raw ?? target.value) : null;
        if (hinted) return hinted;
        // Известное начало пути ничего не доказывает: в неизвестной части может быть .. (обзор 13.12.2026). Доказать
        // может только литеральный хвост ($X/out.log); без хвоста — вопрос.
        if (!target.suffix) return ask(target.op, target.value, 'путь из подстановки ($…) не известен заранее.');
        const named = byName(target.suffix, target.op);
        if (named) return named;
        continue;
      }
      const named = byName(target.value, target.op);
      if (named) return named;
      continue;
    }
    if (target.under) {
      for (const start of paths) {
        const found = underFind(start);
        if (found === null) return ask(target.op, start, 'find по большой папке: что он найдёт, заранее не проверить.');
        for (const candidate of found) {
          const reason = check(candidate, target.op);
          if (reason) return reason;
        }
      }
      continue;
    }
    for (const abs of paths) {
      if (abs.startsWith('/dev/')) continue;
      const reason = check(abs, target.op, ANCESTORS, target.role === 'link');
      if (reason) return reason;
    }
  }
  for (const { text, dir, code } of opaque) {
    // Два уровня для кода (решение Даши 11.12.2026, подтверждено 13.12.2026): код, который зовёт оболочку, удаляет,
    // переносит или обходит папки, меняет папку, — как оболочка: маски и все папки над гейтом. Простая запись файла —
    // узко: только пути гейта и папки с точкой, чтобы ночные правки скриптом не спрашивали.
    const interpreter = path.basename(text.slice(0, text.indexOf('\n') >>> 0));
    const broad = code && (BROAD_CODE.test(text) || (/^(?:perl|ruby)/.test(interpreter) && BROAD_SCRIPT.test(text)));
    if (code) {
      const lowered = text.toLowerCase();
      const found = CODE_MARKERS.find((m) => lowered.includes(m));
      if (found) return `Код интерпретатора упоминает ${found}: он сам узнаёт папку git или пишет разрешение на гейт, и куда он запишет, заранее не видно.${ASK}`;
      // Путь гейта, названный в коде, — вопрос при любой папке команды: tree + '/scripts/hooks/gate' из папки над деревьями,
      // os.path.join('scripts', 'hooks', 'gate') — по частям (обзор 13.12.2026).
      // Путь, который ложится в известный checkout, проверяет check() ниже — с разрешением Даши на дерево; здесь — только
      // те, что никуда не ложатся.
      const lands = (/** @type {string} */ piece) => {
        if (dir === null) return false;
        const candidates = [path.resolve(dir, expandTilde(piece)), ...(piece.startsWith('/') ? [path.join(dir, piece)] : [])];
        return candidates.some((candidate) => {
          try {
            return deps.locate(candidate) !== null;
          } catch {
            return false;
          }
        });
      };
      for (const piece of [...pathTokens(text), ...joinedLiterals(text)]) {
        const named = byText(piece, 'код интерпретатора', CODE_PATH_MARKERS);
        if (named && !lands(piece)) return named;
      }
    }
    const op = code ? 'код интерпретатора' : 'запись неизвестно куда: xargs, конвейер в оболочку';
    const ancestors = code && !broad ? CODE_ANCESTORS : ANCESTORS;
    for (const token of [...pathTokens(text), ...(code ? joinedLiterals(text) : [])]) {
      if (/[$`\u0000]/.test(token) || dir === null) {
        const plain = !/[$`\u0000]/.test(token);
        const reason = code
          ? (dir === null && plain ? byName(token, op, !broad) : null)
          : (byText(token, op) ?? (dir === null && plain ? byName(token, op) : null));
        if (reason) return reason;
        continue;
      }
      const abs = path.resolve(dir, expandTilde(token));
      // Простой код — не оболочка: {a,b} и * там не раскрываются (/** … *\/ в комментарии — не маска). Код с обходом
      // папок (glob, os.walk) и оболочкой — раскрываются.
      const paths = code && !broad ? (codeGlob(token) ? expandGlob(abs) : [abs]) : expandBraces(abs).flatMap(expandGlob);
      // root + '/scripts/hooks/gate', f"{root}/vitest.config.ts": слово с / в начале — ещё и хвост пути от папки команды.
      if (code && token.startsWith('/')) paths.push(path.join(dir, token));
      for (const p of paths) {
        const reason = check(p, op, ancestors);
        if (reason) return reason;
      }
    }
  }
  return null;
}

/**
 * Решение по входу хука. null — пропустить, строка — причина спросить Дашу.
 * @param {unknown} input — JSON хука PreToolUse
 * @param {Deps} [options] — подмены для тестов; по умолчанию git и диск, cwd — из входа
 * @returns {string | null}
 */
export function decide(input, options = {}) {
  if (!input || typeof input !== 'object') return null;
  const data = /** @type {{ cwd?: unknown, tool_name?: unknown, tool_input?: { command?: unknown, file_path?: unknown } }} */ (input);
  const deps = {
    locate: options.locate ?? locate,
    readFile: options.readFile ?? readFileOrEmpty,
    cwd: options.cwd ?? (typeof data.cwd === 'string' ? data.cwd : null),
    projectDir: options.projectDir ?? null,
    consent: options.consent ?? consentUntil,
    now: options.now ?? (() => new Date()),
  };
  if (data.tool_name === 'Bash') return decideBash(data.tool_input?.command, deps);
  return decideEdit(data, deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (raw += chunk));
  process.stdin.on('end', () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    const projectDir = process.env.CLAUDE_PROJECT_DIR || null;
    let reason = null;
    try {
      reason = decide(input, { cwd: typeof input?.cwd === 'string' ? input.cwd : projectDir, projectDir });
    } catch (error) {
      const found = marker(JSON.stringify(input?.tool_input ?? ''));
      if (found) reason = `Хук protect-gates упал (${error instanceof Error ? error.message : String(error)}), а правка задевает ${found}.${ASK}`;
    }
    if (reason) {
      process.stdout.write(
        JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } }),
      );
    }
    process.exit(0);
  });
}
