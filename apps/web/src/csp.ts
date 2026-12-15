// Политика безопасности содержимого (CSP) веба — одна на сайт, мини-апп и лендинг (ревью s5, п. 17; сводка D3 принята
// Дашей 15.12.2026). Её собирает сборка: хэши встроенных скриптов темы берутся из готовых страниц, поэтому заголовок
// не расходится со страницей. Файл csp-policy.txt лежит рядом со страницами: Caddy читает его на каждый запрос страницы
// (deploy/server/Caddyfile — сначала только отчёты, Content-Security-Policy-Report-Only), а vite preview, на котором
// идут e2e, ставит его строгим Content-Security-Policy: нарушение роняет сквозной тест раньше, чем доходит до людей.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/** Файл политики в папке сборки (его имя знает и Caddyfile, deploy/server/Caddyfile). */
const CSP_POLICY_FILE = 'csp-policy.txt';

/**
 * Политика страниц без frame-ancestors и адреса отчётов: их ставит тот, кто отдаёт страницу (Caddy — по пути, preview —
 * свои). Всё — только со своего адреса; встроенные скрипты — по хэшу, встроенных стилей нет совсем.
 */
export function contentSecurityPolicy(scriptHashes: readonly string[]): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes.map((hash) => `'${hash}'`)].join(' '),
    "style-src 'self'",
    // Картинки data: — в CSS (текстура «шум» фона): исполнить в них ничего нельзя.
    "img-src 'self' data:",
    // Мелкие шрифты (кнопки входа) Vite встраивает в CSS как data:.
    "font-src 'self' data:",
    // Звук карточек слов — из blob:, тишина для разблокировки звука на iOS — data: (learn/audio.ts, SILENCE): занятие
    // идёт и без сети.
    "media-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

/**
 * Атрибуты тега по правилам HTML: значение — в двойных или одинарных кавычках или без них, и «>», «src=» или «style=»
 * внутри значения — его текст, а не конец тега и не другой атрибут.
 */
const ATTRIBUTES = String.raw`(?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*`;
const ATTRIBUTE = /\s+([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/gu;
/** Комментарий или скрипт — одним проходом: «<!--» внутри скрипта — его текст, а не комментарий. */
const COMMENT_OR_SCRIPT = new RegExp(String.raw`<!--[\s\S]*?-->|<script\b(${ATTRIBUTES})\s*\/?>([\s\S]*?)<\/script\s*>`, 'giu');
const START_TAG = new RegExp(String.raw`<[a-z][a-z0-9-]*(${ATTRIBUTES})\s*\/?>`, 'giu');

function attributesOf(raw: string): { name: string; value: string }[] {
  return [...raw.matchAll(ATTRIBUTE)].map(([, name = '', double, single, bare]) => ({
    name: name.toLowerCase(),
    value: double ?? single ?? bare ?? '',
  }));
}

/**
 * Хэши встроенных скриптов страницы (sha256 в base64 — как их считает браузер: по тексту между тегами, переводы строк
 * уже приведены к LF разбором HTML). Всё, что строгая политика не пропустит и хэшем не разрешить, — ошибка сборки, а не
 * молча сломанная у людей страница: атрибут style, элемент <style>, обработчик on…= (и у самого <script>) и адрес
 * javascript:.
 */
export function inlineScriptHashes(html: string, file: string): string[] {
  const hashes: string[] = [];
  // Разметка без комментариев и без текста скриптов — открывающие теги <script> остаются: их атрибуты тоже проверяются.
  const markup = html.replace(COMMENT_OR_SCRIPT, (_match, attributes: string | undefined, body: string | undefined) => {
    if (attributes === undefined) return '';
    if (!attributesOf(attributes).some((attr) => attr.name === 'src')) {
      const text = (body ?? '').replace(/\r\n?/gu, '\n');
      hashes.push(`sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`);
    }
    return `<script${attributes}></script>`;
  });
  const problems: string[] = [];
  if (/<style\b/iu.test(markup)) problems.push('элемент <style>');
  for (const [, raw = ''] of markup.matchAll(START_TAG)) {
    for (const { name, value } of attributesOf(raw)) {
      if (name === 'style') problems.push('атрибут style');
      if (/^on[a-z]+$/u.test(name)) problems.push('обработчик on…=');
      // Разбор адреса браузером отбрасывает пробелы по краям и табуляции с переводами строк внутри.
      if (value.replace(/[\u0000-\u0020]/gu, '').toLowerCase().startsWith('javascript:')) problems.push('адрес javascript:');
    }
  }
  if (problems.length > 0) {
    throw new Error(`${file}: строгая CSP (src/csp.ts) не пропустит: ${[...new Set(problems)].join(', ')}`);
  }
  return hashes;
}

/**
 * Плагин Vite: после сборки — csp-policy.txt по готовым страницам; в preview (e2e) — строгий заголовок по нему. В dev
 * политики нет: Vite там сам вставляет стили и скрипты для горячей замены.
 */
export function cspPolicy(): Plugin {
  let outDir = '';
  return {
    name: 'csp-policy',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    generateBundle: {
      // После плагина HTML Vite: страницы в пакете уже готовые.
      order: 'post',
      handler(_options, bundle) {
        const hashes = new Set<string>();
        for (const output of Object.values(bundle)) {
          if (output.type !== 'asset' || !output.fileName.endsWith('.html')) continue;
          const source = typeof output.source === 'string' ? output.source : new TextDecoder().decode(output.source);
          for (const hash of inlineScriptHashes(source, output.fileName)) hashes.add(hash);
        }
        // Без перевода строки в конце: Caddy подставляет файл в заголовок как есть.
        this.emitFile({ type: 'asset', fileName: CSP_POLICY_FILE, source: contentSecurityPolicy([...hashes].sort()) });
      },
    },
    configurePreviewServer(server) {
      const policy = readFileSync(path.join(outDir, CSP_POLICY_FILE), 'utf8').trim();
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', `${policy}; frame-ancestors 'none'`);
        next();
      });
    },
  };
}
