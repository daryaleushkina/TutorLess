/**
 * Подмена окружения Telegram для разработки и скриншотов вне клиента.
 *
 * Копируется в `src/telegram/mockEnv.ts` и вызывается ТОЛЬКО из ветки
 * `if (import.meta.env.DEV)` через динамический импорт — тогда в боевую сборку
 * не попадает ни код, ни цвета подменной темы (см. assets/bootstrap.tsx).
 *
 * Основа — официальный способ @tma.js/sdk: `mockTelegramEnv` + `emitEvent`
 * (docs.telegram-mini-apps.com/packages/tma-js-bridge/environment и шаблон
 * github.com/Telegram-Mini-Apps/reactjs-template, MIT, © 2024 Telegram Mini Apps).
 *
 * Идеи «рисовать нативные кнопки настоящим DOM, чтобы они были на скриншоте»,
 * «Escape = кнопка назад» и «хранилища поверх localStorage» взяты
 * из assets/miniapp-mock.js навыка github.com/yaniv-golan/telegram-webapps-skill
 * (MIT, © 2026 Yaniv Golan). Код переписан: тот мок подменяет
 * window.Telegram.WebApp, а @tma.js/sdk этим объектом не пользуется вовсе —
 * он говорит с клиентом через window.TelegramWebviewProxy.postEvent и
 * события, поэтому подменять надо мост, а не объект.
 *
 * Тексты лицензий — в licenses/ рядом с навыком.
 *
 * Параметры берутся из адреса страницы, чтобы Playwright снимал разные случаи
 * без правки кода:
 *   ?tgTheme=light|dark          тема (по умолчанию dark)
 *   ?tgPlatform=ios|android|tdesktop|macos|weba|web  (по умолчанию ios)
 *   ?tgVersion=10.1              версия Bot API клиента; ниже — проверка isAvailable()
 *   ?tgInsets=59,34,46,0         safe top, safe bottom, content top, content bottom
 *   ?tgChrome=0                  не рисовать заглушку кнопки назад
 *   ?tgStart=abc                 start_param
 *   ?tgUserId=900001             id пользователя Telegram (по умолчанию 1): у каждого e2e-теста — свой,
 *                                чтобы тесты шли параллельно и не видели данных друг друга
 *   ?tgViewportExtra=120         Telegram сообщает высоту на столько больше видимой (так бывает на iPhone:
 *                                низ уезжал под панель, и календарь не листался — 03.10.2026)
 *   window.__tgMock.setTheme('dark') — сменить тему посреди работы, как это делает клиент (theme_changed)
 *   ?tgInitData=…                готовая initData. e2e подписывает её ключом тестового бота, и мини-апп входит
 *                                настоящим путём, с проверкой подписи на сервере; без неё initData неподписанная
 *                                и сервер её отклонит
 */
import { emitEvent, isTMA, mockTelegramEnv, backButton } from '@tma.js/sdk-react';

let restoreChrome = () => {};
/** Telegram сохраняет кнопку назад между загрузками. Браузерная подмена восстанавливает её после mount SDK. */
export function restoreMockChrome(): void { restoreChrome(); }

declare global {
  interface Window {
    __tgMock?: { events: string[]; setTheme: (name: 'light' | 'dark') => void };
  }
}

type Rgb = `#${string}`;
type Theme = Record<string, Rgb>;

// ⚠️ Это НЕ палитра приложения, а подмена того, что прислал бы клиент.
// Тёмная — пример из документации tma.js (реальная тема Telegram Desktop).
// Светлая — из miniapp-mock.js (yaniv-golan), с живым клиентом не сверена.
// Ключей bottom_bar_bg_color и section_separator_color в тёмной нет нарочно:
// клиент тоже может их не прислать, и запасные значения в CSS должны это пережить.
const DARK_THEME: Theme = {
  accent_text_color: '#6ab2f2',
  bg_color: '#17212b',
  button_color: '#5288c1',
  button_text_color: '#ffffff',
  destructive_text_color: '#ec3942',
  header_bg_color: '#17212b',
  hint_color: '#708499',
  link_color: '#6ab3f3',
  secondary_bg_color: '#232e3c',
  section_bg_color: '#17212b',
  section_header_text_color: '#6ab3f3',
  subtitle_text_color: '#708499',
  text_color: '#f5f5f5',
};
const LIGHT_THEME: Theme = {
  accent_text_color: '#2481cc',
  bg_color: '#ffffff',
  bottom_bar_bg_color: '#ffffff',
  button_color: '#2481cc',
  button_text_color: '#ffffff',
  destructive_text_color: '#ff3b30',
  header_bg_color: '#ffffff',
  hint_color: '#999999',
  link_color: '#2481cc',
  secondary_bg_color: '#f1f1f1',
  section_bg_color: '#ffffff',
  section_header_text_color: '#6d6d71',
  subtitle_text_color: '#999999',
  text_color: '#222222',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function str(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === 'string' ? v : undefined;
}
function bool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  return typeof v === 'boolean' ? v : undefined;
}

