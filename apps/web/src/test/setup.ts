// Компоненты проверяются со стилями приложения: токены, шрифт, основа — как в main.tsx.
import '@greprep/tokens/generated/web/tokens.css';
import '../styles/fonts.css';
import '../styles/base.css';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from 'vitest-browser-react';
import { applyTheme, readTheme } from '../styles/theme';
import { setTelegramRuntime } from '../telegram/runtime';
import { trainingRepository } from '../training/repository';
import { mockRepository } from '../mock/repository';
import { resetReauthForTests } from '../session/session';
import { resetEarlyHomeForTests } from '../screens/home/earlyHome';

beforeEach(() => { applyTheme(readTheme()); delete document.documentElement.dataset.textSize; });

afterEach(async () => {
  // Экраны — до уборки: vitest-browser-react сам размонтирует их только перед следующим тестом, и экран, уходя, пишет
  // свой черновик (эссе: keep при размонтировании) уже в хранилище следующего — а вход там его законно досылает.
  await cleanup();
  await trainingRepository.signOut();
  await mockRepository.signOut();
  setTelegramRuntime(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  onlineManager.setOnline(true);
  resetReauthForTests();
  resetEarlyHomeForTests();
});
