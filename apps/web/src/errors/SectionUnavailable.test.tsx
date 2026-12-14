import { describe, expect, it, vi } from 'vitest';
import { fakeServer, json, renderApp, OPTIONS, user } from '../test/app';
import { retryableModule, ScreenChunkError, screenChunk, SectionLoadError } from '../sections';
import { SectionUnavailable } from './SectionUnavailable';

const state = vi.hoisted(() => ({ unavailable: true, held: undefined as Promise<void> | undefined }));
vi.mock('../sections', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sections')>();
  return { ...actual, loadSections: async () => {
    if (state.unavailable) throw new actual.SectionLoadError(new TypeError('Failed to fetch dynamically imported module'));
    await state.held;
    return actual.loadSections();
  } };
});

describe('недоступный пакет разделов', () => {
  it('«Нет сети» оставляет вкладки и кэш; повтор догружает пакет', async () => {
    const { requests } = fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS),
      'GET /api/progress': () => json({ sections: [], types: [], weakTopic: null }) });
    const { screen, router, queryClient } = await renderApp({ path: '/training' });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    await screen.getByRole('link', { name: 'Прогресс', exact: true }).click();
    await expect.element(screen.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
    expect(router.state.location.pathname).toBe('/progress');
    expect(queryClient.getQueryData(['training-options', user().id, 'gre'])).toEqual(OPTIONS);
    expect(requests.some((request) => request.url.endsWith('/api/client-errors'))).toBe(false);
    // Повтор доступен даже до появления сети; не меняет документ и не теряет живое приложение.
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
    state.unavailable = false;
    window.dispatchEvent(new Event('online'));
    // #110: пока пакет грузится заново, «Нет сети» на месте, а та же кнопка — «Загружаем…».
    let release = () => {};
    state.held = new Promise<void>((resolve) => { release = resolve; });
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('button', { name: 'Загружаем…', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect.element(screen.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
    release();
    await expect.element(screen.getByText('После первой тренировки здесь появятся точность по разделам, слабые темы и календарь занятий.')).toBeVisible();
    await screen.getByRole('link', { name: 'Тренировка', exact: true }).click();
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
  });
});

describe('недоступный кусок экрана', () => {
  // Обзор 10.12.2026: отказ загрузки куска экрана — «Нет сети» с повтором, а не экран падения с перезагрузкой.
  it('отказ загрузки — SectionLoadError, повтор идёт новым адресом, успех общий', async () => {
    const missing = retryableModule<unknown>(new URL('./__missing-module__.js', import.meta.url).href);
    const first = missing();
    await expect(first).rejects.toBeInstanceOf(SectionLoadError);
    const second = missing();
    expect(second).not.toBe(first);
    await expect(second).rejects.toBeInstanceOf(SectionLoadError);
    const present = retryableModule<typeof import('../homePath')>(new URL('../homePath.ts', import.meta.url).href);
    const loaded = present();
    expect(present()).toBe(loaded);
    expect((await loaded).HOME_PATH).toBe('/training');
  });

  it('отказ загрузки куска экрана — ScreenChunkError, то есть ошибка пакета, а не падение экрана', async () => {
    const failure = new TypeError('Failed to fetch dynamically imported module');
    const error = await screenChunk(() => Promise.reject(failure)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ScreenChunkError);
    expect(error).toBeInstanceOf(SectionLoadError);
    expect((error as Error).cause).toBe(failure);
    await expect(screenChunk(() => Promise.resolve(7))).resolves.toBe(7);
  });

  it('у каждого маршрута с куском экрана — «Нет сети», а не экран падения', async () => {
    fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS) });
    const { router } = await renderApp({ path: '/training' });
    const lazy = Object.values(router.routesById).filter((route) => route.lazyFn);
    expect(lazy.length).toBeGreaterThanOrEqual(15);
    for (const route of lazy) expect(route.options.errorComponent, route.id).toBe(SectionUnavailable);
  });
});
