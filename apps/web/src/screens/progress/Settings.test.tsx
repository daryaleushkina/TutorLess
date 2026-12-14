import { onlineManager } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { essayDrafts } from '../../essay/drafts';
import { apiError, clickRecovering, fakeServer, json, OPTIONS, renderApp, user, type Handler } from '../../test/app';
import { essay, ESSAY_ID, essayServer } from '../../test/essay';
import { givenAnswer, trainingSession } from '../../test/training';
import { storedTraining } from '../../training/model';
import { trainingRepository } from '../../training/repository';

const signedIn = { 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS) };
const launch = { initDataRaw: 'query_id=1&hash=x', languageCode: 'ru' };

describe('настройки', () => {
  it('сайт: «Выйти» — сессия удалена на сервере, дальше вход; версия сборки видна', async () => {
    const { requests } = fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }) });
    const { screen, router } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    // Ключ повтора старта, оставшийся после обрыва (startIntents.ts), уходит вместе с человеком.
    const intent = `greprep.start-intent.${'a'.repeat(64)}`;
    localStorage.setItem(intent, JSON.stringify({ owner: user().id, key: '00000000-0000-4000-8000-0000000000aa', at: Date.now() }));
    await screen.getByRole('button', { name: 'Выйти' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/signin');
    expect(localStorage.getItem(intent)).toBeNull();
    expect(router.state.location.search).toEqual({});
    expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/api/auth/logout'))).toBe(true);
  });

  it('после намеренного выхода следующий человек попадает на «Тренировка»', async () => {
    fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      'POST /api/auth/dev': () => json({ expiresAt: '2026-11-05T10:00:00Z', user: user({ name: 'Новый' }) }) });
    const { screen, router } = await renderApp({ path: '/settings' });
    await screen.getByRole('button', { name: 'Выйти' }).click();
    await expect.element(screen.getByPlaceholder('Имя тестового пользователя')).toBeVisible();
    expect(router.state.location.search).toEqual({});
    await screen.getByPlaceholder('Имя тестового пользователя').fill('Новый');
    await screen.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    expect(router.state.location.pathname).toBe('/training');
  });

  it('сессия уже кончилась (вышли в другой вкладке) — «Выйти» всё равно выходит и стирает данные', async () => {
    const { requests } = fakeServer({ ...signedIn, 'POST /api/auth/logout': () => apiError(401, 'unauthorized') });
    // Сначала «Тренировка»: план человека оказывается в кэше, потом — настройки.
    const { screen, router, queryClient } = await renderApp({ path: '/training' });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    expect(queryClient.getQueryData(['training-options', user().id, 'gre'])).toBeDefined();
    await router.navigate({ to: '/settings' });
    await screen.getByRole('button', { name: 'Выйти' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/signin');
    expect(queryClient.getQueryData(['training-options', user().id, 'gre'])).toBeUndefined();
    expect(requests.some((r) => r.url.endsWith('/api/auth/logout'))).toBe(true);
  });

  it.each([
    [() => apiError(500, 'internal'), 'Не получилось выйти. Попробуйте ещё раз.'],
    [
      () => {
        throw new TypeError('Failed to fetch');
      },
      'Нет сети — выйти получится, когда она появится.',
    ],
  ])('выйти не вышло — экран как был и причина', async (logout, text) => {
    fakeServer({ ...signedIn, 'POST /api/auth/logout': logout });
    const { screen, router } = await renderApp({ path: '/settings' });
    await screen.getByRole('button', { name: 'Выйти' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
    expect(router.state.location.pathname).toBe('/settings');
    await expect.element(screen.getByRole('button', { name: 'Выйти' })).toBeEnabled();
  });

  /** Видимая строка «Отправляем…» под списком (aria-hidden: читалке её говорит постоянная область status). */
  const sendingShown = () => [...document.querySelectorAll('p[aria-hidden="true"]')].some((p) => p.textContent === 'Отправляем…');
  /** Ответ тренировки на устройстве, которого сервер ещё не получил; фоновая очередь не шлёт его сама до нажатия. */
  const unsentAnswer = async () => {
    vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
    await trainingRepository.whenReady();
    const owner = (await trainingRepository.store.currentOwner())!;
    await trainingRepository.store.put(owner, { ...storedTraining(trainingSession(), Date.now()), answers: { 0: givenAnswer() }, unsent: [0] });
  };
  const answersPath = `/api/trainings/${trainingSession().id}/answers`;

  it('сайт: «Выйти» сначала отправляет то, чего сервер ещё не получил, и выходит без вопроса (решение Даши 10.12.2026)', async () => {
    const { requests } = fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      [`POST ${answersPath}`]: () => new Response(null, { status: 204 }) });
    const { screen } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    await screen.getByRole('button', { name: 'Выйти' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    const order = requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
    expect(order.indexOf(`POST ${answersPath}`)).toBeGreaterThan(-1);
    expect(order.indexOf(`POST ${answersPath}`)).toBeLessThan(order.indexOf('POST /api/auth/logout'));
  });

  /** Экран настроек с ответом (сервер отвечает 503) и черновиком эссе (до эссе сеть не доходит) на устройстве. */
  const stuck = async (handlers: Record<string, Handler> = {}) => {
    const server = fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }), [`POST ${answersPath}`]: () => apiError(503, 'unavailable'),
      [`GET /api/essays/${ESSAY_ID}`]: () => { throw new TypeError('connection reset'); }, ...handlers });
    const app = await renderApp({ path: '/settings' });
    await expect.element(app.screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    essayDrafts.save(user().id, ESSAY_ID, { body: 'Typed offline and never sent.', savedAt: new Date().toISOString(), sent: false });
    const signOut = app.screen.getByRole('button', { name: 'Выйти', exact: true });
    await signOut.click();
    const dialog = app.screen.getByRole('alertdialog', { name: 'Не всё отправлено' });
    await expect.element(dialog).toBeVisible();
    return { ...app, ...server, signOut, dialog };
  };

  it('сайт: не ушло и перед выходом — окно с перечнем; «Отмена» оставляет всё и возвращает фокус на «Выйти» (решение Даши 11.12.2026)', async () => {
    const { screen, router, requests, signOut, dialog } = await stuck();
    await expect.element(dialog).toHaveAccessibleDescription('1 ответ и черновик эссе ещё не дошли до сервера. Сохраним на этом устройстве и отправим, когда вы снова войдёте. На чужом компьютере лучше удалить.');
    // Первым в фокусе — «Выйти и сохранить»: оно ничего не теряет, а «Выйти и удалить» стоит ниже (решение Даши 14.12.2026:
    // на отмену фокус уходит, только если первое действие само стирает данные). Отмена — последней (Apple HIG).
    await expect.element(dialog.getByRole('button', { name: 'Выйти и сохранить' })).toHaveFocus();
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
    await expect.element(signOut).toHaveFocus();
    expect(router.state.location.pathname).toBe('/settings');
    expect(requests.some((r) => r.url.endsWith('/api/auth/logout'))).toBe(false);
    expect((await trainingRepository.unsent()).answers).toBe(1);
  });

  it('сайт: «Выйти и удалить» — выход, на устройстве ничего не остаётся', async () => {
    const { screen, requests, dialog } = await stuck();
    await dialog.getByRole('button', { name: 'Выйти и удалить' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/api/auth/logout'))).toBe(true);
    await expect.poll(async () => trainingRepository.store.currentOwner()).toBeUndefined();
    expect(essayDrafts.unsent(user().id)).toEqual([]);
  });

  it('сайт: «Выйти и сохранить» — неотправленное ждёт на устройстве и уходит, когда тот же человек снова вошёл', async () => {
    let up = false;
    const sent: string[] = [];
    const essays = essayServer(essay({ body: 'Start.' }));
    const { screen, dialog } = await stuck({
      [`POST ${answersPath}`]: () => { if (!up) return apiError(503, 'unavailable'); sent.push('answer'); return new Response(null, { status: 204 }); },
      [`GET /api/essays/${ESSAY_ID}`]: (request) => { if (!up) throw new TypeError('connection reset'); return essays.handlers[`GET /api/essays/${ESSAY_ID}`]!(request); },
      [`PUT /api/essays/${ESSAY_ID}/body`]: essays.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!,
      'POST /api/auth/dev': () => json({ expiresAt: '2026-11-05T10:00:00Z', user: user() }) });
    await dialog.getByRole('button', { name: 'Выйти и сохранить' }).click();
    await expect.element(screen.getByPlaceholder('Имя тестового пользователя')).toBeVisible();
    // Сессии нет: сохранённое скрыто пометкой выхода до входа того же человека; черновик эссе — за ним же.
    await expect.poll(() => trainingRepository.store.currentOwner()).toBeUndefined();
    expect(essayDrafts.unsent(user().id)).toHaveLength(1);
    up = true;
    vi.mocked(trainingRepository.requestSync).mockRestore();
    await screen.getByPlaceholder('Имя тестового пользователя').fill(user().name);
    await screen.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect.poll(() => sent).toEqual(['answer']);
    await expect.poll(async () => (await trainingRepository.unsent()).answers).toBe(0);
    // Черновик эссе — тоже: вход досылает его без экрана эссе (essay/hooks.ts, essayDraftSession).
    await expect.poll(() => essays.current().body).toBe('Typed offline and never sent.');
    expect(essayDrafts.unsent(user().id)).toEqual([]);
  });

  it('сайт: без сети «Выйти» сразу говорит, что выйти не получится, — без окна о неотправленном', async () => {
    const { requests } = fakeServer({ ...signedIn });
    const { screen } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    onlineManager.setOnline(false);
    const signOut = screen.getByRole('button', { name: 'Выйти', exact: true });
    await signOut.click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Нет сети — выйти получится, когда она появится.');
    expect(screen.getByRole('alertdialog').query()).toBeNull();
    // Повторное нажатие — новый элемент с role="alert": тот же текст в прежнем читалка второй раз не произнесёт.
    const first = screen.getByRole('alert').element();
    await signOut.click();
    await expect.poll(() => screen.getByRole('alert').element()).not.toBe(first);
    expect(requests.some((r) => r.url.endsWith('/api/auth/logout') || r.url.endsWith('/answers'))).toBe(false);
    onlineManager.setOnline(true);
  });

  it('сайт: ушли с настроек, пока уходило неотправленное, — выход не случается на другом экране', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { requests } = fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      [`POST ${answersPath}`]: async () => { await held; return new Response(null, { status: 204 }); } });
    const { screen, router } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    await screen.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect.poll(sendingShown).toBe(true);
    await router.navigate({ to: '/training' });
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
    await expect.poll(async () => (await trainingRepository.unsent()).answers).toBe(0);
    expect(requests.some((r) => r.url.endsWith('/api/auth/logout'))).toBe(false);
  });

  it('сайт: пока уходит неотправленное — «Отправляем…» на экране и читалке, кнопка занята, фокус на ней', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      [`POST ${answersPath}`]: async () => { await held; return new Response(null, { status: 204 }); } });
    const { screen } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    const signOut = screen.getByRole('button', { name: 'Выйти', exact: true });
    await signOut.click();
    await expect.element(screen.getByRole('status')).toHaveTextContent('Отправляем…');
    await expect.poll(sendingShown).toBe(true);
    await expect.element(signOut).toHaveFocus();
    await expect.element(signOut).toHaveAttribute('aria-disabled', 'true');
    release();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
  });

  it('сайт: неотправленное не посчиталось (IndexedDB не читается) — то же окно «Не удалось проверить…»; «сохранить» не стирает (решение Даши 11.12.2026)', async () => {
    fakeServer({ ...signedIn, 'POST /api/auth/logout': () => new Response(null, { status: 204 }), [`POST ${answersPath}`]: () => apiError(503, 'unavailable') });
    const { screen } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByText(/^Версия /)).toBeVisible();
    await unsentAnswer();
    vi.spyOn(trainingRepository, 'unsent').mockRejectedValueOnce(new DOMException('connection lost', 'UnknownError'));
    await screen.getByRole('button', { name: 'Выйти', exact: true }).click();
    const dialog = screen.getByRole('alertdialog', { name: 'Не удалось проверить, всё ли отправлено' });
    await expect.element(dialog).toHaveAccessibleDescription('Сохраним на этом устройстве и отправим, когда вы снова войдёте. На чужом компьютере лучше удалить.');
    await dialog.getByRole('button', { name: 'Выйти и сохранить' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
    // Сохранено за тем же человеком: его вход видит ответ.
    await expect.poll(() => trainingRepository.store.currentOwner()).toBeUndefined();
    const owner = await trainingRepository.store.signIn(user().id);
    expect((await trainingRepository.store.list(owner)).map((t) => t.unsent)).toEqual([[0]]);
  });

  it('«Выйти на других устройствах»: успех объявляется постоянной областью и виден', async () => {
    const { requests } = fakeServer({ ...signedIn, 'POST /api/auth/logout-others': () => new Response(null, { status: 204 }) });
    const { screen } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByRole('status')).toBeInTheDocument();
    await screen.getByRole('button', { name: 'Выйти на других устройствах' }).click();
    await expect.element(screen.getByRole('status')).toHaveTextContent('Вы вышли на всех других устройствах.');
    expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/api/auth/logout-others'))).toBe(true);
  });

  it('мини-апп: «Выйти на других устройствах» при погасшей сессии — ошибка, а не тишина', async () => {
    fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 't', expiresAt: '2026-11-05T10:00:00Z', user: user() }),
      'GET /api/trainings/options': () => json(OPTIONS),
      'POST /api/auth/logout-others': () => apiError(401, 'unauthorized') });
    const { screen } = await renderApp({ path: '/tg/settings', shell: 'telegram', launch });
    await screen.getByRole('button', { name: 'Выйти на других устройствах' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Не получилось выйти. Попробуйте ещё раз.');
  });

  it('мини-апп: выхода нет — вход здесь сам Telegram', async () => {
    fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 't', expiresAt: '2026-11-05T10:00:00Z', user: user() }) });
    const { screen } = await renderApp({ path: '/tg/settings', shell: 'telegram', launch });
    await expect.element(screen.getByRole('heading', { name: 'Профиль' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Выйти' }).elements()).toHaveLength(0);
  });
});

