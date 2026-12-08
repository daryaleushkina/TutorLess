import { describe, expect, it, vi } from 'vitest';
import { currentTheme, oppositeTheme, pageStorage, parseLocale, remember } from './prefs';

describe('currentTheme', () => {
  it.each([
    ['light', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
  ] as const)('выбор на <html> %s главнее системы (тёмная: %s)', (attr, systemDark, want) => {
    expect(currentTheme(attr, systemDark)).toBe(want);
  });

  it.each([
    [undefined, true, 'dark'],
    [undefined, false, 'light'],
    ['', true, 'dark'],
    ['sepia', false, 'light'],
  ] as const)('без выбора (%j) — системная', (attr, systemDark, want) => {
    expect(currentTheme(attr, systemDark)).toBe(want);
  });
});

describe('oppositeTheme', () => {
  it('меняет светлую на тёмную и обратно', () => {
    expect(oppositeTheme('light')).toBe('dark');
    expect(oppositeTheme('dark')).toBe('light');
  });
});

describe('parseLocale', () => {
  it.each([
    ['ru', 'ru'],
    ['en', 'en'],
    ['EN', null],
    ['uz', null],
    [undefined, null],
  ] as const)('%j → %j', (value, want) => {
    expect(parseLocale(value)).toBe(want);
  });
});

describe('remember', () => {
  it('пишет значение в хранилище', () => {
    const setItem = vi.fn();
    remember({ setItem }, 'greprep.theme', 'dark');
    expect(setItem).toHaveBeenCalledWith('greprep.theme', 'dark');
  });

  it('отказ хранилища не роняет страницу, а предупреждает', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const quota = new Error('QuotaExceededError');
    expect(() =>
      remember(
        {
          setItem: () => {
            throw quota;
          },
        },
        'greprep.locale',
        'en',
      ),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'greprep.locale', quota);
    warn.mockRestore();
  });
});

describe('pageStorage', () => {
  it('отдаёт хранилище, если оно доступно', () => {
    const storage = { setItem: vi.fn() };
    expect(pageStorage(() => storage)).toBe(storage);
  });

  it('при запрете данных сайта — тихая заглушка вместо исключения', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = pageStorage(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(() => storage.setItem('greprep.theme', 'dark')).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
