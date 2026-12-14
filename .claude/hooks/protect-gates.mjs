#!/usr/bin/env node
// PreToolUse (Edit | Write | MultiEdit | Bash): правку того, что держит гейт перед продом, хук не останавливает и не
// спрашивает (решение Даши 13.12.2026: «НИКОГДА не запрашивай» разрешения — окна стояли у всех сессий), а записывает
// строкой в журнал правок гейта (lib/gate-journal.mjs: agent-tasks/gate-edits.log). Обзор перед пушем сверяет правки
// гейта по журналу с задачей (AGENTS.md, «Границы»). Охраняется:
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
//     .git, или код сам узнаёт папку git (--git-dir, --git-common-dir): * в нём не
//     маска файлов, а слово server или имя дерева — не папка над гейтом (ложные вопросы ночи 11.12.2026). Код, который
//     зовёт оболочку, удаляет, переносит или обходит папки, меняет папку, — как оболочка: маски и все папки над гейтом,
//     shutil.rmtree('scripts') спрашивает (два уровня — решение Даши 11.12.2026, подтверждено 13.12.2026);
//   • .git — всё, кроме отметок обзора (agent-review) и info/exclude: hooks, config, commondir рабочего дерева…;
//   • правка через символическую или жёсткую ссылку — как правка файла за ней.
// Корень — checkout TutorLess, в котором лежит файл (git rev-parse от ближайшей папки над ним, в корне есть
// .claude/hooks/protect-gates.mjs и AGENTS.md), а не папка сессии: соседние деревья TutorLess-* охраняются так же.
// Пути — без учёта регистра (APFS к нему не чувствителен). Файлы вне checkout TutorLess не трогаем. Непонятный вход —
// пропускаем; сам хук упал, а вход упоминает охраняемое — записываем.
// Из сессий вне проекта (~/work/tutorless) хук зовёт диспетчер tools/dev/claude-guard/tutorless-guard.mjs.
// Тест: .claude/hooks/protect-gates.test.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeJournal } from './lib/gate-journal.mjs';
import { dirsBelow, expandBraces, expandGlob, expandTarget, expandTilde, isDirectory, joinText, listDir, pathTokens, realDir, shellWrites, suffixMatch } from './lib/shell-writes.mjs';

