import { ApiError } from '@greprep/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { dictionaries } from '../i18n/dict';
import { ESSAY_KEY, essayErrorText, essayResponses, uncertainFailure } from './hooks';

const t = dictionaries.ru;
const server = (code: string) => new ApiError('server', { status: 400, code, message: code });

it('отказ — текст по коду; без кода и не ApiError — общий; сеть — свой текст экрана', () => {
  expect(essayErrorText(server('essay_too_short'), t, 'ru', undefined)).toBe(t.essay.errors.tooShort);
  expect(essayErrorText(server('essay_limit_reached'), t, 'ru', '2027-01-14T09:00:00Z')).toMatch(/новые будут 14 января$/);
  expect(essayErrorText(server('essay_limit_reached'), t, 'ru', undefined)).toBe('Оценки на этот месяц закончились');
  expect(essayErrorText(server('no_essay_topics'), t, 'ru', undefined)).toBe('Темы скоро появятся');
  expect(essayErrorText(server('essay_evaluations_busy'), t, 'ru', undefined)).toBe(t.essay.errors.busy);
  expect(essayErrorText(new Error('boom'), t, 'ru', undefined)).toBe(t.essay.errors.other);
  expect(essayErrorText(new ApiError('network', { message: 'offline' }), t, 'ru', undefined, { offline: 'offline', other: 'other' })).toBe('offline');
  expect(essayErrorText(server('unknown'), t, 'ru', undefined, { offline: 'offline', other: 'other' })).toBe('other');
});

it('после каких отказов оценка, может быть, идёт: сеть, ответ не по договору, сбой сервера, «уже идёт»', () => {
  const status = (code: string, n: number) => new ApiError('server', { status: n, code, message: code });
  expect(uncertainFailure(new Error('boom'))).toBe(true);
  expect(uncertainFailure(new ApiError('network', { message: 'offline' }))).toBe(true);
  expect(uncertainFailure(new ApiError('contract', { status: 200, message: 'bad body' }))).toBe(true);
  expect(uncertainFailure(status('essay_evaluation_pending', 409))).toBe(true);
  // Две оценки других эссе (#80) — окончательный отказ: эту оценку сервер не начинал, ждать её нечего.
  expect(uncertainFailure(status('essay_evaluations_busy', 409))).toBe(false);
  expect(uncertainFailure(status('internal', 500))).toBe(true);
  expect(uncertainFailure(status('essay_scoring_failed', 502))).toBe(false);
  expect(uncertainFailure(status('essay_scoring_unavailable', 503))).toBe(false);
  expect(uncertainFailure(status('essay_limit_reached', 403))).toBe(false);
  expect(uncertainFailure(status('essay_too_short', 422))).toBe(false);
});

it('ответы эссе в кэше считаются по одному, даже пришедшие в одну миллисекунду; эссе нет в кэше — ноль (#143)', () => {
  const client = new QueryClient();
  expect(essayResponses(client, 'owner', 'essay')).toBe(0);
  client.setQueryData([ESSAY_KEY, 'owner', 'essay'], { revision: 4 }, { updatedAt: 1000 });
  client.setQueryData([ESSAY_KEY, 'owner', 'essay'], { revision: 4 }, { updatedAt: 1000 });
  expect(essayResponses(client, 'owner', 'essay')).toBe(2);
  expect(essayResponses(client, 'owner', 'other')).toBe(0);
});
