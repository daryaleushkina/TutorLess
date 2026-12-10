// Что лежит на устройстве и ещё не дошло до сервера — ответы тренировок, слов и пробника, концы занятий, сообщения об
// ошибке в задании и черновики эссе. «Выйти» стирает устройство, поэтому сначала отправляет это, а не вышло — спрашивает
// (4а п. 19, решение Даши 10.12.2026: «Отправить, иначе спросить»). Каждое хранилище считает своё (unsent()).

export interface Unsent {
  /** Ответы тренировок, пробника и занятий словами, отметки «Уже знаю». */
  answers: number;
  /** Концы тренировок, занятий словами и частей пробника: итог без них сервер не посчитает. */
  results: number;
  /** Сообщения об ошибке в задании. */
  reports: number;
  /** Черновики эссе и эссе пробника. */
  essays: number;
}

export const NOTHING_UNSENT: Unsent = { answers: 0, results: 0, reports: 0, essays: 0 };

export const addUnsent = (a: Unsent, b: Unsent): Unsent =>
  ({ answers: a.answers + b.answers, results: a.results + b.results, reports: a.reports + b.reports, essays: a.essays + b.essays });

export const unsentTotal = (unsent: Unsent): number => unsent.answers + unsent.results + unsent.reports + unsent.essays;

/**
 * Выход: keepUnsent — «Выйти и сохранить» (решение Даши 11.12.2026): неотправленное остаётся на устройстве за тем же
 * человеком и уходит при его следующем входе; вход другого стирает его (как при смене аккаунта). Без него — всё стирается.
 */
export interface SignOutOptions { keepUnsent?: boolean }
