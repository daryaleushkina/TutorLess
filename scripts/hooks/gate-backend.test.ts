// Бэкенд-часть настоящего scripts/hooks/gate во временном репозитории: что deadcode считает мёртвым кодом. go и
// golangci-lint — заглушки; шаг после deadcode (govulncheck) заглушка роняет кодом 7 — до него доходит только зелёный
// deadcode, дальше тест не идёт.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const PROCESS_TIMEOUT_MS = 30000;
const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Заглушки — одни на файл: macOS проверяет каждый новый исполняемый файл при первом запуске (≈ 0,4 с).
let stubs: string | undefined;

afterAll(() => {
  if (stubs) fs.rmSync(path.dirname(stubs), { recursive: true, force: true });
});

function bin() {
  if (stubs) return stubs;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-backend-stubs-')));
  stubs = path.join(dir, 'bin');
  fs.mkdirSync(stubs);
  const executable = (name: string, body: string) => fs.writeFileSync(path.join(stubs!, name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  executable('go', `
case "$*" in
  'generate ./...'|'vet ./...') ;;
  'tool -modfile=tools/go.mod deadcode ./...') cat "$GP_TEST_DEADCODE" ;;
  'run golang.org/x/vuln/cmd/govulncheck@v1.10.0 ./... tool') echo "заглушка: deadcode пройден" >&2; exit 7 ;;
  *) echo "Неожиданный go: $*" >&2; exit 2 ;;
esac`);
  executable('golangci-lint', ':');
  return stubs;
}

function gateWithDeadcode(lines: string[]) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-backend-')));
  temporaryDirs.push(dir);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'server'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'hooks'));
  fs.copyFileSync(path.join(HOOKS, 'gate'), path.join(repo, 'hooks/gate'));
  // Скрипты, workflows и миграции — своя часть со своими тестами (gate-infra.test.ts).
  fs.writeFileSync(path.join(repo, 'hooks/gate-infra'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(repo, 'server/go.mod'), 'module example.com/server\n');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'server');
  const deadcode = path.join(dir, 'deadcode.txt');
  fs.writeFileSync(deadcode, lines.map((line) => `${line}\n`).join(''));
  // Гейт, внутри которого идут эти тесты, сам задаёт свои переменные: здесь они ни на что не влияют.
  const { GATE_BASE: _base, GATE_REPORTS: _reports, GITHUB_ACTIONS: _actions, ...outer } = process.env;
  return spawnSync('/bin/sh', [path.join(repo, 'hooks/gate')], {
    cwd: repo,
    encoding: 'utf8',
    timeout: PROCESS_TIMEOUT_MS,
    env: { ...outer, PATH: `${bin()}:${process.env.PATH ?? ''}`, TMPDIR: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GP_TEST_DEADCODE: deadcode },
  });
}

describe('gate: бэкенд — deadcode', { timeout: PROCESS_TIMEOUT_MS + 5000 }, () => {
  it('сгенерированный код (sqlc, ogen), помощники тестов и migrations.FS — не мёртвый код', () => {
    const r = gateWithDeadcode([
      'internal/db/questions.sql.go:120:6: unreachable func: Queries.NewQueryNotUsedYet',
      'internal/api/oas_client_gen.go:44:6: unreachable func: NewClient',
      'internal/testdb/testdb.go:81:6: unreachable func: New',
      'internal/oidctest/oidctest.go:49:6: unreachable func: New',
      'internal/migrations/migrations.go:20:6: unreachable func: FS',
    ]);
    expect(r.stderr).toContain('gate: бэкенд — govulncheck');
    expect(r.stderr).not.toContain('недостижимые функции');
    expect(r.status, r.stderr).toBe(7);
  });

  it('недостижимая функция своего кода — красный с её местом; из migrations исключена только FS', () => {
    const r = gateWithDeadcode([
      'internal/db/questions.sql.go:120:6: unreachable func: Queries.NewQueryNotUsedYet',
      'internal/service/words.go:10:6: unreachable func: Dead',
      'internal/migrations/migrations.go:30:6: unreachable func: Other',
    ]);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain('internal/service/words.go:10:6: unreachable func: Dead');
    expect(r.stderr).toContain('internal/migrations/migrations.go:30:6: unreachable func: Other');
    expect(r.stderr).not.toContain('NewQueryNotUsedYet');
    expect(r.stderr).toContain('gate: бэкенд — недостижимые функции');
  });
});
