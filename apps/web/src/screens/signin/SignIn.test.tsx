import { onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, fakeServer, json, renderApp, OPTIONS, user } from '../../test/app';

const leaveTo = vi.hoisted(() => vi.fn((_url: string) => {}));
vi.mock('../../leave', () => ({ leaveTo }));
beforeEach(() => leaveTo.mockClear());

import { telegramRuntime } from '../../telegram/runtime';

const signedOut = { 'GET /api/me': () => apiError(401, 'unauthorized') };

describe('вход на сайте', () => {
  it('на сайте SDK Telegram отсутствует, как в бою', async () => {
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: '/signin' });
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(telegramRuntime()).toBeNull();
    expect(screen.getByRole('button').elements().filter((button) => /Telegram/.test(button.textContent ?? ''))).toHaveLength(0);
  });

  it('глубокая ссылка сохраняется на входе и возвращается после входа подменой', async () => {
    fakeServer({
      ...signedOut,
      'POST /api/auth/dev': () => json({ expiresAt: '2026-11-05T10:00:00Z', user: user() }),
      'GET /api/trainings/options': () => json(OPTIONS),
    });
    const { screen, router } = await renderApp({ path: '/words?source=plan#details' });
    await expect.element(screen.getByPlaceholder('Имя тестового пользователя')).toBeVisible();
    expect(router.state.location.search).toMatchObject({ returnTo: '/words?source=plan#details' });
    await screen.getByPlaceholder('Имя тестового пользователя').fill('Тест');
    await screen.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect.element(screen.getByRole('heading', { name: 'Слова', exact: true })).toBeVisible();
    expect(router.state.location.href).toBe('/words?source=plan#details');
  });

  it('без сессии — на вход: две официальные кнопки, условия и дисклеймер ETS', async () => {
    fakeServer(signedOut);
    const { screen, router } = await renderApp({ path: '/training' });
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/signin');
    expect(router.state.location.search).toEqual({});
    expect(telegramRuntime()).toBeNull();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Войти с аккаунтом Google' })).toBeVisible();
    await expect.element(screen.getByText(/registered trademarks of Educational Testing Service/)).toBeVisible();
  });

  it('вошедший с лендинга («Войти») не видит кнопок входа, пока проверяется сессия, и попадает в кабинет', async () => {
    let answer: (res: Response) => void = () => {};
    fakeServer({ 'GET /api/me': () => new Promise<Response>((resolve) => { answer = resolve; }) });
    const { screen, router } = await renderApp({ path: '/signin' });
    await expect.element(screen.getByText('Проверяем вход…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Вход с Apple' }).elements()).toHaveLength(0);
    answer(json(user()));
    await expect.poll(() => router.state.location.pathname).toBe('/training');
  });

  it('без сети вход показывает кнопки и объяснение сразу, не ждёт сессию', async () => {
    // Тот же источник сети, что у приложения (useOnline): TanStack ставит запрос сессии на паузу. Сеть вернёт setup.ts.
    onlineManager.setOnline(false);
    fakeServer({ 'GET /api/me': () => new Promise<Response>(() => {}) });
    const { screen } = await renderApp({ path: '/signin' });
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
  });

  it.each([
    ['Вход с Apple', 'Вход с Apple ещё не подключён — он появится до беты.'],
    ['Войти с аккаунтом Google', 'Вход через Google ещё не подключён — он появится до беты.'],
  ])('провайдер без аккаунта: «%s» честно говорит, что не подключён', async (button, message) => {
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: '/signin' });
    await screen.getByRole('button', { name: button }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(message);
  });

  it('вход подменой: кука от сервера, язык устройства — в запросе, дальше «Тренировка»', async () => {
    const { requests } = fakeServer({
      ...signedOut,
      'POST /api/auth/dev': () => json({ expiresAt: '2026-11-05T10:00:00Z', user: user({ name: 'Тест' }) }),
      'GET /api/trainings/options': () => json(OPTIONS),
    });
    const { screen, router } = await renderApp({ path: '/signin' });
    await screen.getByPlaceholder('Имя тестового пользователя').fill('Тест');
    await screen.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    expect(router.state.location.pathname).toBe('/training');
    const body: unknown = await requests.find((r) => r.url.endsWith('/api/auth/dev'))?.json();
    expect(body).toEqual({ name: 'Тест', transport: 'cookie', clientKind: 'web', locale: 'ru' });
  });

  it('вход подменой не прошёл — причина, экран как был', async () => {
    fakeServer({ ...signedOut, 'POST /api/auth/dev': () => apiError(404, 'not_found') });
    const { screen } = await renderApp({ path: '/signin' });
    await screen.getByPlaceholder('Имя тестового пользователя').fill('Тест');
    await screen.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Не получилось войти. Попробуйте ещё раз.');
  });

  it.each([
    ['expired', 'Вход закончился — войдите снова.'],
    ['cancelled', 'Вход отменён — можно попробовать снова.'],
    ['offline', 'Нет сети — войти получится, когда она появится.'],
    ['tooMany', 'Слишком много попыток подряд — подождите минуту.'],
  ])('причина в адресе ?reason=%s', async (reason, text) => {
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: `/signin?reason=${reason}` });
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('неизвестная причина в адресе — без сообщения', async () => {
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: '/signin?reason=<script>' });
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(screen.getByRole('alert').elements()).toHaveLength(0);
  });

  it('уже вошёл — с экрана входа сразу на «Тренировка»', async () => {
    fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS) });
    const { screen, router } = await renderApp({ path: '/signin' });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    expect(router.state.location.pathname).toBe('/training');
  });

  it('язык аккаунта запоминается: после выхода вход — на нём, а не на языке браузера', async () => {
    fakeServer({
      'GET /api/me': () => json(user({ locale: 'en' })),
      'GET /api/trainings/options': () => json(OPTIONS),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    const { screen } = await renderApp({ path: '/settings' });
    await screen.getByRole('button', { name: 'Sign out' }).click();
    await expect.element(screen.getByRole('button', { name: 'Sign in with Apple' })).toBeVisible();
  });
});

