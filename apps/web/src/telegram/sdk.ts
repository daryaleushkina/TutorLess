// Запуск мини-аппа: порядок инициализации @tma.js/sdk-react 3.x — по навыку telegram-mini-app
// (assets/bootstrap.tsx). Тема — наша, тёмная по умолчанию (решение Даши 10.10.2026):
// шапке, фону и нижней панели клиента отдаётся наш фон, чтобы швов не было.
import { backButton, createRequestId, DeviceStorage, deviceStorage, hapticFeedback, init, initData, swipeBehavior, miniApp, request2Fp, retrieveLaunchParams, themeParams, viewport } from '@tma.js/sdk-react';
import { setTelegramRuntime } from './runtime';
import type { DeviceThemeStorage } from '../styles/theme';

setTelegramRuntime({ backButton, swipeBehavior, miniApp, hapticFeedback });

export interface TelegramLaunch {
  /** Сырая initData — уходит на сервер, тот проверяет подпись ключом бота. */
  initDataRaw: string;
  /** Язык Telegram — для экрана загрузки до входа; после входа — язык аккаунта. */
  languageCode: string | undefined;
  startParam?: string;
  /** Платформа Telegram нужна для выбора клавиатуры числового ответа. */
  platform?: string;
}

export type TelegramStart =
  | { kind: 'ok'; launch: TelegramLaunch }
  /** /tg/ открыли в обычном браузере — мини-апп без Telegram бесполезен, дорога на сайт. */
  | { kind: 'not-telegram' }
  /** Telegram открыл мини-апп, но запустить SDK не вышло (старый клиент, испорченные параметры запуска). */
  | { kind: 'failed'; error: unknown };

/** Признаки запуска из Telegram: параметры во фрагменте адреса или сохранённые SDK после перезагрузки. */
function launchedByTelegram(): boolean {
  if (location.hash.includes('tgWebApp')) return true;
  try {
    return sessionStorage.getItem('tapps/launchParams') !== null;
  } catch {
    return false;
  }
}

/**
 * onInitData — сразу, как initData известна: вход по ней идёт параллельно с ответом клиента про размеры окна и
 * полноэкранный режим (до 3 с у неотвечающего клиента), а не после.
 */
export async function startTelegram(onInitData?: (initDataRaw: string) => void): Promise<TelegramStart> {
  // Подмена окружения — в разработке и в сборке для e2e (VITE_TELEGRAM_MOCK=1), динамическим импортом: в боевую
  // сборку не попадает ни код, ни тема (условие вычисляется при сборке, ветка вырезается).
  if (import.meta.env.DEV || import.meta.env.VITE_TELEGRAM_MOCK === '1') {
    const { mockTelegramEnvForDev } = await import('./mockEnv');
    await mockTelegramEnvForDev();
  }
  try {
    // Без стилей клиента: SDK иначе пишет innerHTML в свой <style> по событию set_custom_style — под CSP style-src без
    // unsafe-inline и Trusted Types это нарушение, а тема у приложения своя (обзор 10.12.2026).
    init({ acceptCustomStyles: false });
  } catch (error) {
    return launchedByTelegram() ? { kind: 'failed', error } : { kind: 'not-telegram' };
  }
  // Тема — первой: miniApp берёт из неё цвета. bindCssVars — здесь, вне React: второй вызов бросает, а StrictMode
  // зовёт эффекты дважды.
  themeParams.mount();
  miniApp.mount();
  syncTelegramTheme();
  swipeBehavior.mount.ifAvailable();
  themeParams.bindCssVars();
  miniApp.bindCssVars();
  initData.restore();
  const earlyRaw = initData.raw();
  if (earlyRaw) onInitData?.(earlyRaw);
  backButton.mount.ifAvailable();
  if (import.meta.env.DEV || import.meta.env.VITE_TELEGRAM_MOCK === '1') {
    const { restoreMockChrome } = await import('./mockEnv');
    restoreMockChrome();
  }

  if (viewport.mount.isAvailable()) {
    try {
      // Без срока промис ждёт ответа клиента сколько угодно (навык: так бывает на macOS).
      await viewport.mount({ timeout: 3000 });
      viewport.bindCssVars();
      viewport.expand.ifAvailable();
    } catch (e) {
      // Клиент не ответил — живём на запасных значениях CSS (env() и нули), но не падаем.
      console.warn('viewport.mount failed', e);
    }
  }

  const platform = await enterFullscreenOnPhone();

  const raw = initData.raw();
  if (!raw) return { kind: 'failed', error: new Error('Telegram launched the mini app without initData') };
  return { kind: 'ok', launch: { initDataRaw: raw, platform, languageCode: initData.user()?.language_code, startParam: new URLSearchParams(raw).get('start_param') ?? undefined } };
}

/**
 * Полноэкранный режим на телефонах (решение Даши 07.10.2026): так шапка Telegram — стеклянные круги поверх
 * содержимого, а свет раздела доходит до верха, как на холсте; отступ под кругами даёт content safe area. На
 * компьютере (Telegram Desktop, веб) — обычное окно.
 */
async function enterFullscreenOnPhone(): Promise<string | undefined> {
  let platform = '';
  try {
    platform = retrieveLaunchParams().tgWebAppPlatform;
  } catch {
    return;
  }
  if ((platform !== 'ios' && platform !== 'android') || !viewport.requestFullscreen.isAvailable() || viewport.isFullscreen()) return platform;
  try {
    await viewport.requestFullscreen();
  } catch (e) {
    // Клиент отказал (старая версия, уже полноэкранный) — остаёмся в обычном режиме, это не ошибка человека.
    console.warn('requestFullscreen failed', e);
  }
  return platform;
}

/**
 * Цвета клиента следуют нашему data-theme. Тема Telegram и системы не меняет выбор устройства.
 */
export function syncTelegramTheme(): () => void {
  const apply = () => {
    // Наш фон — шапке, фону под приложением и нижней панели клиента. Цвет читаем из токенов после смены темы.
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim();
    if (isHex(bg)) {
      miniApp.setHeaderColor.ifAvailable(bg);
      miniApp.setBgColor.ifAvailable(bg);
      miniApp.setBottomBarColor.ifAvailable(bg);
    }
  };
  apply();
  const observer = new MutationObserver(apply);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

/** Старые клиенты живут на localStorage; поддерживаемые операции ограничены сроком ответа клиента. */
export function telegramThemeStorage(): DeviceThemeStorage | undefined {
  if (!deviceStorage.getItem.isAvailable() || !deviceStorage.setItem.isAvailable()) return undefined;
  // В SDK 3.3.0 getItem/setItem не принимают RequestOptions. Собственный экземпляр этой же
  // stateless-компоненты ограничивает запрос на мосте: таймаут снимает и обработчики ответа.
  return new DeviceStorage({
    isTma: () => deviceStorage.getItem.isAvailable(),
    version: retrieveLaunchParams().tgWebAppVersion,
    createRequestId,
    // Proxy сохраняет перегруженные сигнатуры request2Fp для всех методов моста.
    request: new Proxy(request2Fp, {
      apply(request, receiver: unknown, [method, event, options]: [unknown, unknown, unknown?]) {
        return Reflect.apply(request, receiver, [method, event, {
          ...(typeof options === 'object' && options !== null ? options : {}),
          timeout: 3000,
        }]);
      },
    }),
  });
}

function isHex(value: string): value is `#${string}` {
  return /^#[0-9a-f]{6}$/i.test(value);
}
