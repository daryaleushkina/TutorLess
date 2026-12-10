// Ход занятия «Учить слова» без React и без хранилища: какие шаги впереди, где человек, итог слов. Всё выводится из
// шагов сервера, попыток и отметок «Уже знаю» — поэтому занятие одинаково продолжается после перезагрузки, во второй
// вкладке и на другом устройстве (там попытки и отметки приходят с сервера).
import type { WordAnswerResult, WordResult, WordSession, WordSessionSummary, WordStep } from '@greprep/api-client';

/** Шаг занятия и номер попытки: ошибка возвращает тот же шаг в конец следующей попыткой (решение Даши 07.12.2026). */
export interface PlanEntry { position: number; attempt: number }
/** Состав занятия — как у сервера (wordlearn.MaxNew, MaxFamiliar): до пяти новых и до пяти знакомых слов. */
export const SESSION_NEW = 5;
export const SESSION_FAMILIAR = 5;
/** Предел попыток — по договору (WordAnswer.attempt): дальше шаг в конец не возвращается, занятие кончается. */
export const MAX_ATTEMPT = 100;
/** Пауза больше пяти минут — человек отошёл: время занятия по правилам WeekStats (как у сервера). */
export const MAX_ANSWER_GAP_SECONDS = 300;

export interface PlanState {
  session: Pick<WordSession, 'steps' | 'words'>;
  /** Попытки по ключу attemptKey. */
  attempts: Record<string, WordAnswerResult>;
  /** «Уже знаю»: id слова → время отметки. */
  known: Record<string, string>;
  /** Пройденные шаги без ответа: знакомства (W10) и «сказать вслух» (W15–W16). */
  seen: number[];
  /** Шаг, чей вердикт ещё на экране: «Дальше» его снимает. */
  showing?: PlanEntry;
}

export const attemptKey = (position: number, attempt: number) => `${position}/${attempt}`;

/**
 * Шаг без ответа и оценки: знакомство только показывает карточку, а «сказать вслух» распознаёт устройство, и
 * неузнанное слово — не ошибка (макет W16). Как у сервера (wordlearn.Step.Graded).
 */
export const ungraded = (kind: WordStep['kind']) => kind === 'intro' || kind === 'speak';

/** Попытка не засчитана: ошибка, «Не знаю», «почти верно» (W13) или ответ с подсказкой буквы (W12). */
export const needsRepeat = (attempt: Pick<WordAnswerResult, 'verdict' | 'hinted'>) => attempt.verdict !== 'correct' || attempt.hinted;

/**
 * Все шаги занятия по порядку, включая возвращённые в конец. Шаги слова, отмеченного «Уже знаю», исчезают — кроме
 * самого знакомства, на котором отметили: оно пройдено, и счётчик «N из M» не отступает назад.
 */
export function buildPlan(state: PlanState): PlanEntry[] {
  const { steps } = state.session;
  const queue: PlanEntry[] = steps.map((step) => ({ position: step.position, attempt: 1 }));
  const plan: PlanEntry[] = [];
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i]!;
    const step = steps[entry.position]!;
    if (step.kind !== 'intro' && state.known[step.wordId] !== undefined) continue;
    plan.push(entry);
    const attempt = state.attempts[attemptKey(entry.position, entry.attempt)];
    if (attempt && needsRepeat(attempt) && entry.attempt < MAX_ATTEMPT) queue.push({ position: entry.position, attempt: entry.attempt + 1 });
  }
  return plan;
}

export function isDone(state: PlanState, entry: PlanEntry): boolean {
  const step = state.session.steps[entry.position]!;
  if (ungraded(step.kind)) return state.seen.includes(entry.position) || state.known[step.wordId] !== undefined;
  return state.attempts[attemptKey(entry.position, entry.attempt)] !== undefined;
}

const same = (a: PlanEntry, b: PlanEntry) => a.position === b.position && a.attempt === b.attempt;

/** Шаг на экране: вердикт, который ещё не закрыли, иначе первый непройденный. undefined — пройдено всё. */
export function currentEntry(state: PlanState, plan = buildPlan(state)): { entry: PlanEntry; index: number } | undefined {
  const showing = state.showing;
  const shown = showing ? plan.findIndex((entry) => same(entry, showing)) : -1;
  const index = shown >= 0 ? shown : plan.findIndex((entry) => !isDone(state, entry));
  return index < 0 ? undefined : { entry: plan[index]!, index };
}