describe('вход через провайдера', () => {
  it.each([
    ['Вход с Apple', 'APPLE', 'apple-services-id', null],
    ['Войти с аккаунтом Google', 'GOOGLE', 'google-client', 'openid profile'],
  ])('«%s» уводит на страницу провайдера с PKCE и адресом возврата', async (button, env, clientId, scope) => {
    vi.stubEnv(`VITE_OIDC_${env}_AUTHORIZATION_ENDPOINT`, 'https://oauth.example/authorize');
    vi.stubEnv(`VITE_OIDC_${env}_CLIENT_ID`, clientId);
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: '/signin' });
    await screen.getByRole('button', { name: button }).click();
    await expect.poll(() => leaveTo.mock.calls.length).toBe(1);
    const url = new URL(String(leaveTo.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe('https://oauth.example/authorize');
    expect(url.searchParams.get('client_id')).toBe(clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(`${location.origin}/auth/callback`);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe(scope);
    expect(sessionStorage.getItem('greprep.signIn')).toContain(url.searchParams.get('state'));
    // Пока уходим — кнопки заняты: второй уход не начнётся.
    await expect.element(screen.getByRole('button', { name: button })).toBeDisabled();
  });

  it('вернулись «назад» со страницы провайдера (страница из кэша браузера) — кнопки снова доступны', async () => {
    vi.stubEnv('VITE_OIDC_APPLE_AUTHORIZATION_ENDPOINT', 'https://oauth.example/authorize');
    vi.stubEnv('VITE_OIDC_APPLE_CLIENT_ID', 'apple-services-id');
    fakeServer(signedOut);
    const { screen } = await renderApp({ path: '/signin' });
    await screen.getByRole('button', { name: 'Вход с Apple' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeDisabled();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeEnabled();
  });
});
