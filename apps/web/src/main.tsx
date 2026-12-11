// Точка входа: выбрать оболочку по адресу (shell.ts), в мини-аппе — запустить SDK Telegram, затем приложение.
import '@greprep/tokens/generated/web/tokens.css';
import './styles/fonts.css';
import './styles/base.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installGlobalReporter, configureReporter, reportError } from './errors/report';
import { makeRouter } from './router';
import { makeQueryClient } from './queryClient';
import { detectShell } from './shell';
import { StartFailure } from './components/StartFailure';
import type { TelegramLaunch } from './telegram/sdk';
import { restoreTheme } from './styles/theme';
import { configureHttp } from '@greprep/api-client';
import { prefetchMiniAppSession } from './session/session';
import { HOME_PATH } from './homePath';
import { startEarlyHome } from './screens/home/earlyHome';
import { z } from 'zod';

// zod 4 при первом разборе пробует Function('') ради быстрого пути: под CSP без unsafe-eval это нарушение в каждой
// загрузке. Без eval разбор чуть медленнее, но ответы небольшие (обзор 10.12.2026; замер — порция 3).
z.config({ jitless: true });

async function bootstrap(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) throw new Error('#root is missing in index.html');
  const shell = detectShell(location.pathname);
  // Мини-апп входит только по Bearer: кука сайта из общего хранилища WebView не уходит никогда.
  if (shell === 'telegram') configureHttp({ credentials: 'omit' });
  configureReporter(shell);
  installGlobalReporter();

  const queryClient = makeQueryClient(shell);
  // Главная сайта — вместе с /api/me, а не после него (screens/home/earlyHome.ts).
  if (shell === 'site' && location.pathname === HOME_PATH) startEarlyHome();
  let launch: TelegramLaunch | null = null;
  if (shell === 'telegram') {
    const { syncTelegramTheme, startTelegram, telegramThemeStorage } = await import('./telegram/sdk');
    const started = await startTelegram((initDataRaw) => prefetchMiniAppSession(queryClient, initDataRaw));
    if (started.kind === 'not-telegram') {
      // /tg/ открыли в обычном браузере: мини-апп без Telegram бесполезен — на сайт, там свой вход.
      location.replace('/signin');
      return;
    }
    if (started.kind === 'failed') {
      syncTelegramTheme();
      reportError(started.error);
      renderStartFailure(container, 'telegram');
      return;
    }
    launch = started.launch;
    // Локальную тему уже применил head; ответ DeviceStorage не задерживает первый кадр.
    // Хранилище создаётся внутри фона: его сбой не должен ронять запуск ради необязательной настройки.
    void Promise.resolve()
      .then(() => restoreTheme(telegramThemeStorage()))
      .catch((error: unknown) => reportError(error));
  }

  const router = makeRouter({ queryClient, shell });

  createRoot(container, {
    onUncaughtError: (error) => reportError(error),
  }).render(
    <StrictMode>
      <App queryClient={queryClient} router={router} shell={shell} launch={launch} />
    </StrictMode>,
  );
}

/** Приложение не запустилось — экран с причиной и «Обновить», а не пустой лист. */
function renderStartFailure(container: HTMLElement, cause: 'telegram' | 'crash'): void {
  createRoot(container).render(<StartFailure cause={cause} />);
}

bootstrap().catch((e: unknown) => {
  reportError(e);
  const container = document.getElementById('root');
  if (container) renderStartFailure(container, 'crash');
});
