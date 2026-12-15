import { describe, expect, it } from 'vitest';
import { extractInlineStyles } from './inlineStyles';

describe('extractInlineStyles', () => {
  it('заменяет style классом и собирает правило; одинаковые стили — один класс', () => {
    const { html, css } = extractInlineStyles(
      '<div class="st d-only" style="--l:4px; --z:3" role="img"><i style="--v:.3"></i><b style="--v:.3"></b></div>',
    );
    const [, a = '', b = ''] = /class="st d-only (ls-[0-9a-f]{8})" role="img"><i class="(ls-[0-9a-f]{8})"><\/i>/u.exec(html) ?? [];
    expect(a).not.toBe('');
    expect(html).toBe(`<div class="st d-only ${a}" role="img"><i class="${b}"></i><b class="${b}"></b></div>`);
    expect(css).toBe(`.${a} { --l:4px; --z:3 }\n.${b} { --v:.3 }`);
  });

  it('класс после style и элементы без style — как были; имя атрибута SVG не меняется', () => {
    const { html } = extractInlineStyles('<i style="height:30%" class="past"></i><svg viewBox="0 0 2 2"><use href="#i"/></svg>');
    expect(html).toMatch(/^<i class="past ls-[0-9a-f]{8}"><\/i><svg viewBox="0 0 2 2"><use href="#i"\/><\/svg>$/u);
  });

  it('класс зависит только от стиля: имя то же в другой разметке и при другой сборке', () => {
    const cls = (html: string) => /class="(ls-[0-9a-f]{8})"/u.exec(extractInlineStyles(html).html)?.[1];
    expect(cls('<i style="--v:.5"></i>')).toBe(cls('<p id="x" style="--v:.5"></p>'));
    expect(cls('<i style="--v:.5"></i>')).not.toBe(cls('<i style="--v:.6"></i>'));
  });

  it.each([
    ['пустой style', '<i style=""></i>', /пустой style/u],
    ['style в одинарных кавычках', "<i style='--v:.3'></i>", /не в двойных кавычках/u],
    ['style без кавычек', '<i style=--v:.3></i>', /не в двойных кавычках/u],
  ])('ошибка сборки: %s', (_name, html, message) => {
    expect(() => extractInlineStyles(html)).toThrow(message);
  });

  it('разметка лендинга целиком: ни одного style, у каждого правила — класс в разметке', async () => {
    const { readFileSync } = await import('node:fs');
    const body = readFileSync(new URL('./body.html', import.meta.url), 'utf8');
    const { html, css } = extractInlineStyles(body);
    expect(html).not.toMatch(/\sstyle=/u);
    const classes = css.split('\n').map((line) => /^\.(ls-[0-9a-f]{8}) \{/u.exec(line)?.[1]);
    expect(classes.length).toBeGreaterThan(0);
    for (const cls of classes) expect(html).toContain(cls);
  });
});
