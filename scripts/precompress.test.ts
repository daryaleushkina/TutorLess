import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { precompress } from './precompress.ts';

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-precompress-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function put(name: string, data: string | Buffer): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

const text = (size: number) => 'const value = "Tutorless";\n'.repeat(Math.ceil(size / 27)).slice(0, size);

describe('precompress', () => {
  it('кладёт рядом с текстовыми файлами .br и .zst, которые распаковываются в исходный', async () => {
    const files = [put('index.html', text(4000)), put('assets/app-AbCd1234.js', text(9000)), put('assets/app-AbCd1234.css', text(2000))];
    const written = await precompress(dir);
    expect(written).toEqual(files.flatMap((file) => [`${file}.br`, `${file}.zst`]).sort());
    for (const file of files) {
      const original = fs.readFileSync(file);
      expect(zlib.brotliDecompressSync(fs.readFileSync(`${file}.br`))).toEqual(original);
      expect(zlib.zstdDecompressSync(fs.readFileSync(`${file}.zst`))).toEqual(original);
    }
  });

  it.each([
    ['мелкий файл', 'small.js', text(1023)],
    ['картинка', 'assets/logo-AbCd1234.png', text(4000)],
    ['шрифт', 'assets/onest-AbCd1234.woff2', text(4000)],
    ['карта кода', 'assets/app-AbCd1234.js.map', text(4000)],
    ['несжимаемое', 'assets/random-AbCd1234.js', crypto.randomBytes(4000)],
  ])('не сжимает: %s', async (_name, file, data) => {
    put(file, data);
    expect(await precompress(dir)).toEqual([]);
    expect(fs.readdirSync(path.dirname(path.join(dir, file)))).toEqual([path.basename(file)]);
  });

  it('убирает сжатые файлы прошлого прогона: иначе Caddy отдал бы старое содержимое', async () => {
    const file = put('index.html', text(4000));
    await precompress(dir);
    fs.writeFileSync(file, text(100));
    expect(await precompress(dir)).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(['index.html']);
  });
});
