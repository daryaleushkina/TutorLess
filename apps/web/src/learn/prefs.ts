// Переключатели старта W9 «Без звука» и «Без микрофона» (макет; решение Даши 09.12.2026: запоминаются на устройстве).
// Флажки в браузере, на каждом устройстве свои: на телефоне в метро звук выключают, на компьютере — нет.
import { useState } from 'react';

const KEYS = { noSound: 'greprep.learn.noSound', noMicrophone: 'greprep.learn.noMicrophone' } as const;
export type LearnPref = keyof typeof KEYS;

export function readPref(pref: LearnPref): boolean {
  try { return localStorage.getItem(KEYS[pref]) === '1'; }
  catch {
    // Хранилище браузера закрыто: по умолчанию звук и микрофон включены, переключатель просто не запомнится.
    return false;
  }
}

export function writePref(pref: LearnPref, on: boolean): void {
  try { if (on) localStorage.setItem(KEYS[pref], '1'); else localStorage.removeItem(KEYS[pref]); }
  catch (error) {
    // Необязательный флажок: переключатель действует на это занятие, но в следующий раз встанет как было.
    console.warn('learn preference unavailable', error);
  }
}

/** Переключатель старта: значение и смена (сразу в браузер). */
export function usePref(pref: LearnPref): [boolean, (on: boolean) => void] {
  const [value, setValue] = useState(() => readPref(pref));
  return [value, (on) => { setValue(on); writePref(pref, on); }];
}
