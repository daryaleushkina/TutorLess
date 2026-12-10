#!/usr/bin/env node
// PreToolUse (Bash): агент не обходит git-хуки проекта — ни `--no-verify` / `-n`, ни подменой core.hooksPath,
// в том числе внутри `bash -c`, `eval` и heredoc. Хук pre-push — гейт перед продом (typecheck → coverage → e2e →
// сборка → деплой), AGENTS.md: «красное — чинить, а не обходить --no-verify».
// Ревью 10.12.2026 (s6/security.md, находка 5) — ещё и обходы без --no-verify в самой команде git: алиас git
// (-c alias.*=, git config alias.*), флаг из переменной той же команды, ключ конфига в другом регистре
// (git config CORE.HOOKSPATH), --no-verify строкой в коде python/perl/node, chmod и rm у scripts/hooks/* и .git/hooks/*.
// Разбор команды — порт из ECC (lib/no-verify-check.cjs), запись в файлы — lib/shell-writes.mjs.
// Блок — код 2 и причина в stderr; иначе — молча 0. Владелица в своём терминале по-прежнему может пушить
// с --no-verify: хук действует только на Claude. Это защита от ошибки агента, а не замок: код, собранный по частям
// ('--no-' + 'verify'), и скрипты из файлов хук не видит.
// Из сессий вне проекта (~/work/tutorless) хук зовёт диспетчер tools/dev/claude-guard/tutorless-guard.mjs.
// Тест: .claude/hooks/block-no-verify.test.ts.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dirsBelow, expandTarget, joinText, listDir, shellWrites, suffixMatch } from './lib/shell-writes.mjs';

const require = createRequire(import.meta.url);
const { checkCommand, extractCommand } = require('./lib/no-verify-check.cjs');

const MAX_STDIN = 1024 * 1024;
const HOOK_PATH = /(?:^|\/)((?:scripts|\.git)\/hooks)(?:\/|$)/;
const VERBS = { chmod: 'снятие права на запуск (chmod)', mv: 'перенос (mv)', 'git mv': 'перенос (git mv)', 'git rm': 'удаление (git rm)' };

/** Режим chmod, который только добавляет права (+x, u+x,g+r, 755): запуск хука он не ломает. */
function onlyAdds(mode) {
  if (typeof mode !== 'string') return false;
  if (/^[0-7]{3,4}$/.test(mode)) return Number(mode.at(-3)) % 2 === 1;
  return /^[ugoa]*\+[rwxXst]+(?:,[ugoa]*\+[rwxXst]+)*$/.test(mode);
}

