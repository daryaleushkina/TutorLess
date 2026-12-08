// Тема и язык лендинга. Тему до первого кадра ставит скрипт в <head> (pages.ts), язык задан адресом страницы
// (/ — русский, /en/ — английский). Здесь — только переключение и запоминание выбора для приложения.
import { applyTheme, THEME_STORAGE_KEY, type Theme } from '../styles/theme';
import type { LandingLocale } from './texts';

/** Ключ языка — тот же, что у приложения (App.tsx, LOCALE_KEY): экран входа откроется на языке лендинга. */
export const LOCALE_STORAGE_KEY = 'greprep.locale';

/** Хранилище с теми методами localStorage, что нужны лендингу: в тестах — подмена. */
export type PrefsStorage = Pick<Storage, 'setItem'>;

/**
 * Хранилище страницы. Safari с запретом данных сайта бросает уже при обращении к window.localStorage — тогда выбор
 * просто не запоминается, а скрипт страницы работает дальше.
 */
export function pageStorage(get: () => PrefsStorage): PrefsStorage {
  try {
    return get();
  } catch (error) {
    console.warn('Лендинг: хранилище недоступно, выбор не запомнится', error);
    return { setItem: () => undefined };
  }
}

/** Тема на экране: выбор на <html> (его ставит <head>), без него — системная. */
export function currentTheme(attribute: string | undefined, systemDark: boolean): Theme {
  if (attribute === 'light' || attribute === 'dark') return attribute;
  return systemDark ? 'dark' : 'light';
}

export function oppositeTheme(theme: Theme): Theme {
  return theme === 'dark' ? 'light' : 'dark';
}

export function parseLocale(value: string | undefined): LandingLocale | null {
  return value === 'ru' || value === 'en' ? value : null;
}

/**
 * Запомнить выбор. Хранилище — удобство, а не данные: в приватном режиме или при запрете оно бросает, и тогда выбор
 * живёт до перезагрузки (тема уже на экране, язык — в адресе).
 */
export function remember(storage: PrefsStorage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch (error) {
    console.warn('Лендинг: не удалось запомнить выбор', key, error);
  }
}

/** Кнопка темы: значок и имя переключает CSS по data-theme, здесь — смена темы и запоминание. */
export function bindThemeToggle(button: HTMLElement, root: HTMLElement, storage: PrefsStorage, systemDark: () => boolean): void {
  button.addEventListener('click', () => {
    const next = oppositeTheme(currentTheme(root.dataset.theme, systemDark()));
    applyTheme(next);
    remember(storage, THEME_STORAGE_KEY, next);
  });
}

/**
 * Язык: переключатель — обычные ссылки на / и /en/, а вход и «Начать» ведут в приложение. Перед любым таким переходом
 * запоминаем язык, чтобы приложение открылось на нём же: ссылке переключателя — её язык (data-locale), ссылкам в
 * приложение (data-keep-locale) — язык этой страницы.
 */
export function bindLocaleLinks(scope: ParentNode, pageLocale: LandingLocale, storage: PrefsStorage): void {
  for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[data-locale], a[data-keep-locale]')) {
    link.addEventListener('click', (event) => {
      const target = parseLocale(link.dataset.locale) ?? pageLocale;
      // Ссылка на текущий язык — та же страница: перезагрузка ничего не даст.
      if (link.dataset.locale !== undefined && target === pageLocale) {
        event.preventDefault();
        return;
      }
      remember(storage, LOCALE_STORAGE_KEY, target);
    });
  }
}