export async function mockTelegramEnvForDev(): Promise<void> {
  // 'complete' шлёт настоящий запрос и ждёт ответа. Простой isTMA() здесь не
  // годится: подмена кладёт параметры запуска в sessionStorage, и после
  // перезагрузки он скажет «это Telegram», хотя моста уже нет.
  if (await isTMA('complete')) return;

  const launchOptions = new URLSearchParams(window.location.search);
  // Роутер убирает параметры запуска из адреса. Подмена должна восстанавливать того же человека и тему
  // после перезагрузки, как настоящий мост Telegram, а не подставлять неподписанного пользователя по умолчанию.
  const mockOptionsKey = 'greprep.telegram-mock-options';
  const hasLaunchOptions = [...launchOptions.keys()].some((key) => key.startsWith('tg'));
  const q = hasLaunchOptions ? launchOptions : new URLSearchParams(sessionStorage.getItem(mockOptionsKey) ?? '');
  if (hasLaunchOptions) sessionStorage.setItem(mockOptionsKey, launchOptions.toString());
  let theme = q.get('tgTheme') === 'light' ? LIGHT_THEME : DARK_THEME;
  const platform = q.get('tgPlatform') ?? 'ios';
  const version = q.get('tgVersion') ?? '10.1';
  const drawChrome = q.get('tgChrome') !== '0';
  const viewportExtra = Number.parseInt(q.get('tgViewportExtra') ?? '', 10) || 0;
  const [safeTop = 0, safeBottom = 0, contentTop = 0, contentBottom = 0] = (q.get('tgInsets') ?? '')
    .split(',')
    .map((n) => Number.parseInt(n, 10) || 0);

  let backVisible = false;
  const emitViewport = (): void => {
    emitEvent('viewport_changed', {
      height: window.innerHeight + viewportExtra, width: window.innerWidth,
      is_expanded: true, is_state_stable: true,
    });
  };
  // Единственный нативный элемент, который остаётся у клиента, — BackButton.
  const back = drawChrome ? createChrome() : undefined;
  const render = (): void => {
    if (!back) return;
    back.hidden = !backVisible;
    // display — прямо на кнопке: общий стиль кнопок перебил бы display: none у [hidden], а своего правила в <style>
    // здесь нет (createChrome).
    back.style.display = backVisible ? '' : 'none';
  };
  restoreChrome = () => { backVisible = backButton.isVisible(); render(); };
  back?.addEventListener('click', () => emitEvent('back_button_pressed'));
  // Escape — «назад» для удобства отладки; срабатывает, только когда кнопка видна
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && backVisible) emitEvent('back_button_pressed');
  });
  window.addEventListener('resize', emitViewport);

  const store = (prefix: string, area: Storage) => ({
    get: (key: string): string | null => area.getItem(prefix + key),
    set: (key: string, value: string | null): void => {
      if (value === null) area.removeItem(prefix + key);
      else area.setItem(prefix + key, value);
    },
    keys: (): string[] => Object.keys(area).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
    clear(): void {
      this.keys().forEach((k) => area.removeItem(prefix + k));
    },
  });
  const cloud = store('tg-mock-cloud:', localStorage);
  const device = store('tg-mock-device:', localStorage);
  const secure = store('tg-mock-secure:', sessionStorage);

  // Смена темы посреди работы (человек переключил тему в Telegram, сработал ночной режим) — для e2e.
  const events: string[] = [];
  window.__tgMock = {
    events,
    setTheme(name) {
      theme = name === 'light' ? LIGHT_THEME : DARK_THEME;
      emitEvent('theme_changed', { theme_params: theme });
    },
  };

  mockTelegramEnv({
    launchParams: new URLSearchParams([
      ['tgWebAppThemeParams', JSON.stringify(theme)],
      ['tgWebAppData', q.get('tgInitData') ?? new URLSearchParams([
        ['auth_date', String(Math.floor(Date.now() / 1000))], // секунды, не миллисекунды
        ['hash', 'mock-hash-not-valid-for-backend'],
        ['signature', 'mock-signature'],
        ['user', JSON.stringify({ id: Number(q.get('tgUserId') ?? 1), first_name: 'Тест', language_code: 'ru' })],
        ...(q.get('tgStart') ? [['start_param', q.get('tgStart') ?? '']] : []),
      ]).toString()],
      ['tgWebAppVersion', version],
      ['tgWebAppPlatform', platform],
    ]),
    onEvent(event) {
      events.push(event.name);
      const p: Record<string, unknown> = isRecord(event.params) ? event.params : {};
      const reqId = str(p, 'req_id') ?? '';
      switch (event.name) {
        case 'web_app_request_theme':
          return emitEvent('theme_changed', { theme_params: theme });
        case 'web_app_request_viewport':
        case 'web_app_expand':
          return emitViewport();
        case 'web_app_request_safe_area':
          return emitEvent('safe_area_changed', { top: safeTop, bottom: safeBottom, left: 0, right: 0 });
        case 'web_app_request_content_safe_area':
          return emitEvent('content_safe_area_changed', { top: contentTop, bottom: contentBottom, left: 0, right: 0 });
        case 'web_app_request_fullscreen':
          // Клиент переходит в полноэкранный режим и сообщает об этом (Bot API 8.0).
          return emitEvent('fullscreen_changed', { is_fullscreen: true });
        case 'web_app_setup_back_button':
          backVisible = bool(p, 'is_visible') ?? backVisible;
          return render();
        case 'web_app_open_link': {
          const url = str(p, 'url');
          if (url) window.open(url, '_blank', 'noopener');
          return;
        }
        case 'web_app_open_popup': {
          // Нативного окна нет — отвечаем сразу, иначе popup.show() повиснет.
          // Playwright по умолчанию закрывает confirm отказом, поэтому здесь без диалогов.
          const list = Array.isArray(p.buttons) ? p.buttons.filter(isRecord) : [];
          const first = list.find((b) => str(b, 'type') !== 'cancel' && str(b, 'type') !== 'close');
          return emitEvent('popup_closed', { button_id: first ? str(first, 'id') : undefined });
        }
        case 'web_app_device_storage_get_key':
          return emitEvent('device_storage_key_received', { req_id: reqId, value: device.get(str(p, 'key') ?? '') });
        case 'web_app_device_storage_save_key': {
          const v = p.value;
          device.set(str(p, 'key') ?? '', typeof v === 'string' ? v : null);
          return emitEvent('device_storage_key_saved', { req_id: reqId });
        }
        case 'web_app_device_storage_clear':
          device.clear();
          return emitEvent('device_storage_cleared', { req_id: reqId });
        case 'web_app_secure_storage_get_key':
          return emitEvent('secure_storage_key_received', {
            req_id: reqId, value: secure.get(str(p, 'key') ?? ''), can_restore: false,
          });
        case 'web_app_secure_storage_save_key': {
          const v = p.value;
          secure.set(str(p, 'key') ?? '', typeof v === 'string' ? v : null);
          return emitEvent('secure_storage_key_saved', { req_id: reqId });
        }
        case 'web_app_secure_storage_clear':
          secure.clear();
          return emitEvent('secure_storage_cleared', { req_id: reqId });
        case 'web_app_invoke_custom_method':
          // Через этот метод @tma.js/sdk ходит в CloudStorage
          return emitEvent('custom_method_invoked', { req_id: reqId, result: cloudResult(p, cloud) });
        default:
          // ready, haptics, closing behavior, цвета шапки — в браузере показывать нечего
          if (import.meta.env.DEV) console.debug('[tg-mock]', event.name, event.params);
      }
    },
  });

  console.info(`[tg-mock] Окружение Telegram подменено: мост, тема, параметры запуска. ${q.has('tgInitData') ? 'initData — из адреса' : 'initData НЕ пройдёт проверку на сервере'}.`);
}

