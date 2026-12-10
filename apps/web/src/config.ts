// Настройки сборки в одном месте: имя, версия, провайдеры входа сайта.

/** Публичный бренд Tutorless (решение Даши 12.10.2026). */
export const BRAND_NAME = 'Tutorless';

/** Версия сборки — короткий коммит (vite.config.ts); уходит в отчёты об ошибках и видна в настройках. */
export const APP_VERSION = import.meta.env.VITE_APP_VERSION;

export type Provider = 'apple' | 'google';

export interface ProviderConfig {
  authorizationEndpoint: string;
  clientId: string;
}

function provider(endpoint: string | undefined, clientId: string | undefined): ProviderConfig | null {
  if (!endpoint || !clientId) return null;
  return { authorizationEndpoint: endpoint, clientId };
}

/** Провайдер входа на сайте. null — аккаунта у провайдера ещё нет, кнопка говорит «ещё не подключён». */
export function providerConfig(p: Provider): ProviderConfig | null {
  // Каждая переменная — прямым чтением: голый import.meta.env Vite подставляет целиком, со всеми VITE_* окружения сборки
  // (обзор 10.12.2026, src/env.build.test.ts).
  switch (p) {
    case 'apple':
      return provider(import.meta.env.VITE_OIDC_APPLE_AUTHORIZATION_ENDPOINT, import.meta.env.VITE_OIDC_APPLE_CLIENT_ID);
    case 'google':
      return provider(import.meta.env.VITE_OIDC_GOOGLE_AUTHORIZATION_ENDPOINT, import.meta.env.VITE_OIDC_GOOGLE_CLIENT_ID);
  }
}

/** «Вход для разработки» на экране входа: в разработке всегда, в сборке — только если её собрали для e2e или стенда. */
export const DEV_SIGN_IN = import.meta.env.DEV || import.meta.env.VITE_DEV_SIGN_IN === '1';