/**
 * @typedef {{ root: string, rel: string }} Location
 * @typedef {{ locate?: (abs: string) => Location | null, readFile?: (abs: string) => string, cwd?: string | null, projectDir?: string | null }} Deps
 */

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
    String.raw`\bos\.(?:system|popen|exec\w*|spawn\w*|chdir|rename|renames|replace|removedirs|rmdir|walk|scandir|listdir|l?chmod|l?chown|l?chflags)\b`,
    String.raw`\bsubprocess\b|\bshutil\b|\bchild_process\b|\bglob\b|\bFileUtils\b|\bDir\.|\bDeno\.|\bBun\.|\bfs\.promises\b`,
    // Вызов без префикса — после import или деструктуризации: const { rmSync } = require('fs'); rmSync('scripts', …),
    // from shutil import rmtree (обзор 13.12.2026). Не после точки: regex.exec() — не запуск. Пробел перед скобкой — тоже
    // вызов: rmSync ('scripts') (обзор 14.12.2026); слова текста сюда не доходят — строки и комментарии уже вырезаны.
    // chmod и chown папки над гейтом закрывают к нему доступ, как и удаление (обзор 14.12.2026).
    // from os import system, popen; from subprocess import check_output, system2 в R — запуск оболочки; unlink(…,
    // recursive = TRUE) в R удаляет папку (обзор 14.12.2026).
    String.raw`\bunlink\s*\([^)]*\brecursive\s*=`,
    String.raw`(?:^|[^.\w])(?:exec\w*|system2?|popen\w*|getoutput|getstatusoutput|check_output|check_call|spawn\w*|fork|rm|rmdir|cp|readdir|opendir|rmSync|rmdirSync|renameSync|cpSync|readdirSync|opendirSync|rmtree|removedirs|copytree|move|rename|renames|chdir|walk|scandir|listdir|l?chmod|l?chown|l?chmodSync|l?chownSync)\s*\(`,
    // Метод: p.rename(…) у Path('scripts'), cp.execSync(…), dir.iterdir(), require('fs').rm(…) — те же операции, что и
    // вызовом без префикса (обзор 14.12.2026: require('fs').rm('scripts', …) шло как простая запись). str.replace() и
    // regex.exec() сюда не входят — это не перенос и не запуск.
    String.raw`\.(?:execSync|execFile\w*|spawn\w*|fork|rm|rmSync|rmdir|rmdirSync|rename|renames|renameSync|cp|cpSync|readdir|readdirSync|opendir|opendirSync|removedirs|chdir|scandir|listdir|iterdir|glob|rglob|walk|rmtree|copytree|move|l?chmod|l?chown|l?chmodSync|l?chownSync)\s*\(`,
    String.raw`\b(?:fs|fsp|promises)\.(?:rm|rmdir|rename|cp|readdir|opendir|l?chmod|l?chown)\s*\(`,
    String.raw`\bprocess\.chdir\b`,
  ].join('|'),
);
// Имена модулей в кавычках — по полному тексту (в коде без строк их нет): require('child_process'), 'node:fs/promises'.
const BROAD_MODULES = /\bchild_process\b|\bfs\/promises\b|\bnode:fs\b/;
// То же для perl и ruby — только для их кода: в python и node слова move, exec и обратные кавычки бывают в обычном тексте
// (правка заметок скриптом), и ночные правки снова спрашивали бы (повтор вопросов 10–11.12.2026). Вызов через модуль —
// Kernel.system, CORE::exec, IO.popen, Open3, Process.spawn — тот же запуск, chmod и chown — как удаление (обзор
// 14.12.2026).
const BROAD_SCRIPT = new RegExp(
  [
    String.raw`(?:^|[^.\w])(?:system|exec|qx|rmtree|remove_tree|chdir|rename|move|unlink|rmdir|chmod|chown)\s*[(\s'"]`,
    String.raw`\b(?:Kernel|CORE|POSIX)(?:\.|::)(?:system|exec|spawn|fork|chdir|rename|unlink|rmdir|chmod|chown)\b`,
    String.raw`\bFile\.(?:l?chmod|l?chown|rename|symlink|link)\b|\bIO\.popen\b|\bOpen3\b|\b(?:Process|PTY)\.spawn\b|\bFile::(?:Path|Copy)\b`,
  ].join('|'),
);
// Подстановка оболочки в perl и ruby — по полному тексту: withoutLiterals считает `…` строкой и вырезает её
// (обзор 14.12.2026: File.write("/tmp/out", `rm -rf scripts`) шло как простая запись). %x и qx — с любой скобкой.
const SCRIPT_SUBST = /\x60|%x[^\w\s]|\bqx\s*[^\w\s]/;
// Код, который сам узнаёт папку git: куда он запишет, по словам не видно (обзор 11.12.2026, находка 3: subprocess git
// rev-parse --git-common-dir + open(…/hooks/pre-push) шло мимо охраны).
const CODE_MARKERS = ['git-common-dir', 'git-dir', 'git-path'];
// Слово кода с неизвестной папкой: только пути охраняемых папок, а не package.json или vitest.config — apps/web/package.json
// в коде — не гейт; сам package.json сверяется по имени (byName).
const CODE_PATH_MARKERS = ['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/settings', 'tools/dev/claude-guard', '.git/hooks', '.git/config'];
const HINT_MARKERS = [...CODE_PATH_MARKERS, 'git-common-dir', 'git-dir', 'git-path'];
// Операции, которые меняют саму ссылку, а не файл за ней.
const NO_FOLLOW = /^(?:rm|rmdir|unlink|shred|srm|trash|mv|gmv|ln|gln|find -delete|git (?:rm|mv|checkout|restore))\b/;
// Что может найти find под своей папкой: охраняемое и папки над ним; у папок с хуками и CI — ещё и содержимое.
const FIND_CANDIDATES = ['scripts', 'scripts/hooks', '.github', '.github/workflows', '.claude', '.claude/hooks', '.claude/hooks/lib', '.claude/settings.json', '.claude/settings.local.json', 'tools', 'tools/dev', 'tools/dev/claude-guard', 'server', 'server/.golangci.yml', '.git', '.git/hooks', '.git/config', 'vitest.config.ts', 'playwright.config.ts', 'package.json', '.oxlintrc.json'];
const FIND_LISTED = new Set(['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/hooks/lib', 'tools/dev/claude-guard', '.git/hooks']);
// По тексту — когда путь не известен заранее (подстановка, cd "$X") или сам хук упал.
const MARKERS = ['scripts/hooks', '.github/workflows', '.claude/hooks', '.claude/settings', 'tools/dev/claude-guard', 'vitest.config', 'playwright.config', 'package.json', '.golangci', '.oxlintrc', '.git/hooks', '.git/config', 'git-common-dir', 'git-dir'];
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
 * разыменовывается: ссылка scripts/hooks/gate → /tmp/x — это всё ещё scripts/hooks/gate. Для служебной папки рабочего
 * дерева (.git/worktrees/<имя>/…) корень — само дерево, а rel — путь от основного checkout.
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
  // Служебная папка рабочего дерева (<основной>/.git/worktrees/<имя>: commondir, config.worktree, HEAD) меняет это
  // дерево, а не основной checkout: корень — дерево, чтобы журнал записал строку с его именем (обзор 14.12.2026). rel
  // остаётся путём от основного checkout — по нему решается, гейт ли это.
  const admin = /^\.git\/worktrees\/([^/]+)(?:\/|$)/.exec(rel);
  return { root: (admin && worktreeRoot(path.join(top, '.git/worktrees', admin[1] ?? ''))) || top, rel };
}

