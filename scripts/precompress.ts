// Сжатие файлов веба заранее, при сборке (deploy/build.sh): рядом с файлом — .br и .zst на наибольшем уровне, Caddy
// отдаёт их без сжатия на лету (file_server precompressed, deploy/server/Caddyfile). На лету encode жмёт быстро и
// слабее; заранее — один раз и плотнее, а процессор сервера на это не тратится.
//   node scripts/precompress.ts <папка сборки веба>

import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

/** Текстовые файлы, которые сжимаются; картинки и шрифты (woff2) уже сжаты. Карты кода (.map) нужны только devtools. */
const COMPRESSIBLE = /\.(?:html|js|mjs|css|svg|json|webmanifest|txt|xml|wasm|ico)$/u;
/** Меньше — выигрыш съедают заголовки; Caddy encode тоже не жмёт мелкое (minimum_length 512). */
const MIN_SIZE = 1024;
/** Сжатый файл, который почти не меньше исходного, не нужен: Caddy отдаст исходный. */
const MAX_RATIO = 0.95;

const brotli = promisify(zlib.brotliCompress);
const zstd = promisify(zlib.zstdCompress);

const encoders: Record<'br' | 'zst', (data: Buffer) => Promise<Buffer>> = {
  br: (data) => brotli(data, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    },
  }),
  // 19 — наибольший уровень без «ultra»: тем распаковка браузером нужна больше памяти, а выигрыш — доли процента.
  zst: (data) => zstd(data, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } }),
};

async function filesIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * Сжимает текстовые файлы папки и кладёт рядом <файл>.br и <файл>.zst. Возвращает пути созданных файлов. Прежние
 * .br и .zst удаляются: сжатый файл от прошлой сборки с новым исходным Caddy отдал бы вместо него.
 */
export async function precompress(dir: string): Promise<string[]> {
  const all = await filesIn(dir);
  await Promise.all(all.filter((file) => /\.(?:br|zst)$/u.test(file)).map((file) => fs.rm(file)));
  const sources = all.filter((file) => COMPRESSIBLE.test(file));
  const written = await Promise.all(sources.map(async (file) => {
    const data = await fs.readFile(file);
    if (data.length < MIN_SIZE) return [];
    const out: string[] = [];
    for (const [ext, encode] of Object.entries(encoders)) {
      const packed = await encode(data);
      if (packed.length > data.length * MAX_RATIO) continue;
      await fs.writeFile(`${file}.${ext}`, packed);
      out.push(`${file}.${ext}`);
    }
    return out;
  }));
  return written.flat().sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/precompress.ts <web dir>');
    process.exit(2);
  }
  const written = await precompress(dir);
  console.error(`precompress: ${dir} — сжатых файлов ${written.length}`);
}
