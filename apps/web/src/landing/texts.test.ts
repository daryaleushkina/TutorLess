import { describe, expect, it } from 'vitest';
import { landingTexts, soonMark, tileAttrs } from './texts';

describe('плитки «Скачать»', () => {
  it('без адреса — заглушка, которую читалка называет недоступной ссылкой', () => {
    expect(tileAttrs(null)).toBe('role="link" aria-disabled="true"');
    expect(soonMark(null, 'скоро')).toBe('<span class="soon">скоро</span>');
  });

  it('с адресом — обычная ссылка без пометки', () => {
    expect(tileAttrs('https://apps.apple.com/app/id1')).toBe('href="https://apps.apple.com/app/id1"');
    expect(soonMark('https://apps.apple.com/app/id1', 'скоро')).toBe('');
  });
});

describe('тексты лендинга', () => {
  it('у английской версии те же ключи, что у русской', () => {
    expect(Object.keys(landingTexts.en).sort()).toEqual(Object.keys(landingTexts.ru).sort());
  });

  it('в русских текстах кавычки — «ёлочки», без “лапок” и прямых кавычек вне разметки', () => {
    for (const [key, value] of Object.entries(landingTexts.ru)) {
      // Атрибуты плиток (href="…", role="link") — разметка, а не текст.
      if (key.endsWith('Attrs')) continue;
      const text = value.replace(/<[^>]*>/g, '');
      expect(text, key).not.toMatch(/[“”„"]/);
    }
  });

  it('переключатель языка помечает текущим ровно один язык', () => {
    expect([landingTexts.ru.ruCurrent, landingTexts.ru.enCurrent]).toEqual(['true', 'false']);
    expect([landingTexts.en.ruCurrent, landingTexts.en.enCurrent]).toEqual(['false', 'true']);
  });
});
