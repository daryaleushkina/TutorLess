// Проверка миграций (scripts/hooks/migrations-check.ts): правила — функциями, вход целиком — во временном репозитории с
// подменённым squawk; настоящий squawk из tools/lint — на настоящей миграции, когда он поставлен (gate-infra ставит).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkMigrations, DIR, main, upSection, withoutTransaction, type Squawk, type Tree } from './migrations-check.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const temporaryDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const tree = (entries: Record<string, string>): Tree => new Map(Object.entries(entries));

describe('migrations-check — правила', () => {
  it('новая миграция со следующим номером, прежние нетронуты — зелёный, squawk смотрит только новую', () => {
    const v = checkMigrations(tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2' }), tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2', '00003_c.sql': 'x3' }));
    expect(v).toEqual({ problems: [], added: ['00003_c.sql'] });
  });

  it('две ветки с одним номером: номер новой не больше последнего в main — красный с подсказкой', () => {
    const v = checkMigrations(tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2' }), tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2', '00002_mine.sql': 'm' }));
    expect(v.problems).toEqual([
      '00002_mine.sql: номер уже занят 00002_b.sql',
      '00002_mine.sql: номер не больше последнего в main (00002) — переименовать в следующий свободный',
    ]);
  });

  it('новая миграция с номером старее последнего в main (ветка отстала) — красный', () => {
    const v = checkMigrations(tree({ '00001_a.sql': 'x1', '00003_c.sql': 'x3' }), tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2', '00003_c.sql': 'x3' }));
    expect(v.problems).toEqual(['00002_b.sql: номер не больше последнего в main (00003) — переименовать в следующий свободный']);
  });

  it('применённая миграция изменена или удалена — красный', () => {
    const v = checkMigrations(tree({ '00001_a.sql': 'x1', '00002_b.sql': 'x2' }), tree({ '00001_a.sql': 'changed' }));
    expect(v.problems).toEqual([
      '00001_a.sql: применённая миграция изменена — правку внести новой миграцией',
      '00002_b.sql: применённая миграция удалена — схему меняет новая миграция',
    ]);
  });

  it('имя не по образцу — красный; без базы проверяются только имена и номера', () => {
    const v = checkMigrations(new Map(), tree({ '1_a.sql': 'x', '00001_Big.sql': 'y', '00002_ok.sql': 'z' }));
    expect(v.problems).toEqual(['00001_Big.sql: имя не по образцу 00001_snake_case.sql', '1_a.sql: имя не по образцу 00001_snake_case.sql']);
    expect(v.added).toEqual(['00001_Big.sql', '00002_ok.sql', '1_a.sql']);
  });

  it('раздел Up — без Down и без строк до Up, номера строк те же', () => {
    const sql = '-- шапка\n-- +goose Up\nALTER TABLE t ADD c int;\n\n-- +goose Down\nALTER TABLE t DROP c;\n';
    expect(upSection(sql)).toBe('\n\nALTER TABLE t ADD c int;\n\n\n\n');
    expect(upSection(sql).split('\n')).toHaveLength(sql.split('\n').length);
  });

  it('пометки goose без учёта регистра, как у самого goose', () => {
    expect(upSection('-- +goose up\nCREATE INDEX i ON t (c);\n-- +goose down\nDROP INDEX i;')).toBe('\nCREATE INDEX i ON t (c);\n\n');
    expect(withoutTransaction('-- +goose no transaction\n-- +goose up\nSELECT 1;')).toBe(true);
    expect(upSection('-- +gooseUp\nDROP TABLE t;\n-- +gooseDown\nCREATE TABLE t ();')).toBe('\nDROP TABLE t;\n\n');
  });

  it('«-- +goose NO TRANSACTION» — без допущения о транзакции', () => {
    expect(withoutTransaction('-- +goose NO TRANSACTION\n-- +goose Up\nCREATE INDEX CONCURRENTLY i ON t (c);')).toBe(true);
    expect(withoutTransaction('-- +goose Up\nSELECT 1;')).toBe(false);
  });
});

