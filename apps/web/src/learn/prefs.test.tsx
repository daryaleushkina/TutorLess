// Настоящий браузер (dom): localStorage и Storage — те, что у человека.
import { afterEach, expect, it, vi } from 'vitest';
import { readPref, writePref } from './prefs';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); writePref('noSound', false); writePref('noMicrophone', false); });

it('переключатель запоминается в браузере; выключение снимает флажок', () => {
  writePref('noSound', true);
  expect(localStorage.getItem('greprep.learn.noSound')).toBe('1');
  expect(readPref('noSound')).toBe(true);
  writePref('noSound', false);
  expect(localStorage.getItem('greprep.learn.noSound')).toBeNull();
  expect(readPref('noSound')).toBe(false);
});

it('хранилище браузера отказало — выбор держится в памяти вкладки, и старт читает его', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  writePref('noMicrophone', true);
  expect(readPref('noMicrophone')).toBe(true);
});
