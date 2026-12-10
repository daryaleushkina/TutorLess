import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { build } from 'vite';

afterEach(() => { delete process.env.VITE_PROBE_UNUSED; delete process.env.VITE_OIDC_GOOGLE_CLIENT_ID; });

// Обзор 10.12.2026: голый `import.meta.env` клал в боевой JS все VITE_* окружения сборки, даже неиспользуемые, — забытая
// в оболочке переменная отладки (ключ, адрес, VITE_TELEGRAM_MOCK) уехала бы в публичный бандл. Читаются только нужные.
it('в бандл попадают только переменные, которые читает код', { timeout: 60_000 }, async () => {
  process.env.VITE_PROBE_UNUSED = 'probe-value-1d96c305';
  // Нужные переменные по-прежнему приходят из окружения процесса — так их передают e2e и выкладка.
  process.env.VITE_OIDC_GOOGLE_CLIENT_ID = 'probe-google-client';
  const result = await build({
    root: resolve(import.meta.dirname, '..'),
    configFile: resolve(import.meta.dirname, '../vite.config.ts'),
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const code = outputs.flatMap((output) => {
    if (!('output' in output)) throw new Error('Ожидалась сборка, а не watch');
    return output.output.map((file) => file.type === 'chunk' ? file.code : String(file.source));
  }).join('\n');
  expect(code).not.toContain('probe-value-1d96c305');
  expect(code).not.toContain('VITE_PROBE_UNUSED');
  expect(code).toContain('probe-google-client');
});
