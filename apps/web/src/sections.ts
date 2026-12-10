import { screenModuleUrls, sectionsModuleUrl } from './sectionModuleUrl';

/** Пакет вне первого экрана (разделы или кусок экранов) не загрузился — нет сети: «Нет сети» с повтором, а не падение. */
export class SectionLoadError extends Error {
  constructor(cause: unknown) {
    super('section module unavailable', { cause });
  }
}

/**
 * Загрузчик пакета по его собранному URL: успех и запрос в пути общие для фоновой догрузки и маршрутов, а отказ не
 * отравляет следующую попытку — она идёт новым адресом (?attempt=N), потому что браузер помнит отказ import() по URL.
 */
export function retryableModule<T>(moduleUrl: string): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  let attempt = 0;
  return () => {
    if (loaded) return loaded;
    const url = new URL(moduleUrl, location.origin);
    url.searchParams.set('attempt', String(attempt++));
    const loading: Promise<T> = import(/* @vite-ignore */ url.href).catch((error: unknown) => {
      loaded = undefined;
      throw new SectionLoadError(error);
    });
    loaded = loading;
    return loading;
  };
}

/** Разделы вне первого экрана: один небольшой пакет, общий для всех вкладок. */
export const loadSections = retryableModule<typeof import('./sections.lazy')>(sectionsModuleUrl);

/**
 * Куски экранов тренировки (с теорией), занятия словами, пробника и эссе. Отказ — «Нет сети» с повтором без перезагрузки
 * (SectionUnavailable), а не «Что-то пошло не так»: перезагрузка без сети выгрузила бы приложение (обзор 10.12.2026).
 */
export const loadScreens = {
  training: retryableModule<typeof import('./training/routes.lazy')>(screenModuleUrls.training),
  learn: retryableModule<typeof import('./learn/routes.lazy')>(screenModuleUrls.learn),
  mock: retryableModule<typeof import('./mock/routes.lazy')>(screenModuleUrls.mock),
  essay: retryableModule<typeof import('./essay/routes.lazy')>(screenModuleUrls.essay),
};

/**
 * По одному маршруту на кусок экранов: фоновая догрузка после первого экрана кладёт куски в память страницы, и экран,
 * открытый уже без сети, не ждёт сети. Остальные маршруты куска берут тот же модуль.
 */
export const SCREEN_CHUNK_ROUTES = ['/app/training/$trainingId', '/app/learn/session/$sessionId', '/app/exam/mock/$attemptId', '/app/exam/essay/$essayId'] as const;
