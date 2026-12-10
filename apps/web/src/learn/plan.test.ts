import { describe, expect, it, test } from 'vitest';
import { attemptResult, EPHEMERAL, LACONIC, OBDURATE, voicedSession, wordSession } from '../test/learn';
import { activeSeconds, attemptKey, buildPlan, complete, currentEntry, isDone, localSummary, MAX_ATTEMPT, needsRepeat, ungraded, wordProgress, wordResults, type PlanState } from './plan';

const session = wordSession();
const state = (over: Partial<PlanState> = {}): PlanState => ({ session, attempts: {}, known: {}, seen: [], ...over });
const attempts = (...list: ReturnType<typeof attemptResult>[]) => Object.fromEntries(list.map((a) => [attemptKey(a.position, a.attempt), a]));
const positions = (s: PlanState) => buildPlan(s).map((e) => `${e.position}/${e.attempt}`);

describe('план занятия', () => {
  test('сначала — шаги сервера по порядку, первая попытка каждого', () => {
    expect(positions(state())).toEqual(session.steps.map((s) => `${s.position}/1`));
  });
  test('ошибка, «почти верно», «Не знаю» и подсказка возвращают шаг в конец следующей попыткой', () => {
    const s = state({ seen: [0, 2], attempts: attempts(
      attemptResult({ position: 1, verdict: 'wrong', value: 'easy to see' }),
      attemptResult({ position: 4, verdict: 'almost', value: 'ephemral' }),
      attemptResult({ position: 3, verdict: 'wrong', value: '' }),
      attemptResult({ position: 7, verdict: 'correct', hinted: true, value: 'ephemeral' }),
      attemptResult({ position: 5, verdict: 'correct', value: 'obdurate' }),
    ) });
    expect(positions(s).slice(12)).toEqual(['1/2', '3/2', '4/2', '7/2']);
    expect(currentEntry(s)?.index).toBe(6);
    // Повтор тоже может не выйти: тогда третья попытка.
    const again = { ...s, attempts: { ...s.attempts, ...attempts(attemptResult({ position: 1, attempt: 2, verdict: 'wrong', value: 'easy to see' })) } };
    expect(positions(again).slice(12)).toEqual(['1/2', '3/2', '4/2', '7/2', '1/3']);
  });
  test('после предела попыток шаг в конец не возвращается', () => {
    const s = state({ attempts: attempts(attemptResult({ position: 1, attempt: MAX_ATTEMPT, verdict: 'wrong' })) });
    expect(buildPlan(s).filter((e) => e.position === 1)).toEqual([{ position: 1, attempt: 1 }]);
  });
  test('«Уже знаю» убирает шаги слова, знакомство остаётся пройденным, счётчик пересчитывается', () => {
    const s = state({ known: { [LACONIC]: '2026-12-07T09:00:30Z' } });
    expect(positions(s)).toEqual(['0/1', '1/1', '2/1', '4/1', '5/1', '7/1', '8/1', '10/1']);
    expect(isDone(s, { position: 0, attempt: 1 })).toBe(true);
    expect(wordProgress(s)).toMatchObject({ word: 1, words: 2 });
    // Повторы шагов слова тоже исчезают, даже если ответы уже были (другое устройство).
    const answered = { ...s, attempts: attempts(attemptResult({ position: 3, verdict: 'wrong', value: '' })) };
    expect(positions(answered)).not.toContain('3/2');
  });
  test('вердикт на экране держит шаг, пока его не закрыли', () => {
    const s = state({ seen: [0], attempts: attempts(attemptResult({ position: 1 })), showing: { position: 1, attempt: 1 } });
    expect(currentEntry(s)).toEqual({ entry: { position: 1, attempt: 1 }, index: 1 });
    expect(currentEntry({ ...s, showing: undefined })).toEqual({ entry: { position: 2, attempt: 1 }, index: 2 });
    // Шаг, которого больше нет в плане (слово отметили на другом устройстве), не держит экран.
    expect(currentEntry({ ...s, showing: { position: 3, attempt: 1 }, known: { [LACONIC]: 'x' } })?.entry).toEqual({ position: 2, attempt: 1 });
  });
  test('всё пройдено — занятие закончено', () => {
    const all = Object.fromEntries(session.steps.filter((s) => s.kind !== 'intro').map((s) => [attemptKey(s.position, 1), attemptResult({ position: s.position })]));
    const s = state({ seen: [0, 2], attempts: all });
    expect(complete(s)).toBe(true);
    expect(complete({ ...s, showing: { position: 11, attempt: 1 } })).toBe(false);
  });
  test('needsRepeat: верно без подсказки — единственная засчитанная попытка', () => {
    expect(needsRepeat({ verdict: 'correct', hinted: false })).toBe(false);
    expect(needsRepeat({ verdict: 'correct', hinted: true })).toBe(true);
    expect(needsRepeat({ verdict: 'almost', hinted: false })).toBe(true);
  });
});

