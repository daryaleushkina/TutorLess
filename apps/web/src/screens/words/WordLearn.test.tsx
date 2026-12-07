import { expect, it } from 'vitest';
import { apiError, fakeServer, json, renderApp, user } from '../../test/app';

const id = 'd3f00000-0000-4000-8000-000000000001';
const word = { id, lemma: 'zorble', senses: [{ definition: 'A fixture.', translation: 'Тест.' }], synonyms: [], antonyms: [], inStudy: false, known: false };
const me = { 'GET /api/me': () => json(user()) };

it('«Учить» ставит слово в изучение: запрос с экзаменом, подтверждение, карточка перечитана без кнопки', async () => {
  let inStudy = false;
  const { requests } = fakeServer({ ...me, [`GET /api/words/${id}`]: () => json({ ...word, inStudy }),
    [`POST /api/words/${id}/learn`]: () => { inStudy = true; return new Response(null, { status: 204 }); } });
  const { screen } = await renderApp({ path: `/words/${id}` });
  await screen.getByRole('button', { name: 'Учить' }).click();
  await expect.element(screen.getByText('Добавили\u00a0— слово придёт в\u00a0следующем занятии.')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Учить' })).not.toBeInTheDocument();
  const learn = requests.find((r) => r.method === 'POST' && new URL(r.url).pathname === `/api/words/${id}/learn`);
  expect(new URL(learn!.url).searchParams.get('exam')).toBe('gre');
  await expect.poll(() => requests.filter((r) => r.method === 'GET' && new URL(r.url).pathname === `/api/words/${id}`).length).toBe(2);
});

it('отмеченное «Уже знаю» говорит об этом и возвращается кнопкой; в изучении — кнопки нет', async () => {
  let current = { ...word, known: true };
  fakeServer({ ...me, [`GET /api/words/${id}`]: () => json(current) });
  const { screen, queryClient } = await renderApp({ path: `/words/${id}` });
  await expect.element(screen.getByText('Вы отметили, что знаете это слово.')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Учить' })).toBeVisible();
  current = { ...word, inStudy: true };
  await queryClient.invalidateQueries({ queryKey: ['word'] });
  await expect.element(screen.getByRole('button', { name: 'Учить' })).not.toBeInTheDocument();
  await expect.element(screen.getByText('Вы отметили, что знаете это слово.')).not.toBeInTheDocument();
});

it('отказ сервера и оборванная сеть — своя строка у кнопки, повтор доступен', async () => {
  let fail: () => Response | Promise<Response> = () => apiError(500, 'internal');
  fakeServer({ ...me, [`GET /api/words/${id}`]: () => json(word), [`POST /api/words/${id}/learn`]: () => fail() });
  const { screen } = await renderApp({ path: `/words/${id}` });
  await screen.getByRole('button', { name: 'Учить' }).click();
  await expect.element(screen.getByText('Не получилось добавить слово. Попробуйте ещё раз.')).toBeVisible();
  fail = () => Promise.reject(new TypeError('Failed to fetch'));
  await screen.getByRole('button', { name: 'Учить' }).click();
  await expect.element(screen.getByText('Нет сети\u00a0— добавить слово получится, когда она появится.')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Учить' })).toBeEnabled();
});

it('без значений «Учить» нет; 409 no_words — понятная строка вместо кнопки', async () => {
  let current: typeof word = { ...word, senses: [] };
  fakeServer({ ...me, [`GET /api/words/${id}`]: () => json(current), [`POST /api/words/${id}/learn`]: () => apiError(409, 'no_words') });
  const { screen, queryClient } = await renderApp({ path: `/words/${id}` });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'zorble' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Учить' })).not.toBeInTheDocument();
  current = word;
  await queryClient.invalidateQueries({ queryKey: ['word'] });
  await screen.getByRole('button', { name: 'Учить' }).click();
  await expect.element(screen.getByRole('status').filter({ hasText: 'Этого слова пока нет в\u00a0занятиях\u00a0— у\u00a0него ещё нет карточки.' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Учить' })).not.toBeInTheDocument();
});
