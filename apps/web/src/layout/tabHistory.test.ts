import { expect, test } from 'vitest';
import { TAB_ROOTS, TabHistory, tabForHref, tabForPath } from './tabHistory';

test('начальные адреса и принадлежность маршрутов', () => {
  const history = new TabHistory();
  for (const tab of Object.keys(TAB_ROOTS) as (keyof typeof TAB_ROOTS)[]) expect(history.destination(tab)).toBe(TAB_ROOTS[tab]);
  for (const path of ['/training', '/training/new', '/training/id/review/2']) expect(tabForPath(path)).toBe('train');
  expect(tabForPath('/words/word')).toBe('words');
  expect(tabForPath('/exam/session')).toBe('exam');
  expect(tabForPath('/progress/history')).toBe('progress');
  for (const path of ['/settings', '/signin', '/words-extra']) expect(tabForPath(path)).toBeUndefined();
});

test('каждая вкладка сохраняет полный адрес, профиль не переписывает её', () => {
  const history = new TabHistory();
  history.visit('/training/new?section=quant#form');
  history.visit('/words?q=word');
  history.visit('/settings');
  expect(history.active).toBe('words');
  expect(history.profileBack).toBe('/words?q=word');
  expect(history.destination('train')).toBe('/training/new?section=quant#form');
  expect(history.destination('words')).toBe('/words?q=word');
  history.visit('/training');
  expect(history.destination('train')).toBe('/training');
  expect(new TabHistory().destination('words')).toBe('/words');
});

test('разбор и жалоба, открытые из тренировки истории (?history=…), — шаг «Прогресса», а не «Тренировки» (#52)', () => {
  expect(tabForHref('/training/id/review/2?filter=all&history=all')).toBe('progress');
  expect(tabForHref('/training/id/report/2?returnTo=review&history=verbal#form')).toBe('progress');
  expect(tabForHref('/training/id/review/2?filter=all')).toBe('train');
  expect(tabForHref('/progress/history?section=quant')).toBe('progress');
  const history = new TabHistory();
  history.visit('/training/new?section=quant');
  history.visit('/progress/history/id?section=verbal');
  history.visit('/training/id/review/1?filter=all&history=verbal');
  expect(history.active).toBe('progress');
  // «Тренировка» не возвращает в разбор: иначе все выходы из него вели бы снова в историю — петля.
  expect(history.destination('train')).toBe('/training/new?section=quant');
  expect(history.destination('progress')).toBe('/training/id/review/1?filter=all&history=verbal');
});