describe('мини-апп: вход по initData', () => {
  it('initData протухла — «Откройте мини-апп заново» и «Закрыть», а не «Попробовать снова» по кругу', async () => {
    fakeServer({ 'POST /api/auth/telegram-mini-app': () => apiError(401, 'init_data_expired') });
    const { screen } = await renderApp({ path: '/tg/settings', shell: 'telegram', launch });
    await expect.element(screen.getByText('Откройте мини-апп заново')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Закрыть' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Попробовать снова' }).elements()).toHaveLength(0);
  });

  it('initData уходит на сервер, токен — в заголовке следующих запросов', async () => {
    const { requests } = fakeServer({
      'POST /api/auth/telegram-mini-app': () => json({ token: 'tok-1', expiresAt: '2026-11-05T10:00:00Z', user: user() }),
      'GET /api/trainings/options': () => json(OPTIONS),
    });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    const signIn: unknown = await requests.find((r) => r.url.endsWith('/api/auth/telegram-mini-app'))?.json();
    expect(signIn).toEqual({ initData: 'query_id=1&hash=x' });
    expect(requests.find((r) => new URL(r.url).pathname === '/api/trainings/options')?.headers.get('Authorization')).toBe('Bearer tok-1');
  });

  it('initData не прошла подпись (чужой токен бота) — прежний экран «Не получилось войти», а не «откройте заново»', async () => {
    fakeServer({ 'POST /api/auth/telegram-mini-app': () => apiError(401, 'invalid_init_data') });
    const { screen } = await renderApp({ path: '/tg/settings', shell: 'telegram', launch });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось войти' })).toBeVisible();
    expect(screen.getByText('Откройте мини-апп заново').elements()).toHaveLength(0);
  });

  // Просроченная initData — экран «Откройте заново» (тест выше): повтор с той же initData не поможет. Повтор — для сбоя.
  it('сбой сервера при входе — «Не получилось войти» и «Попробовать снова»', async () => {
    let reject = true;
    fakeServer({
      'POST /api/auth/telegram-mini-app': () => (reject ? apiError(500, 'internal') : json({ token: 't', expiresAt: '2026-11-05T10:00:00Z', user: user() })),
      'GET /api/trainings/options': () => json(OPTIONS),
    });
    const { screen, queryClient } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось войти' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { reject = false; });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
  });

  it('сессия кончилась посреди работы — мини-апп входит заново сам', async () => {
    let optionsCalls = 0;
    let signIns = 0;
    fakeServer({
      'POST /api/auth/telegram-mini-app': () => {
        signIns++;
        return json({ token: `tok-${signIns}`, expiresAt: '2026-11-05T10:00:00Z', user: user() });
      },
      'GET /api/trainings/options': () => (++optionsCalls === 1 ? apiError(401, 'unauthorized') : json(OPTIONS)),
    });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
    expect(signIns).toBe(2);
  });

  it('вход заново не удался — упавшие запросы не перечитываются без токена, экран говорит, что не вошли', async () => {
    let signIns = 0;
    let optionsCalls = 0;
    fakeServer({
      'POST /api/auth/telegram-mini-app': () =>
        ++signIns === 1 ? json({ token: 'tok-1', expiresAt: '2026-11-05T10:00:00Z', user: user() }) : apiError(401, 'init_data_expired'),
      'GET /api/trainings/options': () => {
        optionsCalls++;
        return apiError(401, 'unauthorized');
      },
    });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByRole('heading', { name: 'Откройте мини-апп заново' })).toBeVisible();
    expect(signIns).toBe(2);
    expect(optionsCalls).toBe(1);
  });

  it('язык Telegram — английский: пока идёт вход, экран загрузки по-английски; дальше — язык аккаунта', async () => {
    let finishSignIn: () => void = () => {};
    const signedInLater = new Promise<void>((r) => (finishSignIn = r));
    fakeServer({
      'POST /api/auth/telegram-mini-app': async () => {
        await signedInLater;
        return json({ token: 't', expiresAt: '2026-11-05T10:00:00Z', user: user({ locale: 'ru' }) });
      },
      'GET /api/trainings/options': () => json(OPTIONS),
    });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch: { ...launch, languageCode: 'en' } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Practice' })).toBeVisible();
    await expect.element(screen.getByText('Loading practice')).toBeInTheDocument();
    finishSignIn();
    // Аккаунт — русский: после входа интерфейс на языке аккаунта.
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
  });

  it.each([
    [() => apiError(429, 'too_many_requests'), 'Слишком много попыток подряд — подождите минуту.'],
    [
      () => {
        throw new TypeError('Failed to fetch');
      },
      'Нет сети — войти получится, когда она появится.',
    ],
  ])('вход мини-аппа не прошёл — причина на экране', async (reply, text) => {
    fakeServer({ 'POST /api/auth/telegram-mini-app': reply });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByText(text)).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Попробовать снова' })).toBeVisible();
  });

  it('ответ входа без токена — ошибка договора: «Не получилось войти» и отчёт', async () => {
    const { requests } = fakeServer({
      'POST /api/auth/telegram-mini-app': () => json({ expiresAt: '2026-11-05T10:00:00Z', user: user() }),
      'POST /api/client-errors': () => new Response(null, { status: 204 }),
    });
    const { screen } = await renderApp({ path: '/tg/', shell: 'telegram', launch });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось войти' })).toBeVisible();
    await expect.poll(() => requests.some((r) => r.url.endsWith('/api/client-errors'))).toBe(true);
  });
});
