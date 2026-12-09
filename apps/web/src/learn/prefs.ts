// Переключатели старта W9 «Без звука» и «Без микрофона» (макет; решение Даши 09.12.2026: запоминаются на устройстве).
// Флажки в браузере, на каждом устройстве свои: на телефоне в метро звук выключают, на компьютере — нет.
import { useState } from 'react';

const KEYS = { noSound: 'greprep.learn.noSound', noMicrophone: 'greprep.learn.noMicrophone' } as const;
export type LearnPref = keyof typeof KEYS;
/**
 * Выбор этой вкладки: хранилище браузера могло отказать в записи (закрыто, нет места), а старт занятия читает
 * переключатель заново — без памяти он начал бы со звуком вопреки выбору.
 */
const chosen = new Map<LearnPref, boolean>();

export function readPref(pref: LearnPref): boolean {
  const here = chosen.get(pref);
  if (here !== undefined) return here;
  try { return localStorage.getItem(KEYS[pref]) === '1'; }
  catch {
    // Хранилище браузера закрыто: по умолчанию звук и микрофон включены, переключатель просто не запомнится.
    return false;
  }
}

export function writePref(pref: LearnPref, on: boolean): void {
  chosen.set(pref, on);
  try { if (on) localStorage.setItem(KEYS[pref], '1'); else localStorage.removeItem(KEYS[pref]); }
  catch (error) {
    // Необязательный флажок: выбор держится в памяти вкладки, а после перезагрузки встанет как было.
    console.warn('learn preference unavailable', error);
  }
}

/** Переключатель старта: значение и смена (сразу в браузер). */
export function usePref(pref: LearnPref): [boolean, (on: boolean) => void] {
  const [value, setValue] = useState(() => readPref(pref));
  return [value, (on) => { setValue(on); writePref(pref, on); }];
}
