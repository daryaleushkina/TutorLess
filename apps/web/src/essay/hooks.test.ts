import { ApiError } from '@greprep/api-client';
import { expect, it } from 'vitest';
import { dictionaries } from '../i18n/dict';
import { essayErrorText } from './hooks';

const t = dictionaries.ru;
const server = (code: string) => new ApiError('server', { status: 400, code, message: code });

it('отказ — текст по коду; без кода и не ApiError — общий; сеть — свой текст экрана', () => {
  expect(essayErrorText(server('essay_too_short'), t, 'ru', undefined)).toBe(t.essay.errors.tooShort);
  expect(essayErrorText(server('essay_limit_reached'), t, 'ru', '2027-01-14T09:00:00Z')).toMatch(/новые будут 14 января$/);
  expect(essayErrorText(server('essay_limit_reached'), t, 'ru', undefined)).toBe('Оценки на этот месяц закончились');
  expect(essayErrorText(server('no_essay_topics'), t, 'ru', undefined)).toBe('Темы скоро появятся');
  expect(essayErrorText(new Error('boom'), t, 'ru', undefined)).toBe(t.essay.errors.other);
  expect(essayErrorText(new ApiError('network', { message: 'offline' }), t, 'ru', undefined, { offline: 'offline', other: 'other' })).toBe('offline');
  expect(essayErrorText(server('unknown'), t, 'ru', undefined, { offline: 'offline', other: 'other' })).toBe('other');
});
