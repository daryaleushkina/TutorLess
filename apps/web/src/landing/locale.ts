// Язык лендинга: общий ключ с приложением и кука для сервера. Отдельный модуль без DOM: его читает и плагин сборки
// в Node (pages.ts), и скрипт страницы (prefs.ts).

/** Ключ языка в хранилище — тот же, что у приложения (App.tsx): экран входа откроется на языке лендинга. */
export const LOCALE_STORAGE_KEY = 'greprep.locale';

/** Кука выбора языка: по ней сервер на / отдаёт страницу нужного языка (pages.ts, Caddy). Скрипту видна. */
export const LOCALE_COOKIE = 'greprep.locale';

/** Кука выбора языка на год, на весь сайт, только по https: сервер по ней выбирает страницу на /. */
export function localeCookie(locale: 'ru' | 'en'): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
}
