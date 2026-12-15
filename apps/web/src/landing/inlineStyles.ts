// Атрибуты style разметки лендинга — в классы на сборке. Строгая CSP (apps/web/csp.ts: style-src 'self') встроенных
// стилей не пускает, а композицию наклеек удобно писать прямо в body.html (--l, --t, --fd…). Плагин landingPages
// заменяет атрибут классом, а правила дописывает в landing.css: класс на самом элементе бьёт значение, унаследованное
// с :root, так же, как атрибут, а других правил с этими свойствами у таких элементов нет.

/** Открывающий тег: имя и атрибуты (значения — в двойных кавычках, как пишется body.html). */
const START_TAG = /<([a-z][a-z0-9-]*)((?:\s+[a-z][a-z0-9:-]*(?:="[^"]*")?)*)\s*(\/?)>/giu;
const ATTRIBUTE = /\s+([a-z][a-z0-9:-]*)(?:="([^"]*)")?/giu;

/**
 * Класс стиля — по его тексту (FNV-1a, 32 бита): одинаковые стили получают один класс, а сборка от сборки не меняет
 * имён. Без node:crypto — тем же переводом страницу собирают и dom-тесты в браузере; совпадение классов у разных
 * стилей ловит extractInlineStyles.
 */
function classFor(style: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < style.length; i++) {
    hash ^= style.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `ls-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Разметка без атрибутов style и правила для них: каждый style="…" становится классом ls-<хэш> (к прежним классам
 * элемента). Атрибут style не в двойных кавычках — ошибка: такой разбор пропустил бы его, и CSP молча отбросила бы стиль.
 */
export function extractInlineStyles(html: string): { html: string; css: string } {
  const rules = new Map<string, string>();
  const out = html.replace(START_TAG, (tag, name: string, attributes: string, selfClosing: string) => {
    // Имя атрибута — как записано (viewBox у SVG), сравнение — без регистра.
    const parsed = [...attributes.matchAll(ATTRIBUTE)].map(([, key = '', value]) => ({ key, value }));
    const named = (attrName: string) => parsed.find((attr) => attr.key.toLowerCase() === attrName);
    const style = named('style');
    if (!style) return tag;
    const declarations = (style.value ?? '').trim();
    if (!declarations) throw new Error(`пустой style в ${tag}`);
    const cls = classFor(declarations);
    const known = rules.get(cls);
    if (known !== undefined && known !== declarations) throw new Error(`один класс ${cls} у разных стилей: «${known}» и «${declarations}»`);
    rules.set(cls, declarations);
    const classes = named('class');
    const rest = parsed
      .filter((attr) => attr !== style)
      .map((attr) => (attr === classes ? { key: 'class', value: `${attr.value ?? ''} ${cls}`.trim() } : attr));
    if (!classes) rest.push({ key: 'class', value: cls });
    const rendered = rest.map((attr) => (attr.value === undefined ? ` ${attr.key}` : ` ${attr.key}="${attr.value}"`)).join('');
    return `<${name}${rendered}${selfClosing ? ' /' : ''}>`;
  });
  if (/\sstyle\s*=/iu.test(out.replace(/<!--[\s\S]*?-->/gu, ''))) {
    throw new Error('в разметке лендинга остался style не в двойных кавычках — CSP его не пропустит');
  }
  const css = [...rules].map(([cls, declarations]) => `.${cls} { ${declarations} }`).join('\n');
  return { html: out, css };
}