describe('шапка: слово N из M и полоса', () => {
  test('счёт по словам: начатые из учащихся; полоса — по первым попыткам, повтор её не двигает', () => {
    expect(wordProgress(state())).toEqual({ word: 1, words: 3, fraction: 0 });
    const s = state({ seen: [0], attempts: attempts(attemptResult({ position: 1, verdict: 'wrong', value: 'easy to see' })), showing: { position: 1, attempt: 1 } });
    expect(wordProgress(s)).toEqual({ word: 2, words: 3, fraction: 2 / 12 });
    // Повтор в конце: слов и полосы он не меняет.
    const all = Object.fromEntries(session.steps.filter((st) => st.kind !== 'intro').map((st) => [attemptKey(st.position, 1), attemptResult({ position: st.position, verdict: st.position === 1 ? 'wrong' : 'correct' })]));
    expect(wordProgress(state({ seen: [0, 2], attempts: all }))).toEqual({ word: 3, words: 3, fraction: 1 });
  });
  test('«Уже знаю» уменьшает число слов; полоса не отступает', () => {
    const before = wordProgress(state({ seen: [0], attempts: attempts(attemptResult({ position: 1 })) }));
    const after = wordProgress(state({ seen: [0], attempts: attempts(attemptResult({ position: 1 })), known: { [OBDURATE]: 'x' } }));
    expect(after.words).toBe(before.words - 1);
    expect(after.word).toBe(2);
    expect(after.fraction).toBeGreaterThan(before.fraction);
  });
});

describe('итог слов', () => {
  const graded = (wordId: string) => session.steps.filter((s) => s.wordId === wordId && s.kind !== 'intro');
  const right = (wordId: string) => graded(wordId).map((s) => attemptResult({ position: s.position }));
  test('learned — все задания с первой попытки, again — ошибка, unfinished — не дошли, known — «Уже знаю»', () => {
    const s = state({ attempts: attempts(...right(LACONIC), attemptResult({ position: 1, verdict: 'wrong' }), attemptResult({ position: 1, attempt: 2 })), known: { [OBDURATE]: 'x' } });
    expect(Object.fromEntries(wordResults(s))).toEqual({ [LACONIC]: 'learned', [EPHEMERAL]: 'again', [OBDURATE]: 'known' });
    expect(wordResults(state()).get(LACONIC)).toBe('unfinished');
  });
  test('первая попытка — с наименьшим номером из дошедших; подсказка с первой попытки — again', () => {
    const s = state({ attempts: attempts(...right(EPHEMERAL).map((a) => ({ ...a, attempt: 3 })), attemptResult({ position: 7, attempt: 2, hinted: true })) });
    expect(wordResults(s).get(EPHEMERAL)).toBe('again');
  });
  test('итог на устройстве: переводы первого значения, новые и знакомые — только с оценкой, время занятия', () => {
    const start = Date.parse('2026-12-07T09:00:00Z');
    const s = state({ attempts: attempts(...right(LACONIC).map((a, i) => ({ ...a, answeredAt: new Date(start + (i + 1) * 60_000).toISOString() })),
      attemptResult({ position: 1, verdict: 'wrong', answeredAt: '2026-12-07T09:30:00Z' })), known: { [OBDURATE]: 'x' } });
    expect(localSummary(s, start)).toEqual({ newCount: 1, reviewedCount: 1, durationSeconds: 4 * 60 + 300,
      words: [{ wordId: LACONIC, lemma: 'laconic', translation: 'лаконичный, немногословный', result: 'learned' },
        { wordId: EPHEMERAL, lemma: 'ephemeral', translation: 'мимолётный', result: 'again' },
        { wordId: OBDURATE, lemma: 'obdurate', translation: 'упрямый', result: 'known' }] });
  });
  test('время: ответ раньше начала не отнимает, пауза больше пяти минут — пять, равные отметки по позиции', () => {
    const start = Date.parse('2026-12-07T09:00:00Z');
    expect(activeSeconds(start, [])).toBe(0);
    expect(activeSeconds(start, [{ answeredAt: '2026-12-07T08:59:00Z', position: 0, attempt: 1 }, { answeredAt: '2026-12-07T09:00:10.900Z', position: 2, attempt: 1 },
      { answeredAt: '2026-12-07T09:00:10.900Z', position: 1, attempt: 1 }, { answeredAt: '2026-12-07T10:00:00Z', position: 3, attempt: 1 },
      { answeredAt: '2026-12-07T10:00:00Z', position: 3, attempt: 2 }])).toBe(10 + 300);
  });
});

describe('«сказать вслух» (часть 2)', () => {
  const session = voicedSession();
  const speak = session.steps.filter((s) => s.kind === 'speak').map((s) => s.position);
  const graded = session.steps.filter((s) => !ungraded(s.kind));
  const all = (verdict: 'correct' | 'wrong') => Object.fromEntries(graded.map((s) => [attemptKey(s.position, 1), { position: s.position, attempt: 1, value: 'x', hinted: false, answeredAt: '2026-12-07T09:01:00Z', verdict }]));
  const intro = session.steps.filter((s) => s.kind === 'intro').map((s) => s.position);
  it('шаг без оценки: пройден по seen, итог слов без него', () => {
    expect(ungraded('speak')).toBe(true); expect(ungraded('dictation')).toBe(false);
    const state = { session, attempts: all('correct'), known: {}, seen: intro };
    expect(currentEntry(state)?.entry.position).toBe(speak[0]);
    expect(wordResults(state).get(LACONIC)).toBe('learned');
    expect(currentEntry({ ...state, seen: [...intro, ...speak] })).toBeUndefined();
  });
  it('«Уже знаю» убирает и «сказать» этого слова', () => {
    const plan = buildPlan({ session, attempts: {}, known: { [LACONIC]: '2026-12-07T09:01:00Z' }, seen: [] });
    expect(plan.some((e) => session.steps[e.position]!.kind === 'speak' && session.steps[e.position]!.wordId === LACONIC)).toBe(false);
  });
});
