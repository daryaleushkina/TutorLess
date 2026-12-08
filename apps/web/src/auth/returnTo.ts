import { HOME_PATH } from '../homePath';

/** Адрес после входа — внешний ввод, включая запись попытки в хранилище вкладки. Неподходящий — главная. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string') return HOME_PATH;
  let decoded = value;
  // Проверяем и закодированные разделители: браузер и маршрутизатор могут декодировать их на разных шагах.
  for (let pass = 0; pass < 4; pass++) {
    if (!decoded.startsWith('/') || decoded.includes('//') || /[\\\u0000-\u001f\u007f-\u009f]/u.test(decoded)) return HOME_PATH;
    const path = new URL(decoded, 'https://return.invalid').pathname.replace(/\/+$/u, '').toLowerCase();
    if (path === '/signin' || path === '/auth/callback') return HOME_PATH;
    let next: string;
    try { next = decodeURIComponent(decoded); }
    catch { return HOME_PATH; }
    if (next === decoded) return value;
    decoded = next;
  }
  // Многослойное кодирование не нужно маршрутам приложения; ограничение не даёт разбору стать квадратичным.
  return HOME_PATH;
}

/**
 * «Тренировка» — адрес по умолчанию: не добавляем его в строку входа. Старый адрес главной / — тоже: приложение
 * переадресует его на главную (router.tsx).
 */
export function returnToSearch(value: unknown): { returnTo?: string } {
  const returnTo = safeReturnTo(value);
  return returnTo === HOME_PATH || returnTo === '/' ? {} : { returnTo };
}
