// В разработке — модуль Vite; сборка подставляет URL своего пакета через retryable-sections (vite.config.ts).
export const sectionsModuleUrl = new URL('./sections.lazy.tsx', import.meta.url).href;
