import { page } from 'vitest/browser';
import { expect, test } from 'vitest';
import { fakeServer, json, renderApp, user } from '../test/app';
import { trainingOptions } from '../test/training';

const signedIn = { 'GET /api/words': () => json({ words: [] }), 'GET /api/me': () => json(user({ activeExam: 'toefl' })),
  'GET /api/trainings/options': () => json(trainingOptions()) };

test('вкладка хранит адрес конструктора и его форму при переключении', async () => {
  fakeServer(signedIn);
  const { screen, router } = await renderApp({ path: '/training/new?section=quant' });
  await expect.element(screen.getByRole('group', { name: 'Вопросов', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '5', exact: true }).click();
  await screen.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Слова' }).click();
  await expect.element(screen.getByRole('searchbox', { name: 'Найти слово' })).toBeVisible();
  await screen.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Тренировка', exact: true }).click();
  await expect.poll(() => router.state.location.href).toBe('/training/new?section=quant');
  await expect.element(screen.getByRole('button', { name: '5', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('широкий сайт: экзамен аккаунта сверху, профиль снизу', async () => {
  await page.viewport(1280, 800);
  try {
    fakeServer(signedIn);
    const { screen } = await renderApp({ path: '/training' });
    const nav = screen.getByRole('navigation', { name: 'Разделы' });
    await expect.element(nav.getByRole('button', { name: 'Экзамен: TOEFL, сменить' })).toHaveAttribute('aria-haspopup', 'dialog');
    await nav.getByRole('link', { name: /Профиль/ }).click();
    await expect.element(screen.getByRole('heading', { name: 'Профиль' })).toBeInTheDocument();
  } finally { await page.viewport(390, 844); }
});

// Решение Даши 06.12.2026: нажатие на уже выбранную вкладку возвращает к её началу, как в iOS, — у всех вкладок.
test('нажатие на выбранную вкладку возвращает к её началу: конструктор → «Тренировка», вся история → «Прогресс»', async () => {
  fakeServer({ ...signedIn, 'GET /api/history': () => json({ items: [], next: null }) });
  const { screen, router } = await renderApp({ path: '/training/new?section=quant' });
  const tabs = screen.getByRole('navigation', { name: 'Разделы' });
  await expect.element(screen.getByRole('group', { name: 'Вопросов', exact: true })).toBeVisible();
  await expect.element(tabs.getByRole('link', { name: 'Тренировка', exact: true })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Тренировка', exact: true }).click();
  await expect.poll(() => router.state.location.href).toBe('/training');
  await router.navigate({ to: '/progress/history', search: { section: 'quant' } });
  await expect.element(tabs.getByRole('link', { name: 'Прогресс' })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Прогресс' }).click();
  await expect.poll(() => router.state.location.href).toBe('/progress');
  // Другая вкладка по-прежнему открывает свой последний адрес.
  await router.navigate({ to: '/words', search: { q: 'zor' } });
  await tabs.getByRole('link', { name: 'Прогресс' }).click();
  await tabs.getByRole('link', { name: 'Слова' }).click();
  await expect.poll(() => router.state.location.href).toBe('/words?q=zor');
  await tabs.getByRole('link', { name: 'Слова' }).click();
  await expect.poll(() => router.state.location.href).toBe('/words');
});