/** Пройдено всё, а вердикт последнего шага уже закрыт: занятие можно заканчивать. */
export function complete(state: PlanState): boolean {
  return currentEntry(state) === undefined;
}

/**
 * Шапка занятия (решение Даши 07.12.2026, по макету): «Слово N из M» — сколько слов уже начато из тех, что учатся
 * (без «Уже знаю»); полоса — доля пройденных шагов по первым попыткам: повтор после ошибки её не двигает, назад она не
 * идёт, а «Уже знаю» лишь убирает шаги слова из знаменателя.
 */
export function wordProgress(state: PlanState): { word: number; words: number; fraction: number } {
  const { steps, words } = state.session;
  const plan = buildPlan(state);
  const current = currentEntry(state, plan);
  const learning = (wordId: string) => state.known[wordId] === undefined;
  const reached = current ? plan.slice(0, current.index + 1) : plan;
  const started = new Set(reached.map((entry) => steps[entry.position]!.wordId).filter(learning));
  const firsts = plan.filter((entry) => entry.attempt === 1);
  return { word: started.size, words: words.filter((w) => learning(w.id)).length, fraction: firsts.filter((entry) => isDone(state, entry)).length / firsts.length };
}

/**
 * Итог слова — как у сервера (wordlearn.Results): первая попытка шага — с наименьшим номером; «почти верно» и
 * подсказка первой попыткой не засчитываются. Все задания с первой попытки — learned («в копилке»), была ошибка —
 * again, дошли не до всех — unfinished, «Уже знаю» — known.
 */
export function wordResults(state: PlanState): Map<string, WordResult['result']> {
  const first = new Map<number, WordAnswerResult>();
  for (const attempt of Object.values(state.attempts)) {
    const previous = first.get(attempt.position);
    if (!previous || attempt.attempt < previous.attempt) first.set(attempt.position, attempt);
  }
  const results = new Map<string, WordResult['result']>();
  for (const word of state.session.words) {
    if (state.known[word.id] !== undefined) { results.set(word.id, 'known'); continue; }
    const graded = state.session.steps.filter((step) => step.wordId === word.id && !ungraded(step.kind));
    const answers = graded.map((step) => first.get(step.position));
    if (answers.some((answer) => answer && needsRepeat(answer))) results.set(word.id, 'again');
    else results.set(word.id, graded.length > 0 && answers.every(Boolean) ? 'learned' : 'unfinished');
  }
  return results;
}

/**
 * Время занятия: промежутки между соседними ответами (первый — от начала), каждый не больше пяти минут. Ответ раньше
 * начала считается с начала — сервер так же ограничивает время ответа (clampTime).
 */
export function activeSeconds(startedAtMillis: number, attempts: readonly Pick<WordAnswerResult, 'answeredAt' | 'position' | 'attempt'>[]): number {
  const sorted = attempts.map((a) => ({ ...a, at: Math.max(Date.parse(a.answeredAt), startedAtMillis) }))
    .sort((a, b) => a.at - b.at || a.position - b.position || a.attempt - b.attempt);
  let total = 0, previous = startedAtMillis;
  for (const answer of sorted) {
    total += Math.min(Math.max(answer.at - previous, 0), MAX_ANSWER_GAP_SECONDS * 1000);
    previous = answer.at;
  }
  return Math.floor(total / 1000);
}

/**
 * Итог на устройстве (W17) — без сети и до ответа сервера, по тем же правилам. Новые и знакомые считаются только
 * с оценкой (learned или again), как в WordSessionSummary.
 */
export function localSummary(state: PlanState & { session: Pick<WordSession, 'steps' | 'words'> }, startedAtMillis: number): WordSessionSummary {
  const results = wordResults(state);
  const summary: WordSessionSummary = { words: [], newCount: 0, reviewedCount: 0, durationSeconds: activeSeconds(startedAtMillis, Object.values(state.attempts)) };
  for (const word of state.session.words) {
    const result = results.get(word.id)!;
    summary.words.push({ wordId: word.id, lemma: word.lemma, translation: word.senses[0]!.translation, result });
    if (result === 'learned' || result === 'again') {
      if (word.isNew) summary.newCount++; else summary.reviewedCount++;
    }
  }
  return summary;
}