function sh(dir: string, ...args: string[]) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Репозиторий с двумя миграциями в «main» и рабочей веткой поверх; возвращает папку и коммит базы. */
function repo(): { dir: string; base: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-migrations-check-')));
  temporaryDirs.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  fs.mkdirSync(path.join(dir, DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, DIR, '00001_a.sql'), '-- +goose Up\nCREATE TABLE a (id int);\n-- +goose Down\nDROP TABLE a;\n');
  fs.writeFileSync(path.join(dir, DIR, '00002_b.sql'), '-- +goose Up\nCREATE TABLE b (id int);\n-- +goose Down\nDROP TABLE b;\n');
  fs.writeFileSync(path.join(dir, DIR, 'migrations.go'), 'package migrations\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'base');
  return { dir, base: sh(dir, 'rev-parse', 'HEAD') };
}

function commit(dir: string, file: string, text: string) {
  fs.writeFileSync(path.join(dir, DIR, file), text);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', file);
}

function runIn(dir: string, args: string[], lint: Squawk, env: NodeJS.ProcessEnv = {}) {
  const stderr: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  const code = main(args, env, lint);
  vi.restoreAllMocks();
  return { code, stderr: stderr.join('') };
}

describe('migrations-check — вход целиком', () => {
  it('squawk получает только раздел Up новой миграции и признак транзакции; его отказ — красный с отчётом', () => {
    const { dir, base } = repo();
    commit(dir, '00003_c.sql', '-- +goose NO TRANSACTION\n-- +goose Up\nCREATE INDEX CONCURRENTLY c ON a (id);\n-- +goose Down\nDROP INDEX c;\n');
    const calls: [string, string, boolean][] = [];
    const lint: Squawk = (file, up, tx) => (calls.push([file, up, tx]), { status: 1, output: 'x.sql:3:1: warning: something' });
    const r = runIn(dir, [base], lint);
    expect(calls).toEqual([[`${DIR}/00003_c.sql`, '\n\nCREATE INDEX CONCURRENTLY c ON a (id);\n\n\n', false]]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('gate: миграции — 00003_c.sql: squawk нашёл опасное');
    expect(r.stderr).toContain('x.sql:3:1: warning: something');
  });

  it('правка применённой миграции — красный до squawk', () => {
    const { dir, base } = repo();
    commit(dir, '00001_a.sql', '-- +goose Up\nCREATE TABLE a (id bigint);\n');
    const lint = vi.fn<Squawk>();
    const r = runIn(dir, [base], lint);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('gate: миграции — 00001_a.sql: применённая миграция изменена');
    expect(lint).not.toHaveBeenCalled();
  });

  it('миграция без раздела Up — красный, а не пустой ввод squawk', () => {
    const { dir, base } = repo();
    commit(dir, '00003_c.sql', 'DROP TABLE a;\n');
    const lint = vi.fn<Squawk>();
    const r = runIn(dir, [base], lint);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('00003_c.sql: нет раздела «-- +goose Up» с SQL');
    expect(lint).not.toHaveBeenCalled();
  });

  it('имя с кириллицей не выпадает из проверки (git ls-tree без кавычек)', () => {
    const { dir, base } = repo();
    commit(dir, '00003_индекс.sql', '-- +goose Up\nSELECT 1;\n');
    const r = runIn(dir, [base], vi.fn<Squawk>());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('00003_индекс.sql: имя не по образцу 00001_snake_case.sql');
  });

  it('без новых миграций — зелёный; базы нет в клоне — красный с просьбой git fetch', () => {
    const { dir, base } = repo();
    expect(runIn(dir, [base], vi.fn<Squawk>()).code).toBe(0);
    const r = runIn(dir, ['0123456789abcdef0123456789abcdef01234567'], vi.fn<Squawk>());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('git fetch origin и повторить');
  });

  it('база по правилам мутаций: pre-push даёт GATE_BASE; без базы — только имена', () => {
    const { dir, base } = repo();
    commit(dir, '00002_mine.sql', '-- +goose Up\nSELECT 1;\n');
    expect(runIn(dir, [], vi.fn<Squawk>(), { GATE_BASE: base }).code).toBe(1);
    const r = runIn(dir, [], vi.fn<Squawk>(), {});
    expect(r.stderr).toContain('проверены только имена и номера');
    // Повтор номера виден и без базы.
    expect(r.code).toBe(1);
  });
});

const squawkBin = path.join(ROOT, 'tools/lint/.venv/bin/squawk');
describe.runIf(fs.existsSync(squawkBin))('migrations-check — настоящий squawk с .squawk.toml', () => {
  it('индекс на живой таблице без CONCURRENTLY — красный; индекс на таблице из той же миграции и lock_timeout — нет', () => {
    const { dir, base } = repo();
    fs.copyFileSync(path.join(ROOT, '.squawk.toml'), path.join(dir, '.squawk.toml'));
    commit(dir, '00003_c.sql', '-- +goose Up\nCREATE TABLE c (id int);\nCREATE INDEX c_id ON c (id);\nCREATE INDEX a_id ON a (id);\n-- +goose Down\nDROP TABLE c;\n');
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    const code = main([base], { GATE_SQUAWK: squawkBin });
    vi.restoreAllMocks();
    const out = stderr.join('');
    expect(code).toBe(1);
    expect(out).toContain('require-concurrent-index-creation');
    expect(out).toContain('00003_c.sql:4:1');
    expect(out).not.toContain('00003_c.sql:3:');
    expect(out).not.toMatch(/\x1b\[/);
    expect(out).not.toMatch(/lock-timeout|statement-timeout|DROP TABLE/);
  });
});
