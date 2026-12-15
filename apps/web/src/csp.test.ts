import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { contentSecurityPolicy, cspPolicy, inlineScriptHashes } from './csp';

const sha = (text: string) => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;

describe('contentSecurityPolicy', () => {
  it('всё со своего адреса, скрипты — ещё по хэшам, встроенных стилей нет', () => {
    expect(contentSecurityPolicy(['sha256-a', 'sha256-b'])).toBe(
      "default-src 'self'; script-src 'self' 'sha256-a' 'sha256-b'; style-src 'self'; img-src 'self' data:; "
      + "font-src 'self' data:; media-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    expect(contentSecurityPolicy([])).toContain("script-src 'self'; ");
  });
});

describe('inlineScriptHashes', () => {
  it('хэш встроенного скрипта — по тексту между тегами, как у браузера; скрипты с src и комментарии не в счёт', () => {
    const theme = "\n      (() => { document.documentElement.dataset.theme = 'dark'; })();\n    ";
    const html = `<!doctype html><html><head><!-- <script>old()</script> --><script>${theme}</script>`
      + '<script type="module" crossorigin src="/assets/app.js"></script></head><body data-page="landing"></body></html>';
    expect(inlineScriptHashes(html, 'index.html')).toEqual([sha(theme)]);
  });

  it.each([
    ['атрибут style', '<div class="a" style="color: red"></div>'],
    ['элемент <style>', '<style>p { color: red }</style>'],
    ['обработчик on…=', '<img src="/a.png" onerror="alert(1)">'],
    ['адрес javascript:', '<a href="javascript:alert(1)">x</a>'],
    ['обработчик on…=', '<script src="/a.js" onerror="fallback()"></script>'],
  ])('ошибка сборки: %s', (problem, html) => {
    expect(() => inlineScriptHashes(`<body>${html}</body>`, 'landing.html')).toThrow(`landing.html: строгая CSP (src/csp.ts) не пропустит: ${problem}`);
  });

  it('хэш — по тексту, который увидит браузер: «<!--» внутри скрипта остаётся, CRLF и CR становятся LF', () => {
    const script = "const marker = '<!-- marker -->';\r\nrun();\rdone();";
    expect(inlineScriptHashes(`<head><script>${script}</script></head>`, 'a.html')).toEqual([sha("const marker = '<!-- marker -->';\nrun();\ndone();")]);
  });

  it('атрибут — по имени, а не по тексту значения: «>», «src=» и «style=» в кавычках ничего не значат', () => {
    expect(inlineScriptHashes('<script data-title="x > y">run()</script>', 'a.html')).toEqual([sha('run()')]);
    expect(inlineScriptHashes('<script data-note="use src=local">run()</script>', 'a.html')).toEqual([sha('run()')]);
    expect(inlineScriptHashes('<p title="the style= attribute" data-x="onclick=1">x</p>', 'a.html')).toEqual([]);
  });

  it.each([
    ['атрибут style', '<div STYLE = "color: red"></div>'],
    ['обработчик on…=', "<img src=/a.png onload='go()'>"],
    ['адрес javascript:', '<a href=" JavaScript:alert(1)">x</a>'],
  ])('ошибка сборки и без кавычек, в другом регистре и с пробелами: %s', (problem, html) => {
    expect(() => inlineScriptHashes(html, 'a.html')).toThrow(problem);
  });

  it('слова style и onclick в тексте и в коде скрипта — не атрибуты', () => {
    const script = "el.setAttribute('data-x', 'style=1'); const onclick = 2;";
    expect(inlineScriptHashes(`<p>style="x" и onclick=…</p><script>${script}</script>`, 'a.html')).toEqual([sha(script)]);
  });
});

/** Хук плагина — функция или { handler }: вызвать с нужным this. */
function callHook(hook: unknown, thisArg: unknown, ...args: unknown[]): unknown {
  const fn = typeof hook === 'function' ? hook : (hook as { handler: (...a: unknown[]) => unknown }).handler;
  return (fn as (...a: unknown[]) => unknown).apply(thisArg, args);
}

describe('cspPolicy (плагин Vite)', () => {
  it('после сборки — csp-policy.txt по встроенным скриптам всех страниц, без перевода строки в конце', () => {
    const emitted: unknown[] = [];
    const bundle = {
      'index.html': { type: 'asset', fileName: 'index.html', source: '<script>a()</script><script src="/x.js"></script>' },
      'landing.html': { type: 'asset', fileName: 'landing.html', source: new TextEncoder().encode('<script>b()</script>') },
      'assets/app.css': { type: 'asset', fileName: 'assets/app.css', source: 'p{}' },
      'assets/app.js': { type: 'chunk', fileName: 'assets/app.js', code: '<script>c()</script>' },
    };
    callHook(cspPolicy().generateBundle, { emitFile: (file: unknown) => { emitted.push(file); return 'id'; } }, {}, bundle);
    expect(emitted).toEqual([{ type: 'asset', fileName: 'csp-policy.txt', source: contentSecurityPolicy([sha('a()'), sha('b()')].sort()) }]);
  });

  it('страница, которую политика не пропустит, — ошибка сборки', () => {
    const bundle = { 'landing.html': { type: 'asset', fileName: 'landing.html', source: '<p style="color: red"></p>' } };
    expect(() => callHook(cspPolicy().generateBundle, { emitFile: () => 'id' }, {}, bundle)).toThrow('landing.html: строгая CSP');
  });

  it('preview (e2e) отдаёт политику сборки строгим заголовком и запрещает встраивание в рамку', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-csp-'));
    try {
      fs.mkdirSync(path.join(root, 'out'));
      fs.writeFileSync(path.join(root, 'out', 'csp-policy.txt'), "default-src 'self'");
      const plugin = cspPolicy();
      callHook(plugin.configResolved, undefined, { root, build: { outDir: 'out' } });
      let middleware: ((req: unknown, res: { setHeader: (name: string, value: string) => void }, next: () => void) => void) | undefined;
      callHook(plugin.configurePreviewServer, undefined, { middlewares: { use: (fn: typeof middleware) => { middleware = fn; } } });
      const setHeader = vi.fn();
      const next = vi.fn();
      middleware?.({}, { setHeader }, next);
      expect(setHeader).toHaveBeenCalledWith('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
      expect(next).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
