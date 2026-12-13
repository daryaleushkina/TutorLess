// Журнал правок гейта (решение Даши 13.12.2026: охрана не спрашивает разрешения, а записывает). Каждая строка — JSON:
// когда, кто записал, сессия, дерево, инструмент, что (файл или команда) и почему это правка гейта. Обзор перед пушем
// сверяет правки гейта по этому журналу (AGENTS.md, «Границы»).
// Та же логика — в диспетчере tools/dev/claude-guard/tutorless-guard.mjs: он ставится в ~/.claude отдельной копией и
// должен работать и с деревьями, где этого файла ещё нет.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const isDir = (/** @type {string} */ p) => {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
};

/**
 * Куда писать: GATE_EDITS_LOG; иначе <папка над деревьями>/agent-tasks/gate-edits.log, если такая папка есть (как
 * ~/work/tutorless/agent-tasks), иначе <общая папка git>/gate-edits.log. Один журнал на все деревья репозитория.
 * @param {string} root — корень checkout
 */
export function journalPath(root, env = process.env) {
  if (env.GATE_EDITS_LOG) return env.GATE_EDITS_LOG;
  const clean = { ...env };
  delete clean.GIT_DIR;
  delete clean.GIT_WORK_TREE;
  delete clean.GIT_COMMON_DIR;
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', env: clean, timeout: 3000 });
  const common = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : path.join(root, '.git');
  const tasks = path.join(path.dirname(path.dirname(common)), 'agent-tasks');
  return isDir(tasks) ? path.join(tasks, 'gate-edits.log') : path.join(common, 'gate-edits.log');
}

/**
 * Дописывает строку в журнал.
 * @param {string} root @param {{ session_id?: unknown, cwd?: unknown, tool_name?: unknown, tool_input?: { file_path?: unknown, command?: unknown } }} input
 * @param {string} reason @param {string} by — кто записал: protect-gates или tutorless-guard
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
