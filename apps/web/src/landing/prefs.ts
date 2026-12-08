// Тема и язык лендинга. Тему до первого кадра ставит скрипт в <head> (pages.ts). Язык страницы выбрал сервер (кука
// выбора или язык браузера, pages.ts); переключатель запоминает выбор и просит страницу заново — адрес тот же.
import { applyTheme, THEME_STORAGE_KEY, type Theme } from '../styles/theme';
import { localeCookie, LOCALE_STORAGE_KEY } from './locale';
import type { LandingLocale } from './texts';

export { localeCookie, LOCALE_STORAGE_KEY };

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

/** Что делает страница при смене языка: в тестах — подмена. */
export interface LocaleSwitchEnv {
  setCookie: (cookie: string) => void;
  reload: () => void;
}

/**
 * Язык (решение Даши 09.12.2026: один адрес). Кнопка другого языка запоминает выбор — для сервера кукой, для
 * приложения в хранилище — и просит страницу заново. «Войти» и «Начать» (data-keep-locale) уносят в приложение язык
 * этой страницы: человек с русским браузером, выбравший английский, и вход увидит по-английски.
 */
export function bindLocaleSwitch(scope: ParentNode, pageLocale: LandingLocale, storage: PrefsStorage, env: LocaleSwitchEnv): void {
  for (const button of scope.querySelectorAll<HTMLButtonElement>('button[data-locale]')) {
    button.addEventListener('click', () => {
      const target = parseLocale(button.dataset.locale);
      if (target === null || target === pageLocale) return;
      remember(storage, LOCALE_STORAGE_KEY, target);
      env.setCookie(localeCookie(target));
      env.reload();
    });
  }
  for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[data-keep-locale]')) {
    link.addEventListener('click', () => remember(storage, LOCALE_STORAGE_KEY, pageLocale));
  }
}