function cloudResult(p: Record<string, unknown>, cloud: {
  get: (k: string) => string | null; set: (k: string, v: string | null) => void; keys: () => string[];
}): unknown {
  const method = str(p, 'method');
  const params: Record<string, unknown> = isRecord(p.params) ? p.params : {};
  const keysOf = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : typeof v === 'string' ? [v] : [];
  switch (method) {
    case 'getStorageValues':
      return Object.fromEntries(keysOf(params.keys).map((k) => [k, cloud.get(k) ?? '']));
    case 'saveStorageValue':
      cloud.set(str(params, 'key') ?? '', str(params, 'value') ?? '');
      return true;
    case 'deleteStorageValues':
      keysOf(params.keys).forEach((k) => cloud.set(k, null));
      return true;
    case 'getStorageKeys':
      return cloud.keys();
    default:
      return undefined;
  }
}

function createChrome(): HTMLButtonElement {
  // Стили — через CSSOM, а не <style>: сборка e2e идёт под строгой CSP (style-src 'self', src/csp.ts), а свойства
  // элемента CSP не ограничивает.
  const back = document.createElement('button');
  back.id = 'tg-mock-back'; back.textContent = '‹ Назад'; back.hidden = true;
  Object.assign(back.style, {
    display: 'none', position: 'fixed', top: 'var(--space-8)', left: 'var(--space-8)', zIndex: '5',
    border: '0', borderRadius: 'var(--radius-full)', minHeight: 'var(--size-icon-button)',
    padding: 'var(--space-6) var(--space-12)', font: 'var(--font-action)', fontFamily: 'var(--font-family-system)',
    background: 'var(--color-surface)', color: 'var(--color-text)',
  });
  const attach = (): void => { document.body.append(back); };
  if (document.body) attach();
  else document.addEventListener('DOMContentLoaded', attach, { once: true });
  return back;
}
