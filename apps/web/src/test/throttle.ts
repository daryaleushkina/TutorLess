// Подключается только из vitest.slow.config.ts (pnpm test:slow): процессор страницы с тестами — в __CPU_THROTTLE__ раз
// медленнее, как на загруженном раннере Actions (#105). Протокол Chrome DevTools — через cdp() провайдера Playwright.
import type {} from '@vitest/browser-playwright';
import { beforeAll } from 'vitest';
import { cdp } from 'vitest/browser';

declare const __CPU_THROTTLE__: number;

beforeAll(async () => {
  await cdp().send('Emulation.setCPUThrottlingRate', { rate: __CPU_THROTTLE__ });
});
