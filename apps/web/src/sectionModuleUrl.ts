// В разработке — модули Vite; сборка подставляет URL своих пакетов через retryable-sections (vite.config.ts).
export const sectionsModuleUrl = new URL('./sections.lazy.tsx', import.meta.url).href;

/** Куски экранов вне первого пакета: тренировка (с теорией), занятие словами, пробник, эссе. */
export const screenModuleUrls = {
  training: new URL('./training/routes.lazy.tsx', import.meta.url).href,
  learn: new URL('./learn/routes.lazy.tsx', import.meta.url).href,
  mock: new URL('./mock/routes.lazy.tsx', import.meta.url).href,
  essay: new URL('./essay/routes.lazy.tsx', import.meta.url).href,
};
