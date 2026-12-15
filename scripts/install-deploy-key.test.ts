// Тест deploy/server/install-deploy-key лежит здесь, а не рядом со скриптом: модульный проект vitest собирает тесты
// из scripts/ и tools/dev/, а deploy/ в него не входит (vitest.config.ts).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deploy/server/install-deploy-key');

let dir = '';
/** Два настоящих ключа: скрипт проверяет ключ через ssh-keygen, выдуманная строка не пройдёт. */
let ci = { type: '', blob: '' };
let manual = '';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-deploy-key-'));
  const generate = (name: string) => {
    const result = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', path.join(dir, name)], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return fs.readFileSync(path.join(dir, `${name}.pub`), 'utf8').trim();
  };
  const [type = '', blob = ''] = generate('ci').split(' ');
  ci = { type, blob };
  manual = generate('manual');
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

let file = 0;
function install(before: string | undefined, pubkey: string, owner?: string) {
  const keys = path.join(dir, `authorized_keys-${(file += 1)}`);
  if (before !== undefined) fs.writeFileSync(keys, before);
  const result = spawnSync('sh', [SCRIPT, keys, pubkey, ...(owner === undefined ? [] : [owner])], { encoding: 'utf8' });
  const exists = fs.existsSync(keys);
  return {
    status: result.status,
    stderr: result.stderr,
    after: exists ? fs.readFileSync(keys, 'utf8') : undefined,
    mode: exists ? fs.statSync(keys).mode & 0o777 : undefined,
    leftovers: fs.readdirSync(dir).filter((name) => name.startsWith(`${path.basename(keys)}.`)),
  };
}

describe('install-deploy-key', () => {
  const restricted = () => `restrict ${ci.type} ${ci.blob}\n`;

  // Прежние строки с ключом CI — в любом виде, который принимает sshd, — заменяются одной строкой с restrict; чужие
  // строки, комментарии и пустые строки остаются как были.
  it.each([
    ['файла нет', () => undefined, () => restricted()],
    ['пустой файл', () => '', () => restricted()],
    ['ключ без restrict рядом с чужим', () => `${manual}\n${ci.type} ${ci.blob} old-ci\n`, () => `${manual}\n${restricted()}`],
    ['разделитель — табуляция', () => `${ci.type}\t${ci.blob}\told-ci\n${manual}\n`, () => `${manual}\n${restricted()}`],
    ['конец строки CRLF, без комментария', () => `${ci.type} ${ci.blob}\r\n${manual}\r\n`, () => `${manual}\r\n${restricted()}`],
    [
      'опции с пробелами в кавычках',
      () => `command="echo \\"a b\\"",no-pty ${ci.type} ${ci.blob} old\n${manual}\n`,
      () => `${manual}\n${restricted()}`,
    ],
    ['отступ в начале строки', () => `  ${ci.type} ${ci.blob}\n`, () => restricted()],
    [
      'чужой ключ, в комментарии которого текст ключа CI',
      () => `${manual} see ${ci.blob}\n`,
      () => `${manual} see ${ci.blob}\n${restricted()}`,
    ],
    ['комментарии и пустые строки', () => `# keys\n\n${manual}\n`, () => `# keys\n\n${manual}\n${restricted()}`],
    ['уже стоит — повтор ничего не меняет', () => `${manual}\n${restricted()}`, () => `${manual}\n${restricted()}`],
  ])('%s', (_name, before, expected) => {
    const result = install(before(), `${ci.type} ${ci.blob} ci@actions`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.after).toBe(expected());
    expect(result.mode).toBe(0o600);
    expect(result.leftovers).toEqual([]);
  });

  // Владелец назначается временному файлу до замены: не назначился — прежний файл цел, временного не осталось.
  it('владелец — до замены файла', () => {
    const own = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    expect(install(`${manual}\n`, `${ci.type} ${ci.blob}`, own)).toMatchObject({ status: 0, after: `${manual}\n${restricted()}` });
    const before = `${manual}\n${ci.type} ${ci.blob} old-ci\n`;
    const failed = install(before, `${ci.type} ${ci.blob}`, 'gp-no-such-user:gp-no-such-group');
    expect(failed).toMatchObject({ status: 1, after: before, leftovers: [] });
  });

  // Негодный ключ отклоняется до правки файла: обрезанный при копировании ключ с общим префиксом иначе стёр бы
  // строки с настоящими ключами и лёг бы нерабочим.
  it.each([
    ['обрезанный ключ', () => `${ci.type} ${ci.blob.slice(0, 20)}`],
    ['без ключа', () => ci.type],
    ['с опциями', () => `restrict ${ci.type} ${ci.blob}`],
    ['тип не совпадает с ключом', () => `ssh-rsa ${ci.blob}`],
  ])('отклоняет: %s', (_name, pubkey) => {
    const before = `${manual}\n${ci.type} ${ci.blob} old-ci\n`;
    const result = install(before, pubkey());
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^install-deploy-key: /);
    expect(result.after).toBe(before);
    expect(result.leftovers).toEqual([]);
  });
});
