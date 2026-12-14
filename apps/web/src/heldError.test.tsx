import { ApiError } from '@greprep/api-client';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { isRetrying, useHeldError } from './heldError';
import { isOffline } from './offline';

// #110: отказ без данных — до ответа перезапроса. Экраны поверх этого проверяют свои тесты (история, главная); здесь —
// правила самого хука на настоящем QueryClient.
function Probe({ id, fn }: { id: string; fn: () => Promise<string> }) {
  const query = useHeldError(useQuery({ queryKey: ['probe', id], queryFn: fn, retry: false }));
  const error = query.error instanceof Error ? query.error.message : '-';
  return <p>{`${query.status} ${error} ${isRetrying(query) ? 'retrying' : 'idle'} ${isOffline(true, query) ? 'offline' : 'online'} ${query.fetchStatus}`}</p>;
}

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function mount(fn: () => Promise<string>, id = 'a') {
  const client = new QueryClient();
  const app = await render(<QueryClientProvider client={client}><Probe id={id} fn={fn} /></QueryClientProvider>);
  return { client, rerender: (next: string, nextFn: () => Promise<string>) =>
    app.rerender(<QueryClientProvider client={client}><Probe id={next} fn={nextFn} /></QueryClientProvider>) };
}

afterEach(() => { onlineManager.setOnline(true); });

test('перезапрос после отказа — тот же отказ, «идёт снова», не pending; ответ — данные', async () => {
  let reply = (): Promise<string> => Promise.reject(new Error('boom'));
  const { client } = await mount(() => reply());
  await expect.element(page.getByText('error boom idle online idle')).toBeVisible();
  const next = deferred();
  reply = () => next.promise;
  void client.refetchQueries({ queryKey: ['probe'] });
  await expect.element(page.getByText('error boom retrying online fetching')).toBeVisible();
  next.resolve('ok');
  await expect.element(page.getByText('success - idle online idle')).toBeVisible();
});

test('снова отказ — новый отказ, перезапрос закончен', async () => {
  let reply = (): Promise<string> => Promise.reject(new Error('first'));
  const { client } = await mount(() => reply());
  await expect.element(page.getByText('error first idle online idle')).toBeVisible();
  reply = () => Promise.reject(new Error('second'));
  await client.refetchQueries({ queryKey: ['probe'] });
  await expect.element(page.getByText('error second idle online idle')).toBeVisible();
});

test('сетевой отказ на время перезапроса остаётся «Нет сети»', async () => {
  let reply = (): Promise<string> => Promise.reject(new ApiError('network', { message: 'GET /probe: network error' }));
  const { client } = await mount(() => reply());
  await expect.element(page.getByText('error GET /probe: network error idle offline idle')).toBeVisible();
  reply = () => deferred().promise;
  void client.refetchQueries({ queryKey: ['probe'] });
  await expect.element(page.getByText('error GET /probe: network error retrying offline fetching')).toBeVisible();
});

test('без сети перезапрос на паузе — отказ на месте, но не «идёт снова»', async () => {
  const { client } = await mount(() => Promise.reject(new Error('boom')));
  await expect.element(page.getByText('error boom idle online idle')).toBeVisible();
  onlineManager.setOnline(false);
  void client.refetchQueries({ queryKey: ['probe'] });
  // На паузе «Нет сети» и так видно по fetchStatus — offline; отказ на месте, кнопка — прежняя.
  await expect.element(page.getByText('error boom idle offline paused')).toBeVisible();
});

test('другой ключ чужой отказ не наследует: его загрузка — pending', async () => {
  const { rerender } = await mount(() => Promise.reject(new Error('boom')));
  await expect.element(page.getByText('error boom idle online idle')).toBeVisible();
  await rerender('b', () => deferred().promise);
  await expect.element(page.getByText('pending - idle online fetching')).toBeVisible();
});
