import { sectionsModuleUrl } from './sectionModuleUrl';

// Компоненты, общие для пакета разделов и экранов вне его, — в первом экране: иначе сборка вынесла бы их в отдельный
// кусок, статическую зависимость пакета разделов, и её отказ без сети отравил бы повтор import() (sections.build.test.ts).
// Окно подтверждения нужно «Экзамену» и «Профилю» (разделы) и экрану эссе (#78). По имени отсюда его никто не берёт:
// реэкспорт держит модуль в первом экране, поэтому для knip он публичный.
/** @public */
export { ConfirmSheet } from './components/ConfirmSheet';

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
 * Кусок экрана вне пакета разделов (тренировка с теорией, занятие словами, пробник, эссе) не загрузился — нет сети: маршрут
 * показывает «Нет сети» с повтором (SectionUnavailable), а не «Что-то пошло не так» с перезагрузкой, которая без сети
 * выгрузила бы приложение (обзор 10.12.2026). Грузится обычным import() Vite — с его CSS и зависимостями.
 */
export class ScreenChunkError extends SectionLoadError {}

export function screenChunk<T>(load: () => Promise<T>): Promise<T> {
  return load().catch((error: unknown) => { throw new ScreenChunkError(error); });
}

/**
 * По одному маршруту на кусок экранов: фоновая догрузка после первого экрана кладёт куски в память страницы, и экран,
 * открытый уже без сети, не ждёт сети. Остальные маршруты куска берут тот же модуль.
 */
export const SCREEN_CHUNK_ROUTES = ['/app/training/$trainingId', '/app/learn/session/$sessionId', '/app/exam/mock/$attemptId', '/app/exam/essay/$essayId'] as const;
