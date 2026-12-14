// Главная сайта без водопада «/api/me → данные главной» (обзор 10.12.2026, 4а п. 5). С договора 4a8939e9 главную и
// опции тренировки можно спросить без экзамена — сервер возьмёт активный, — поэтому запуск сайта на /training спрашивает
// их сразу, вместе с /api/me. Экран берёт ответ один раз, сразу после запуска и только если экзамен в нём тот же, что у
// вошедшего; иначе спрашивает сам, как раньше. Мини-апп так не может: его токен появляется только после входа по initData.
import { getHome, getTrainingOptions, type Exam, type Home, type TrainingOptions } from '@greprep/api-client';
import { SUPPORTED_TYPES } from '../../training/capabilities';

/** Ответ запуска годится, пока экран не мог уйти далеко: позже — свежий запрос. */
export const EARLY_TTL_MS = 15_000;

interface Early { at: number; home: Promise<Home | undefined> | undefined; options: Promise<TrainingOptions | undefined> | undefined }
let early: Early | undefined;

/** Для тестов: каждый тест — свежий запуск. Иначе невзятый ответ запуска прошлого теста (жив 15 с) достаётся следующему
 *  вместо его собственного сервера — так при другом порядке тестов главная показывала чужие опции вместо ошибки. */
export function resetEarlyHomeForTests(): void {
  early = undefined;
}

/** Часовой пояс человека — тот же, что у запроса главной на экране. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function startEarlyHome(now = Date.now()): void {
  // Отказ (не вошёл — 401, нет экзамена — 409, нет сети) здесь не ошибка: экран спросит сам и обработает его как обычно.
  early = {
    at: now,
    home: getHome({ tz: timeZone(), types: SUPPORTED_TYPES }).catch(() => undefined),
    options: getTrainingOptions({ types: SUPPORTED_TYPES }).catch(() => undefined),
  };
}

/** Запрос запуска забирается один раз; позже срока — его будто не было. */
function claim<K extends 'home' | 'options'>(kind: K, now: number): Early[K] {
  const pending = early && now - early.at < EARLY_TTL_MS ? early[kind] : undefined;
  if (early) early[kind] = undefined;
  return pending;
}

/** Главная из запроса запуска — один раз и только того же экзамена. */
export async function takeEarlyHome(exam: Exam, now = Date.now()): Promise<Home | undefined> {
  const home = await claim('home', now);
  return home?.exam === exam ? home : undefined;
}

/** Опции тренировки из запроса запуска — один раз и только того же экзамена. */
export async function takeEarlyOptions(exam: Exam, now = Date.now()): Promise<TrainingOptions | undefined> {
  const options = await claim('options', now);
  return options?.exam === exam ? options : undefined;
}
