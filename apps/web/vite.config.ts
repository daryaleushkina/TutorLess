import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import babel from '@rolldown/plugin-babel';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { landingPages } from './src/landing/pages.ts';

// Одно приложение на мини-апп Telegram (/tg/…) и сайт (всё остальное): оболочка выбирается при запуске
// (src/shell.ts). API — тот же адрес: в разработке запросы /api проксирует Vite, в бою — Caddy.
//   pnpm dev                      — сайт на https://localhost:5190, API — сервер разработки на 8090
//   GP_API_TARGET=… pnpm dev      — другой сервер API (e2e поднимает свой на 8093, playwright.config.ts)

/** Версия сборки для отчётов об ошибках клиента: короткий коммит; без git — dev. */
function gitSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'dev';
  }
}

/**
 * Даём загрузчику URL собранных пакетов — разделов и кусков экранов (тренировка, слова, пробник, эссе): браузер кэширует
 * отказ import() (WebKit — даже после перезагрузки страницы), повтору нужен свежий адрес (src/sections.ts).
 */
const SCREENS = { training: './src/training/routes.lazy.tsx', learn: './src/learn/routes.lazy.tsx', mock: './src/mock/routes.lazy.tsx', essay: './src/essay/routes.lazy.tsx' };
const retryableSections: Plugin = {
  name: 'retryable-sections',
  apply: 'build',
  transform(_code, id) {
    if (!id.endsWith('/src/sectionModuleUrl.ts')) return;
    const chunk = (path: string, name: string) => this.emitFile({ type: 'chunk', id: new URL(path, import.meta.url).pathname, name, preserveSignature: 'strict' });
    const sections = chunk('./src/sections.lazy.tsx', 'sections.lazy');
    // Имя у каждого куска своё: под общим именем сборщик отдаёт всем ссылкам адрес одного файла.
    const screens = Object.entries(SCREENS).map(([key, path]) => `${key}: import.meta.ROLLUP_FILE_URL_${chunk(path, `${key}.routes.lazy`)}`);
    return { code: `export const sectionsModuleUrl = import.meta.ROLLUP_FILE_URL_${sections};\nexport const screenModuleUrls = { ${screens.join(', ')} };`, map: { mappings: '' } };
  },
};

const api = { '/api': { target: process.env.GP_API_TARGET ?? 'http://127.0.0.1:8090' } };

export default defineConfig({
  // React Compiler — через Babel: путь стабильный, нативный (oxc) пока экспериментальный (README плагина). Только
  // свой код приложения: сгенерированному клиенту API (packages/api-client) мемоизация не нужна, а его пакет не
  // зависит от react напрямую — импорт react/compiler-runtime оттуда не находится.
  plugins: [
    react(),
    retryableSections,
    babel({ presets: [reactCompilerPreset()], include: [/\/apps\/web\/src\/.*\.tsx?$/] }),
    // Разработка и e2e — по https с самоподписанным сертификатом, как в бою: кука сессии __Host-session — Secure, а
    // WebKit (Safari, iPhone) на http://localhost её не сохраняет, и вход на сайте сразу «заканчивался» бы.
    basicSsl(),
    // Лендинг на / — статическая страница на языке человека (src/landing/pages.ts).
    landingPages(),
  ],
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(process.env.GP_APP_VERSION ?? gitSha()) },
  // Переменные сборки — только из окружения процесса (playwright.config.ts, deploy/release.sh): файлы .env веб не
  // читает, и забытый .env.local с ключом или флагом отладки не уедет в боевой бандл (обзор 10.12.2026).
  envDir: false,
  // Свой порт и strictPort: на этом Маке рядом живут другие стеки, и чужой dev-сервер на 5173 нельзя принять
  // за свой (docs/HANDOFF.md, «Грабли»).
  server: { port: 5190, strictPort: true, proxy: api },
  preview: { port: 5190, strictPort: true, proxy: api },
  build: {
    target: 'es2023', sourcemap: true,
    rolldownOptions: {
      // Приложение и лендинг на двух языках: на / сервер отдаёт страницу языка человека (src/landing/pages.ts).
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        landing: fileURLToPath(new URL('./landing.html', import.meta.url)),
        'landing-en': fileURLToPath(new URL('./landing-en.html', import.meta.url)),
      },
      output: {
        // React меняется реже экранов и кэшируется отдельно. SDK Telegram сюда не входит: сайт его не скачивает.
        codeSplitting: { groups: [{ name: 'react', test: /\/node_modules\/(react|react-dom|scheduler)\// }] },
      },
    },
  },
});
