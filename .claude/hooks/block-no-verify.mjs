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
import { expandTarget, findMatches, joinText, listDir, shellWrites } from './lib/shell-writes.mjs';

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

/** Что может найти find под начальной папкой: сама папка, папки хуков под ней и их содержимое. */
function hookCandidates(start) {
  const dirs = [path.join(start, 'scripts/hooks'), path.join(start, '.git/hooks')];
  const base = path.basename(start).toLowerCase();
  if (base === 'scripts' || base === '.git') dirs.push(path.join(start, 'hooks'));
  if (HOOK_PATH.test(start.toLowerCase())) dirs.push(start);
  const found = [start];
  for (const dir of dirs) {
    if (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) found.push(dir, ...listDir(dir));
  }
  return found;
}

const shown = (/** @type {string} */ lower, /** @type {RegExpExecArray} */ hit) => lower.slice(hit.index + (hit[0].startsWith('/') ? 1 : 0));

/** chmod, rm, unlink, mv у git-хуков: хук без права на запуск или без файла git просто пропускает. */
export function hookTamper(command, cwd) {
  for (const target of shellWrites(command, cwd).targets) {
    const op = target.op;
    const removes = ['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'git rm', 'find -delete'].includes(op) || ((op === 'mv' || op === 'gmv' || op === 'git mv') && target.role === 'source');
    if (!removes && !(op === 'chmod' && !onlyAdds(target.mode))) continue;
    const verb = VERBS[op] ?? `удаление (${op})`;
    const starts = expandTarget(target) ?? [joinText(target.dirText, target.value)];
    // find: не вся папка, а найденное в ней по -name/-path/-regex.
    if (target.filter) {
      for (const start of starts) {
        for (const candidate of hookCandidates(start)) {
          if (!findMatches(target.filter, starts.length === 1 ? target.value : start, start, candidate)) continue;
          const lower = candidate.toLowerCase();
          const hit = HOOK_PATH.exec(lower);
          if (hit) return `${verb} ${shown(lower, hit)} через find отключает хуки проекта`;
        }
      }
      continue;
    }
    for (const p of starts) {
      const lower = p.toLowerCase().replace(/\/+$/, '');
      const hit = HOOK_PATH.exec(lower);
      if (hit) return `${verb} ${shown(lower, hit)} отключает хуки проекта`;
      if (!target.recursive) continue;
      // rm -rf scripts — хуки пропали; rm -rf всего дерева задач — нет: удалить checkout целиком не значит обойти гейт.
      // chmod -R по корню снимает запуск и с хуков — его ловим и по содержимому папки.
      const folder = /(?:^|\/)(scripts|\.git)$/.exec(lower)?.[1];
      const inside = folder ? `${folder}/hooks` : op === 'chmod' ? ['scripts/hooks', '.git/hooks'].find((hooks) => fs.existsSync(path.join(p, hooks))) : undefined;
      if (inside) return `рекурсивное ${verb} папки ${p} задевает ${inside} и отключает хуки проекта`;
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
 * @param {{ cwd?: string | null }} [options] — папка команды; по умолчанию cwd из входа
 * @returns {string | null}
 */
export function decide(raw, options = {}) {
  const command = extractCommand(raw);
  const { blocked, reason } = checkCommand(command);
  const why = blocked ? reason : hookTamper(command, options.cwd ?? inputCwd(raw));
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
    const message = decide(raw);
    if (message) {
      process.stderr.write(`${message}\n`);
      process.exit(2);
    }
    process.exit(0);
  });
}
