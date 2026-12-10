import { beforeAll, expect, it, vi } from 'vitest';

// Первый импорт SDK Telegram — тяжёлое преобразование: под нагрузкой Мака дольше 5 с (как в main.test.ts, 11.12.2026).
// Прогрев — один раз и со своим сроком; после vi.resetModules тест только исполняет уже преобразованные модули.
beforeAll(async () => {
  await import('@tma.js/sdk-react');
  await import('./runtime');
}, 60_000);

it('до запуска Telegram SDK отсутствует; запуск передаёт общим компонентам тот же экземпляр', async () => {
  vi.resetModules();
  const { telegramRuntime, setTelegramRuntime } = await import('./runtime');
  expect(telegramRuntime()).toBeNull();
  const sdk = await import('@tma.js/sdk-react');
  setTelegramRuntime(sdk);
  expect(telegramRuntime()).toBe(sdk);
});
