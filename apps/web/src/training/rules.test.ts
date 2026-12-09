import { readFileSync } from 'node:fs';
import { schemas } from '@greprep/api-client';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { givenAnswer, trainingSession } from '../test/training';
import { storedTraining, type StoredTraining } from './model';
import { TrainingRules } from './rules';

const review = z.object({ topicId: z.string(), title: schemas.LocalizedText, mistakes: z.number(), positions: z.array(z.number()) });
const clock = z.object({ name: z.string(), session: schemas.TrainingSession, startedAtMillis: z.number(), nowMillis: z.number().optional(),
  finish: schemas.TrainingFinish.optional(), remainingSeconds: z.number().optional(), durationSeconds: z.number() });
const fixture = z.object({
  answers: z.array(z.discriminatedUnion('badAnswer', [
    z.object({ name: z.string(), question: schemas.Question, answer: schemas.GivenAnswer, correct: z.boolean(), badAnswer: z.literal(false) }),
    // Серверные отказы клиент пропускает целиком: такой ввод может не соответствовать даже форме DTO.
    z.object({ name: z.string(), badAnswer: z.literal(true) }),
  ])),
  summaries: z.array(clock.omit({ durationSeconds: true }).extend({ expected: z.object({ correct: z.number(), total: z.number(), unanswered: z.number(), durationSeconds: z.number(), review: z.array(review) }) })),
  pace: z.array(z.object({ name: z.string(), section: schemas.Section, count: z.number(), paceSeconds: z.number(), timeLimitSeconds: z.number() })),
  toggles: z.array(z.object({ name: z.string(), question: schemas.Question, selection: z.array(z.string()), optionId: z.string(), expected: z.array(z.string()) })),
  missingGroups: z.array(z.object({ name: z.string(), question: schemas.Question, selection: z.array(z.string()), expected: z.array(z.number()), complete: z.boolean() })),
  clocks: z.array(clock),
  minutes: z.array(z.object({ name: z.string(), durationSeconds: z.number(), limitSeconds: z.number().optional(), minutes: z.number(), limitMinutes: z.number().optional() })),
  repeats: z.array(z.object({ name: z.string(), mistakes: z.number(), count: z.number() })),
}).parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/training-rules.json', import.meta.url), 'utf8')));

describe('общий договор правил тренировок', () => {
  for (const c of fixture.answers.filter((c) => !c.badAnswer)) test(c.name, () => expect(TrainingRules.isCorrect(c.question, c.answer.optionIds)).toBe(c.correct));
  for (const c of fixture.summaries) test(c.name, () => {
    const t = { ...storedTraining(c.session, c.startedAtMillis), finish: c.finish };
    expect(TrainingRules.result(t)).toEqual(c.expected);
  });
  for (const c of fixture.pace) test(c.name, () => expect(TrainingRules.timeLimitSeconds(c.count, c.paceSeconds)).toBe(c.timeLimitSeconds));
  for (const c of fixture.toggles) test(c.name, () => expect(TrainingRules.toggle(c.question, c.selection, c.optionId)).toEqual(c.expected));
  for (const c of fixture.missingGroups) test(c.name, () => {
    expect(TrainingRules.missingGroups(c.question, c.selection)).toEqual(c.expected);
    expect(TrainingRules.isComplete(c.question, c.selection)).toBe(c.complete);
  });
  for (const c of fixture.clocks) test(c.name, () => {
    const t = { ...storedTraining(c.session, c.startedAtMillis), finish: c.finish };
    expect(TrainingRules.remainingSeconds(t, c.nowMillis ?? c.startedAtMillis)).toBe(c.remainingSeconds);
    expect(TrainingRules.durationSeconds(t)).toBe(c.durationSeconds);
  });
  for (const c of fixture.minutes) test(c.name, () => expect(TrainingRules.summaryMinutes(c.durationSeconds, c.limitSeconds)).toEqual({ minutes: c.minutes, limitMinutes: c.limitMinutes }));
  for (const c of fixture.repeats) test(c.name, () => expect(TrainingRules.repeatCount(c.mistakes)).toBe(c.count));
});