/**
 * Корень рабочего дерева TutorLess по его служебной папке в общей папке git или null: в файле gitdir — путь к файлу
 * <дерево>/.git (абсолютный или от служебной папки, worktree.useRelativePaths).
 * @param {string} admin — <основной>/.git/worktrees/<имя>
 */
function worktreeRoot(admin) {
  let pointer;
  try {
    pointer = fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim();
  } catch {
    return null;
  }
  if (!pointer) return null;
  const tree = path.dirname(path.resolve(admin, pointer));
  if (!fs.existsSync(path.join(tree, '.claude/hooks/protect-gates.mjs')) || !fs.existsSync(path.join(tree, 'AGENTS.md'))) return null;
  try {
    return fs.realpathSync.native(tree);
  } catch {
    return null;
  }
}

const readFileOrEmpty = (/** @type {string} */ p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');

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

/** Корни checkout, которые хук знает: папка команды, папка сессии и их основной checkout (для рабочего дерева). */
function knownRoots(deps) {
  const roots = new Set();
  for (const dir of [deps.cwd, deps.projectDir]) {
    const where = dir ? deps.locate(path.resolve(dir)) : null;
    if (!where) continue;
    roots.add(where.root);
    const main = mainCheckout(where.root);
    if (main && deps.locate(main)) roots.add(main);
  }
  return [...roots];
}

const mains = new Map();
/** Основной checkout рабочего дерева (папка над общей папкой git) или null. */
function mainCheckout(root) {
  if (!mains.has(root)) {
    const env = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_COMMON_DIR;
    const r = spawnSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', env, timeout: 3000 });
    const common = r.status === 0 ? r.stdout.trim() : '';
    mains.set(root, common.endsWith('/.git') ? path.dirname(common) : null);
  }
  return mains.get(root);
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
  deps.found = where;
  if (always) return `${where.rel}${note} — ${always}`;
  const check = CONTENT[lower(where.rel)];
  if (!check) return null;
  const before = deps.readFile(abs);
  const found = check(before, applyEdit(before, input.tool_name, input.tool_input), lower(where.rel));
  if (!found) deps.found = null;
  return found ? found.replace(/^([^:]+):/, `$1${note}:`) : null;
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
  const take = (/** @type {string} */ found) => {
    const parts = [...found.matchAll(/(['"])([^'"\n]*)\1/g)].map((p) => p[2] ?? '');
    runs.push(parts.join('/').replace(/\/{2,}/g, '/'));
  };
  // Через запятую — только аргументы join, resolve, joinpath, Path(…): список ['scripts', 'hooks', 'server'] в тексте —
  // не путь (обзор 13.12.2026). Path('scripts').joinpath('hooks', 'gate') — одним путём.
  for (const m of text.matchAll(/(?:\bjoin|\bresolve|\bjoinpath|\bPath)\(\s*((['"])[^'"\n]*\2(?:\s*\)?\s*(?:,|\/|\+|\.joinpath\()\s*(?:Path\(\s*)?(['"])[^'"\n]*\3)*)/g)) take(m[1] ?? '');
  for (const m of text.matchAll(/(['"])[^'"\n]*\1(?:\s*\)?\s*(?:\/|\+)\s*(?:Path\(\s*)?(['"])[^'"\n]*\2)+/g)) take(m[0]);
  return runs.slice(0, 200);
}

/**
 * Пути гейта известных checkout (и сами корни), с которыми совпадает абсолютная маска; не совпала ни с одним — сама
 * маска как путь. * и ? — внутри одного сегмента, как в оболочке.
 * @param {string} pattern @param {Required<Deps> & { found: Location | null }} deps
 */
function globAgainstKnown(pattern, deps) {
  const segment = (/** @type {string} */ part) => part.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\[!/g, '[^');
  let re;
  try {
    re = new RegExp(`^${pattern.split('/').map(segment).join('/')}$`, 'i');
  } catch {
    return [pattern];
  }
  const roots = new Set([...knownRoots(deps), ...prefixRoots(pattern, deps)]);
  const candidates = [...roots].flatMap((root) => [root, ...protectedUnder(root, '')]);
  const hits = candidates.filter((candidate) => re.test(candidate));
  return hits.length ? hits : [pattern];
}

/**
 * Checkout TutorLess по постоянному началу абсолютной маски: сам checkout, если начало внутри него
 * (/tmp/TutorLess-x/scripts/*\/gate), иначе checkout на два уровня ниже (/tmp/TutorLess-*\/scripts/hooks/gate) —
 * соседнее дерево, не известное по папкам команды и сессии (обзор 14.12.2026). Обход ограничен dirsBelow.
 * @param {string} pattern @param {Required<Deps>} deps
 * @returns {string[]}
 */
function prefixRoots(pattern, deps) {
  const parts = pattern.split('/');
  const first = parts.findIndex((part) => /[*?[]/.test(part));
  const prefix = parts.slice(0, first < 0 ? parts.length : first).join('/') || '/';
  try {
    const where = deps.locate(prefix);
    if (where) return [where.root];
  } catch {
    return [];
  }
  return isDirectory(prefix) ? dirsBelow(prefix, 2, isCheckout).found : [];
}

/** Код без строковых литералов и комментариев (# и //): чтобы искать в нём вызовы, а не слова текста. */
function withoutLiterals(text) {
  return text
    .replace(/("""|''')[^]*?\1/g, '""')
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""')
    .replace(/(^|\s)(?:#|\/\/)[^\n]*/g, '$1');
}

/**
 * Код второго уровня. Два уровня для кода (решение Даши 11.12.2026, подтверждено 13.12.2026): код, который зовёт
 * оболочку, удаляет, переносит или обходит папки, меняет папку, — как оболочка: маски и все папки над гейтом. Простая
 * запись файла — узко: только пути гейта и папки с точкой, чтобы ночные правки скриптом не попадали в журнал зря.
 * @param {string} text — код с именем интерпретатора в первой строке
 */
function broadCode(text) {
  const interpreter = path.basename(text.slice(0, text.indexOf('\n') >>> 0));
  // Слова в строках и комментариях — не вызовы: «glob patterns» в тексте замены не делает код вторым уровнем.
  const bare = withoutLiterals(text);
  // Path('scripts').replace('old') переносит папку, как os.replace (обзор 14.12.2026). От str.replace(old, new) он
  // отличается одним аргументом без имени: код с pathlib и .replace(цель) — второй уровень, а read_text().replace(a, b)
  // в обычной правке скриптом — нет.
  const pathReplace = /\bpathlib\b|\bPath\b/.test(bare) && /\.replace\s*\(\s*[^,()=\s][^,()=]*\)/.test(bare);
  return BROAD_CODE.test(bare) || BROAD_MODULES.test(text) || pathReplace || (/^(?:perl|ruby)/.test(interpreter) && (BROAD_SCRIPT.test(bare) || SCRIPT_SUBST.test(text)));
}

/** Слово кода похоже на маску пути: есть косая черта и хотя бы одна часть без * ? [ (scripts/*\/gate, а не * или *\/). */
const codeGlob = (/** @type {string} */ token) => token.includes('/') && token.split('/').some((part) => part && !/[*?[]/.test(part));

/** Папка — checkout TutorLess: хук охраны и AGENTS.md на месте. */
const isCheckout = (/** @type {string} */ dir) => fs.existsSync(path.join(dir, '.claude/hooks/protect-gates.mjs')) && fs.existsSync(path.join(dir, 'AGENTS.md'));

/**
 * Что под папкой find (или шаблона xargs -I). Папка над деревьями (~/work/tutorless) — охраняемое каждого checkout ниже;
 * обход упёрся в предел — не знаем (null).
 * @param {string} start @param {Required<Deps>} deps
 * @returns {string[] | null}
 */
function underFind(start, deps) {
  const where = deps.locate(start);
  if (where) return protectedUnder(start, lower(where.rel));
  const below = dirsBelow(start, 2, isCheckout);
  if (below.truncated) return null;
  // Известные checkout глубже двух уровней (find ~ -name gate -delete из сессии в ~/work/tutorless) — тоже под ней.
  const real = realDir(start);
  const deeper = knownRoots(deps).filter((root) => root.startsWith(`${real}/`) && !below.found.includes(root));
  return [...below.found, ...deeper].flatMap((root) => protectedUnder(root, ''));
}

function decideBash(command, deps) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const ask = (/** @type {string} */ op, /** @type {string} */ shown, /** @type {string} */ why) => `Команда пишет в ${shown} (${op}) — ${why}`;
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
      if (!why) continue;
      const shown = `${where.rel || '.'}${treeNote(where.root, deps.projectDir)}`;
      deps.found = where;
      return link ? `Команда ставит ссылку на ${shown} (${op}) — ${why} Через ссылку его можно править мимо охраны.` : ask(op, shown, why);
    }
    return null;
  };
  const byText = (/** @type {string} */ text, /** @type {string} */ op, markers = MARKERS, shown = text) => {
    const value = text.toLowerCase();
    const found = markers.find((m) => value.includes(m));
    return found ? ask(op, shown, `путь не известен заранее, а в нём ${found}.`) : null;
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
        // Неизвестная переменная несёт текст своего присваивания: d=$(git -C x rev-parse --git-common-dir)/hooks — путь не
        // известен, но в нём папка git. Только пути гейта и папки git: package.json или vitest.config в тексте подстановки
        // ($(node -p "require('./package.json').version")) — не путь записи (обзор 13.12.2026).
        const hinted = target.hint ? byText(target.hint, target.op, HINT_MARKERS, target.raw ?? target.value) : null;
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
        const found = underFind(start, deps);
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
    const broad = code && broadCode(text);
    if (code) {
      const lowered = text.toLowerCase();
      const found = CODE_MARKERS.find((m) => lowered.includes(m));
      if (found) return `Код интерпретатора упоминает ${found}: он сам узнаёт папку git, и куда он запишет, заранее не видно.`;
      // Путь гейта, названный в коде, — запись при любой папке команды: tree + '/scripts/hooks/gate' из папки над
      // деревьями, top + '/scripts/hooks/gate' из подпапки, '%s/…' % root, os.path.join('scripts', 'hooks', 'gate')
      // (обзоры 13.12.2026).
      for (const piece of [...pathTokens(text), ...joinedLiterals(text)]) {
        const named = byText(piece, 'код интерпретатора', CODE_PATH_MARKERS);
        if (!named) continue;
        // Явный путь — журналу дерево этого пути, а не папки сессии (обзор 13.12.2026).
        const value = expandTilde(piece);
        const candidates = /[$`]/.test(value) ? [] : [...(path.isAbsolute(value) ? [value] : []), ...(dir === null ? [] : [path.resolve(dir, value)])];
        // Маска (/…/TutorLess-fix-?/scripts/hooks/gate) — её совпадения в известных и соседних checkout (обзор 14.12.2026).
        search: for (const candidate of candidates.flatMap((c) => (/[*?[]/.test(c) ? globAgainstKnown(c, deps) : [c]))) {
          try {
            const where = deps.locate(candidate);
            if (where?.rel) {
              deps.found = where;
              break search;
            }
          } catch {
            // путь не разобрать — дерево возьмёт main() по папке команды
          }
        }
        return named;
      }
    }
    const op = code ? 'код интерпретатора' : 'запись неизвестно куда: xargs, конвейер в оболочку';
    const ancestors = code && !broad ? CODE_ANCESTORS : ANCESTORS;
    for (const token of [...pathTokens(text), ...(code ? joinedLiterals(text) : [])]) {
      if (/[$`\u0000]/.test(token) || dir === null) {
        const plain = !/[$`\u0000]/.test(token);
        // Слово кода с подстановкой: известен только хвост после неё ("$PWD/vitest.config.ts" → vitest.config.ts).
        const tail = token.replace(/^.*(?:\$\{?\w+\}?|`[^`]*`)\/?/, '');
        const reason = code
          ? (byName(plain ? token : tail, op, !broad) ?? null)
          : (byText(token, op) ?? (dir === null && plain ? byName(token, op) : null));
        if (reason) return reason;
        continue;
      }
      const abs = path.resolve(dir, expandTilde(token));
      // Простой код — не оболочка: {a,b} и * там не раскрываются (/** … *\/ в комментарии — не маска). Код с обходом
      // папок (glob, os.walk) и оболочкой — раскрываются.
      // Абсолютные маски вне известных checkout не раскрываем: /*/*/*/* из комментария обходил диск по 10 с, и хук не
      // успевал (обзор 13.12.2026). Под ними гейта нет — его ищет check() по самим путям checkout.
      // Абсолютные маски вне известных checkout по диску не раскрываем: /*/*/*/* из комментария обходил диск по 10 с
      // (обзор 13.12.2026). Их сверяем с путями гейта известных checkout: /Users/*/work/tutorless/TutorLess*/scripts/*/gate
      // — это гейт (обзор 13.12.2026, третий круг).
      const outside = /[*?[]/.test(token) && (path.isAbsolute(expandTilde(token)) || token.startsWith('~')) && !knownRoots(deps).some((root) => abs.startsWith(`${root}/`));
      const paths = outside ? globAgainstKnown(abs, deps) : code && !broad ? (codeGlob(token) ? expandGlob(abs) : [abs]) : expandBraces(abs).flatMap(expandGlob);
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
  return decideEntry(input, options).reason;
}

/**
 * Все явные пути гейта, в которые пишет команда Bash (cp a TutorLess-x/…; cp b TutorLess-y/…; python3 -c с двумя путями;
 * git config после cp): decideBash останавливается на первом, а журналу нужны все — строка каждому дереву и признак
 * общей папки git у любой цели (обзоры 13.12.2026 и 14.12.2026). Только явные пути: маски, подстановки и пути по частям
 * уже в первой строке.
 * @param {{ tool_name?: unknown, tool_input?: { command?: unknown } }} input
 * @param {{ cwd: string | null, projectDir: string | null }} options
 * @returns {Location[]}
 */
export function gateWrites(input, options) {
  if (input?.tool_name !== 'Bash' || typeof input.tool_input?.command !== 'string') return [];
  /** @type {Location[]} */
  const found = [];
  const deps = { locate, readFile: readFileOrEmpty, cwd: options.cwd, projectDir: options.projectDir, found: null };
  // Как в check(): запись через ссылку (символическую или жёсткую) правит файл за ней — echo x > /tmp/gate-B, где
  // /tmp/gate-B → гейт дерева B (обзор 14.12.2026); rm, mv и ln меняют саму ссылку, ln и cp -s — ещё и то, на что она.
  const add = (/** @type {string} */ abs, /** @type {Set<string>} */ ancestors, /** @type {boolean} */ follow) => {
    for (const target of follow ? [abs, ...aliases(abs, deps)] : [abs]) {
      let where;
      try {
        where = locate(target);
      } catch {
        continue;
      }
      if (where && bashReason(where.rel, ancestors)) found.push(where);
    }
  };
  const scan = shellWrites(input.tool_input.command, options.cwd);
  for (const target of scan.targets) {
    if (target.role === 'read') continue;
    const follow = target.role === 'link' || !NO_FOLLOW.test(target.op);
    // find .. -path '*/scripts/hooks/gate' -exec sed -i … {} +: правит гейт каждого дерева под папкой (обзор
    // 14.12.2026) — строка каждому, как в decideBash.
    const paths = expandTarget(target) ?? [];
    for (const abs of target.under ? paths.flatMap((start) => underFind(start, deps) ?? []) : paths) add(abs, ANCESTORS, follow);
  }
  // Код интерпретатора и конвейер в оболочку — с теми же папками над гейтом, что у его уровня кода.
  for (const { text, dir, code } of scan.opaque) {
    const ancestors = code && !broadCode(text) ? CODE_ANCESTORS : ANCESTORS;
    for (const token of [...pathTokens(text), ...(code ? joinedLiterals(text) : [])]) {
      if (/[$`\u0000{]/.test(token)) continue;
      const value = expandTilde(token);
      const abs = path.isAbsolute(value) ? value : dir === null ? null : path.resolve(dir, value);
      if (abs === null) continue;
      // Маска — её совпадения с гейтом известных и соседних checkout, без обхода диска (обзор 14.12.2026).
      for (const p of /[*?[]/.test(abs) ? globAgainstKnown(abs, deps) : [abs]) add(p, ancestors, true);
    }
  }
  return found;
}

/**
 * Решение и место правки гейта: корень checkout изменённого файла (для журнала: строка должна быть у дерева изменённого
 * файла, а не у дерева сессии — обзор 13.12.2026) и путь от корня; root null — правка найдена по тексту, без пути.
 * @param {unknown} input @param {Deps} [options]
 * @returns {{ reason: string | null, root: string | null, rel: string | null }}
 */
export function decideEntry(input, options = {}) {
  if (!input || typeof input !== 'object') return { reason: null, root: null, rel: null };
  const data = /** @type {{ cwd?: unknown, tool_name?: unknown, tool_input?: { command?: unknown, file_path?: unknown } }} */ (input);
  const deps = {
    locate: options.locate ?? locate,
    readFile: options.readFile ?? readFileOrEmpty,
    cwd: options.cwd ?? (typeof data.cwd === 'string' ? data.cwd : null),
    projectDir: options.projectDir ?? null,
    /** @type {Location | null} */
    found: null,
  };
  const reason = data.tool_name === 'Bash' ? decideBash(data.tool_input?.command, deps) : decideEdit(data, deps);
  const found = reason ? deps.found : null;
  return { reason, root: found?.root ?? null, rel: found?.rel ?? null };
}

/**
 * Правка в общей папке git (конфиг, хуки, refs основного .git, сама .git), а не в служебной папке одного дерева: она
 * действует на все деревья репозитория.
 * @param {string | null} rel
 */
export const sharedGitPath = (rel) => rel !== null && /^\.git(?:\/|$)/.test(rel) && !/^\.git\/worktrees\//.test(rel);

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
    const cwd = typeof input?.cwd === 'string' ? input.cwd : projectDir;
    let reason = null;
    /** @type {string | null} */
    let found = null;
    /** @type {string | null} */
    let rel = null;
    try {
      ({ reason, root: found, rel } = decideEntry(input, { cwd, projectDir }));
    } catch (error) {
      const found = marker(JSON.stringify(input?.tool_input ?? ''));
      if (found) reason = `Хук protect-gates упал (${error instanceof Error ? error.message : String(error)}), а правка задевает ${found}.`;
    }
    // Не спрашиваем (решение Даши 13.12.2026), а пишем в журнал. Корень для журнала — checkout папки сессии, папки
    // команды, файла правки, а если ни один не TutorLess — тот, из которого запущен сам хук (<корень>/.claude/hooks).
    if (reason) {
      try {
        const file = typeof input?.tool_input?.file_path === 'string' ? input.tool_input.file_path : null;
        const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
        // Дерево изменённого файла; правка найдена по тексту — файл правки, папка команды, папка сессии, сам хук.
        const where = found ? { root: found } : [file, typeof input?.cwd === 'string' ? input.cwd : null, projectDir, own].map((dir) => (dir ? locate(path.resolve(dir)) : null)).find(Boolean);
        if (where) {
          writeJournal(where.root, input, reason, 'protect-gates');
          const written = new Set([where.root]);
          const writes = gateWrites(input, { cwd, projectDir });
          // Одна команда правит гейт нескольких деревьев — строка каждому, чтобы обзор любого из них её увидел.
          for (const { root: other } of writes) {
            if (written.has(other)) continue;
            written.add(other);
            writeJournal(other, input, `${reason} Та же команда пишет и в гейт ${path.basename(other)}.`, 'protect-gates');
          }
          // Общая папка git лежит в основном checkout, но действует на все деревья: строка и дереву, откуда пришла
          // правка (папка команды, папка сессии), — его обзор фильтрует журнал по своему имени (обзор 14.12.2026). У
          // любой цели команды, а не только у первой: cp … ../TutorLess/scripts/hooks/gate; git config alias.st status.
          if (sharedGitPath(rel) || writes.some((w) => sharedGitPath(w.rel))) {
            for (const dir of [cwd, projectDir]) {
              const from = dir ? locate(path.resolve(dir)) : null;
              if (!from || written.has(from.root)) continue;
              written.add(from.root);
              writeJournal(from.root, input, `${reason} Общая папка git — правка действует и на дерево ${path.basename(from.root)}.`, 'protect-gates');
            }
          }
        }
        else process.stderr.write('protect-gates: checkout не найден — правка гейта не записана в журнал\n');
      } catch (error) {
        process.stderr.write(`protect-gates: журнал правок гейта не записан (${error instanceof Error ? error.message : String(error)})\n`);
      }
    }
    process.exit(0);
  });
}