const isDir = (/** @type {string} */ p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
const isUnder = (/** @type {string} */ p, /** @type {string} */ dir) => {
  const rel = path.relative(dir.toLowerCase(), p.toLowerCase());
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Корень репозитория над путём (папка с .git) или null. */
function repoRoot(p) {
  for (let d = path.resolve(p); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** Хуки репозитория с корнем root: корень, scripts и .git, папки хуков и их содержимое. */
function hookPaths(root) {
  const found = [root];
  for (const dir of [path.join(root, 'scripts/hooks'), path.join(root, '.git/hooks')]) {
    if (isDir(dir)) found.push(path.dirname(dir), dir, ...listDir(dir));
  }
  return found;
}

/**
 * Что может найти find под начальной папкой: хуки репозитория, в котором она лежит, или репозиториев ниже (find из
 * ~/work/tutorless). null — обход упёрся в предел, проверить нельзя.
 */
function hookCandidates(start) {
  const root = repoRoot(start);
  let roots = root ? [root] : null;
  if (!roots) {
    const below = dirsBelow(start, 2, (d) => fs.existsSync(path.join(d, '.git')));
    if (below.truncated) return null;
    roots = below.found;
  }
  return [start, ...roots.flatMap(hookPaths).filter((p) => isUnder(p, start))];
}

const shown = (/** @type {string} */ lower, /** @type {RegExpExecArray} */ hit) => lower.slice(hit.index + (hit[0].startsWith('/') ? 1 : 0));

/**
 * Задевает ли действие хуки по пути p: сам хук или его папка; рекурсивно — папка scripts или .git, а для chmod -R —
 * любая папка, в которой лежат хуки (rm -rf всего дерева задачи — уборка, не обход).
 */
function tamperAt(p, target, verb) {
  const lower = p.toLowerCase().replace(/\/+$/, '');
  const hit = HOOK_PATH.exec(lower);
  if (hit) return `${verb} ${shown(lower, hit)} отключает хуки проекта`;
  if (!target.recursive) return null;
  const folder = /(?:^|\/)(scripts|\.git)$/.exec(lower)?.[1];
  const inside = folder ? `${folder}/hooks` : target.op === 'chmod' ? ['scripts/hooks', '.git/hooks'].find((hooks) => fs.existsSync(path.join(p, hooks))) : undefined;
  return inside ? `рекурсивное ${verb} папки ${p} задевает ${inside} и отключает хуки проекта` : null;
}

/**
 * chmod, rm, unlink, mv у git-хуков: хук без права на запуск или без файла git просто пропускает. Принцип: разбор не
 * доказал, что хуки не задеты, — блок. Папка не известна (cd -, popd) — сверяем путь с хуками известных репозиториев
 * по последним сегментам; find — с тем, что он может найти.
 */
export function hookTamper(command, cwd, projectDir = null) {
  /** @type {string[] | null} */
  let known = null;
  const knownHooks = () => {
    if (known) return known;
    const roots = [...new Set([cwd, projectDir].filter((d) => typeof d === 'string' && d).map((d) => repoRoot(d)).filter((r) => r !== null))];
    known = roots.flatMap((root) => hookPaths(root).map((p) => path.relative(root, p).split(path.sep).join('/')).filter(Boolean));
    return known;
  };
  for (const target of shellWrites(command, cwd).targets) {
    const op = target.op;
    const removes = ['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'git rm', 'find -delete'].includes(op) || ((op === 'mv' || op === 'gmv' || op === 'git mv') && target.role === 'source');
    if (!removes && !(op === 'chmod' && !onlyAdds(target.mode))) continue;
    const verb = VERBS[op] ?? `удаление (${op})`;
    // Принцип: разбор не доказал, что хуки не задеты, — блок.
    if (target.unknown) return `${verb} путей со входа xargs (какие файлы придут, не известно — среди них могут быть scripts/hooks) отключает хуки проекта`;
    const starts = expandTarget(target);
    const byName = (/** @type {string} */ value) => knownHooks().find((r) => suffixMatch(value, r) && (HOOK_PATH.test(r) || (target.recursive && /^(?:scripts|\.git)$/.test(r))));
    if (starts === null) {
      const textual = tamperAt(joinText(target.dirText, target.value), target, verb);
      if (textual) return textual;
      if (target.under) return `${verb} через find в папке ${target.value}, которая не известна заранее (под ней могут быть хуки), отключает хуки проекта`;
      if (target.dynamic && !target.suffix) return `${verb} ${target.value} (путь из подстановки не известен — это может быть хук) отключает хуки проекта`;
      const value = target.dynamic ? (target.suffix ?? '') : target.value;
      const rel = byName(value);
      if (rel) return `${verb} ${target.value} (папка или подстановка не известны заранее, а это может быть ${rel}) отключает хуки проекта`;
      continue;
    }
    // find и шаблон xargs -I: вся папка и всё под ней.
    if (target.under) {
      for (const start of starts) {
        const found = hookCandidates(start);
        if (found === null) return `${verb} через find по большой папке ${start} (что он найдёт, не проверить, — там могут быть scripts/hooks) отключает хуки проекта`;
        for (const candidate of found) {
          const reason = tamperAt(candidate, target, verb);
          if (reason) return reason;
        }
      }
      continue;
    }
    const list = starts;
    for (const p of list) {
      const reason = tamperAt(p, target, verb);
      if (reason) return reason;
    }
  }
  return null;
}

function inputCwd(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.cwd === 'string' ? parsed.cwd : null;
  } catch {
    return null;
  }
}

/**
 * Решение по сырому входу хука (JSON Claude Code или голая команда): null — пропустить, строка — текст отказа.
 * @param {string} raw
 * @param {{ cwd?: string | null, projectDir?: string | null }} [options] — папка команды (по умолчанию cwd из входа) и сессии
 * @returns {string | null}
 */
export function decide(raw, options = {}) {
  const command = extractCommand(raw);
  const { blocked, reason } = checkCommand(command);
  const why = blocked ? reason : hookTamper(command, options.cwd ?? inputCwd(raw), options.projectDir ?? null);
  if (!why) return null;
  return [
    `Обход git-хуков запрещён: ${why}.`,
    'Хуки проекта — гейт перед продом (pre-push: typecheck → coverage → e2e → сборка → деплой).',
    'Красное — чинить, а не обходить (AGENTS.md). Если правда нужно отдать деплой GitHub Actions — спроси Дашу.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (raw.length < MAX_STDIN) raw += chunk.slice(0, MAX_STDIN - raw.length);
  });
  process.stdin.on('end', () => {
    const message = decide(raw, { projectDir: process.env.CLAUDE_PROJECT_DIR || null });
    if (message) {
      process.stderr.write(`${message}\n`);
      process.exit(2);
    }
    process.exit(0);
  });
}