describe('тренировка из истории (G8)', () => {
  // Четыре вопроса двух тем: «Контраст» — 1 и 3, «Причина» — 2 и 4. Ключ у всех — A.
  const session = trainingSession({ items: Array.from({ length: 4 }, (_, position) => {
    const base = trainingSession().items[0]!;
    const cause = position % 2 === 1;
    return { position, question: { ...base.question, id: `00000000-0000-4000-8000-00000000001${position}`, topicId: cause ? 'cause' : 'contrast',
      topicTitle: cause ? { ru: 'Причина', en: 'Cause' } : { ru: 'Контраст', en: 'Contrast' } } };
  }) });
  const answered = (picks: (string | null)[], over: Partial<StoredTraining> = {}): StoredTraining => ({ ...storedTraining(session, 0),
    answers: Object.fromEntries(picks.flatMap((pick, position) => pick ? [[String(position), givenAnswer({ position, optionIds: [pick] })]] : [])), ...over });

  test('темы со счётом «верных из всех вопросов темы»: больше ошибок — выше, равные — в порядке вопросов', () => {
    expect(TrainingRules.topicScores(answered(['A', 'B', 'A', 'B']))).toEqual([
      { topicId: 'cause', title: { ru: 'Причина', en: 'Cause' }, correct: 0, total: 2 },
      { topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, correct: 2, total: 2 },
    ]);
    // Без ответа — не верно; ничья — порядок первого вопроса темы.
    expect(TrainingRules.topicScores(answered(['A', 'A', null, 'A'])).map((topic) => [topic.topicId, topic.correct, topic.total]))
      .toEqual([['contrast', 1, 2], ['cause', 2, 2]]);
    expect(TrainingRules.topicScores(answered(['B', 'B', 'B', 'B'])).map((topic) => topic.topicId)).toEqual(['contrast', 'cause']);
  });

  test('«Повторить ошибки» — новая «Практика» по темам ошибок, размер — как в итоге R15', () => {
    expect(TrainingRules.repeatRequest(answered(['A', 'B', 'A', 'B']))).toEqual({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'],
      mode: 'practice', count: TrainingRules.repeatCount(2), topicIds: ['cause'] });
    expect(TrainingRules.repeatRequest(answered(['B', 'B', 'B', 'A']))?.topicIds).toEqual(['contrast', 'cause']);
    // Старая запись без exam — GRE, как везде на устройстве.
    const legacy = answered(['B', 'A', 'A', 'A']);
    expect(TrainingRules.repeatRequest({ ...legacy, session: { ...legacy.session, exam: undefined } })?.exam).toBe('gre');
  });

  test('ошибок нет — повторять нечего; «Проверка» с вышедшим временем не считает неотвеченные ошибками', () => {
    expect(TrainingRules.repeatRequest(answered(['A', 'A', 'A', 'A']))).toBeUndefined();
    const timedOut = answered(['A', 'A', null, null], { session: { ...session, mode: 'check', timeLimitSeconds: 360 }, finish: { finishedAt: '2026-10-06T09:06:00Z', timedOut: true } });
    expect(TrainingRules.repeatRequest(timedOut)).toBeUndefined();
  });
});

test('«Что повторить»: тема с теорией помечена hasTheory (R18), без теории поля нет', () => {
  const base = trainingSession();
  const session = trainingSession({ items: [0, 1, 2].map((position) => ({ position, question: { ...base.items[0]!.question, id: `00000000-0000-4000-8000-00000000002${position}`,
    topicId: position === 2 ? 'cause' : 'contrast', topicTitle: position === 2 ? { ru: 'Причина', en: 'Cause' } : { ru: 'Контраст', en: 'Contrast' },
    ...(position === 1 && { hasTheory: true }) } })) });
  const wrong = (position: number) => givenAnswer({ position, optionIds: ['B'] });
  const { review } = TrainingRules.result({ ...storedTraining(session, 0), answers: { 0: wrong(0), 1: wrong(1), 2: wrong(2) } });
  expect(review).toEqual([{ topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, mistakes: 2, positions: [0, 1], hasTheory: true },
    { topicId: 'cause', title: { ru: 'Причина', en: 'Cause' }, mistakes: 1, positions: [2] }]);
  expect('hasTheory' in review[1]!).toBe(false);
  // Минуты чтения — от первого задания темы с теорией, у которого они есть; без минут (сессия до theoryMinutes) поля нет.
  expect(review[0]!.theoryMinutes).toBeUndefined();
  const timed = { ...session, items: session.items.map((item) => ({ ...item, question: { ...item.question, hasTheory: item.position < 2, ...(item.position === 1 && { theoryMinutes: 3 }) } })) };
  expect(TrainingRules.result({ ...storedTraining(timed, 0), answers: { 0: wrong(0), 1: wrong(1) } }).review[0]).toMatchObject({ hasTheory: true, theoryMinutes: 3 });
  // Теория у первого же вопроса темы — тоже.
  const first = { ...session, items: session.items.map((item) => ({ ...item, question: { ...item.question, hasTheory: item.position === 0 } })) };
  expect(TrainingRules.result({ ...storedTraining(first, 0), answers: { 0: wrong(0), 1: wrong(1) } }).review[0]?.hasTheory).toBe(true);
});
