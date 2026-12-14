import { ApiError } from '@greprep/api-client';
import { keepPreviousData, onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { isRetrying, isRetryingAll, useHeldError } from './heldError';
import { isOffline } from './offline';

// #110: отказ без данных — до ответа перезапроса. Экраны поверх этого проверяют свои тесты (история, главная); здесь —
// правила самого хука на настоящем QueryClient.
function Probe({ id, fn, retry = false }: { id: string; fn: () => Promise<string>; retry?: boolean }) {
  // Как у истории и слов: смена ключа показывает прежние данные, пока не пришли свои (keepPreviousData).
  const query = useHeldError(useQuery({ queryKey: ['probe', id], queryFn: fn, placeholderData: keepPreviousData,
    retry: retry ? 1 : false, retryDelay: 60_000 }));
  const error = query.error instanceof Error ? query.error.message : '-';
  return <p>{`${query.status} ${error} ${isRetrying(query) ? 'retrying' : 'idle'} ${isOffline(true, query) ? 'offline' : 'online'} ${query.fetchStatus}`}</p>;
}

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function mount(fn: () => Promise<string>, id = 'a', retry = false) {
  const client = new QueryClient();
  const app = await render(<QueryClientProvider client={client}><Probe id={id} fn={fn} retry={retry} /></QueryClientProvider>);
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

test('повтор после отказа нового ключа — отказ, а не данные прежнего ключа (placeholderData)', async () => {
  const { client, rerender } = await mount(() => Promise.resolve('first'));
  await expect.element(page.getByText('success - idle online idle')).toBeVisible();
  await rerender('b', () => Promise.reject(new Error('boom')));
  await expect.element(page.getByText('error boom idle online idle')).toBeVisible();
  const next = deferred();
  await rerender('b', () => next.promise);
  void client.refetchQueries({ queryKey: ['probe', 'b'] });
  await expect.element(page.getByText('error boom retrying online fetching')).toBeVisible();
  next.resolve('second');
  await expect.element(page.getByText('success - idle online idle')).toBeVisible();
});

test('автоматический повтор после сетевого сбоя — уже «идёт снова», хотя отказа ещё нет', async () => {
  const { client } = await mount(() => Promise.reject(new ApiError('network', { message: 'GET /probe: network error' })), 'a', true);
  // Первая попытка не дошла, вторая ждёт своей задержки: «Нет сети» уже видно, а запрос ещё в работе.
  await expect.element(page.getByText('pending - retrying offline fetching')).toBeVisible();
  client.clear();
});

test('без данных ждал сети на паузе — сеть вернулась: «Нет сети» и «идёт снова» до ответа, не pending', async () => {
  onlineManager.setOnline(false);
  const next = deferred();
  await mount(() => next.promise);
  await expect.element(page.getByText('pending - idle offline paused')).toBeVisible();
  onlineManager.setOnline(true);
  await expect.element(page.getByText('error request resumed after waiting for the network retrying offline fetching')).toBeVisible();
  next.resolve('ok');
  await expect.element(page.getByText('success - idle online idle')).toBeVisible();
});

test('одна кнопка на несколько запросов занята, только пока идут все, кого она повторила бы', () => {
  const failed = { isError: true, failureReason: null, fetchStatus: 'idle' as const, data: undefined };
  const retrying = { isError: true, failureReason: null, fetchStatus: 'fetching' as const, data: undefined };
  const autoRetry = { isError: false, failureReason: new Error('network'), fetchStatus: 'fetching' as const, data: undefined };
  const loaded = { isError: false, failureReason: null, fetchStatus: 'idle' as const, data: 'ok' };
  const firstLoad = { isError: false, failureReason: null, fetchStatus: 'fetching' as const, data: undefined };
  expect(isRetryingAll([failed, autoRetry])).toBe(false);
  expect(isRetryingAll([retrying, autoRetry, loaded])).toBe(true);
  expect(isRetryingAll([retrying, firstLoad])).toBe(true);
  expect(isRetryingAll([firstLoad, loaded])).toBe(false);
  expect(isRetryingAll([loaded])).toBe(false);
  expect(isRetrying(autoRetry)).toBe(true);
});
