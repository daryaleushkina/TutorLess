import { describe, expect, it } from 'vitest';
import { activePart, answer, examQuestion, finishedPart, items, mockAttempt, pendingPart, review } from '../test/mock';
import { absorb, answerKey, storedMock } from './model';
import { adoptAnswers, answered, attemptStage, clock, countWords, examQuestion as asQuestion, hasPending, measureOf, mistakes, remainingSeconds, serverTime } from './rules';

describe('таймер по часам сервера', () => {
  it('остаток — от дедлайна с поправкой, не больше лимита и не меньше нуля', () => {
    const part = { ...activePart('quant1'), deadline: '2026-12-07T10:21:00.000Z' };
    const now = Date.parse('2026-12-07T10:00:00.000Z');
    expect(remainingSeconds(part, 0, now)).toBe(1260);
    // Часы устройства отстают на минуту: поправка +60 с — осталось на минуту меньше.
    expect(remainingSeconds(part, 60_000, now)).toBe(1200);
    // Поправка с задержкой ответа не даёт «21:01».
    expect(remainingSeconds(part, -900, now)).toBe(1260);
    expect(remainingSeconds(part, 0, now + 1260_500)).toBe(0);
    expect(remainingSeconds(part, 0, now + 1259_100)).toBe(1);
    expect(remainingSeconds(pendingPart('verbal1'), 0, now)).toBe(1080);
  });
  it('время сервера и часы на экране', () => {
    expect(serverTime(Date.parse('2026-12-07T10:00:00.000Z'), 1500)).toBe('2026-12-07T10:00:01.500Z');
    expect(clock(0)).toBe('0:00');
    expect(clock(872)).toBe('14:32');
    expect(clock(1800)).toBe('30:00');
  });
});

describe('где человек в попытке', () => {
  const at = Date.now();
  it('идущая часть, вышедшее время, пауза и конец', () => {
    expect(attemptStage(storedMock(mockAttempt(), at), at)).toMatchObject({ kind: 'part', part: { part: 'essay' } });
    expect(attemptStage(storedMock(mockAttempt({ parts: [activePart('essay', { remainingSeconds: 0 }), pendingPart('verbal1')] }), at), at + 1000)).toMatchObject({ kind: 'expired' });
    const between = storedMock(mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1')] }), at);
    expect(attemptStage(between, at)).toMatchObject({ kind: 'between', next: { part: 'verbal1' }, previous: { part: 'essay' } });
    expect(attemptStage(storedMock(mockAttempt({ parts: [pendingPart('verbal1'), pendingPart('verbal2')] }), at), at)).toEqual({ kind: 'between', next: expect.objectContaining({ part: 'verbal1' }) });
    expect(attemptStage(storedMock(mockAttempt({ finishedAt: new Date().toISOString() }), at), at)).toEqual({ kind: 'done' });
    expect(attemptStage(storedMock(mockAttempt({ parts: [finishedPart('essay')] }), at), at)).toEqual({ kind: 'done' });
  });
  it('часть, закрытая на устройстве, тоже закрыта: дальше пауза', () => {
    const local = storedMock(mockAttempt(), at);
    const closed = { ...local, finishes: { essay: { finishedAt: new Date().toISOString(), timedOut: false, sent: false } } };
    expect(attemptStage(closed, at)).toMatchObject({ kind: 'between', next: { part: 'verbal1' } });
    expect(hasPending(closed)).toBe(true);
    expect(hasPending(local)).toBe(false);
    expect(hasPending({ ...local, essay: { body: 'x', savedAt: new Date().toISOString(), unsent: true } })).toBe(true);
    expect(hasPending({ ...local, unsent: ['essay/0'], answers: { 'essay/0': answer(0) } })).toBe(true);
  });
});

describe('задание пробника в виде задания тренировки', () => {
  it('без разбора — пустой ключ; с разбором — ключ, тема и объяснение', () => {
    const question = examQuestion(0, 'verbal1');
    expect(asQuestion({ position: 0, question })).toMatchObject({ answer: [], topicId: '', difficulty: 'medium', explanation: { options: [] } });
    const numeric = examQuestion(1, 'quant1', { questionType: 'numeric_entry', groups: [], selectCount: 0, numericEntry: { format: 'number' } });
    expect(asQuestion({ position: 1, question: numeric, review: review({ answer: [], numericAnswer: { number: '4' } }) })).toMatchObject({ numericAnswer: { number: '4' }, topicId: 'contrast' });
  });
  it('отвечен — полный ответ по правилам формата', () => {
    const item = { position: 0, question: examQuestion(0, 'verbal1') };
    expect(answered(item, undefined)).toBe(false);
    expect(answered(item, answer(0))).toBe(true);
    expect(answered(item, answer(0, { optionIds: [], flagged: true }))).toBe(false);
  });
  it('ошибки — по проверке сервера, по порядку частей', () => {
    const attempt = mockAttempt({ parts: [finishedPart('verbal1'), activePart('verbal2')] });
    expect(mistakes(attempt)).toEqual([1, 3, 5, 7, 9, 11].map((position) => ({ part: 'verbal1', position })));
  });
  it('мера части', () => {
    expect([measureOf('essay'), measureOf('verbal2'), measureOf('quant1')]).toEqual(['essay', 'verbal', 'quant']);
  });
});

describe('счётчик слов совпадает с сервером', () => {
  it.each([['', 0], ['  ', 0], ['One two', 2], ['It’s well-known: 42 cities!', 4], ['don\'t — stop', 2], ['Улицы и площади', 3], ['a\nb\tc', 3], ['I think - no, I know', 5], ['\'quoted\' word', 2], ['- ’ \'', 0]])('%j', (text, words) => {
    expect(countWords(text)).toBe(words);
  });
});

describe('ответ сервера поверх копии устройства', () => {
  const at = Date.now();
  it('неотправленное остаётся, остальное — как у сервера; известный серверу конец не отправляется', () => {
    const server = mockAttempt({ parts: [activePart('verbal1', { items: items('verbal1', 12, (position) => position === 1 ? { answer: answer(1, { optionIds: ['C'] }) } : {}) })] });
    // Один объект и в копии, и в ожидании: answer() ставит текущее время, и новая миллисекунда ломала бы сравнение.
    const unsent = answer(0, { optionIds: ['B'] });
    const local = { ...storedMock(server, at), answers: { [answerKey('verbal1', 0)]: unsent, [answerKey('verbal1', 2)]: answer(2) }, unsent: [answerKey('verbal1', 0)],
      finishes: { verbal1: { finishedAt: new Date().toISOString(), timedOut: true, sent: false } } };
    const merged = absorb(local, server, at + 5);
    expect(merged.answers).toEqual({ 'verbal1/0': unsent, 'verbal1/1': expect.objectContaining({ optionIds: ['C'] }) });
    expect(merged.unsent).toEqual(['verbal1/0']);
    expect(merged.finishes.verbal1?.sent).toBe(false);
    const closed = absorb(local, mockAttempt({ parts: [finishedPart('verbal1')] }), at);
    expect(closed.finishes.verbal1?.sent).toBe(true);
  });
  it('эссе: неотправленный текст устройства главнее, иначе — текст сервера', () => {
    const saved = activePart('essay', { essay: { claim: 'c', instructions: 'i', body: 'server text', savedAt: '2026-12-07T10:00:00Z', revision: 1 } });
    const server = mockAttempt({ parts: [saved] });
    const local = storedMock(server, at);
    expect(local.essay).toEqual({ body: 'server text', savedAt: '2026-12-07T10:00:00Z', unsent: false });
    const typed = { ...local, essay: { body: 'local text', savedAt: '2026-12-07T10:01:00Z', unsent: true } };
    expect(absorb(typed, server, at).essay?.body).toBe('local text');
    expect(absorb({ ...typed, essay: { ...typed.essay, unsent: false } }, server, at).essay?.body).toBe('server text');
    expect(absorb(storedMock(mockAttempt(), at), mockAttempt(), at).essay).toBeUndefined();
  });
  it('ответы экрана после новой копии: чужой и снятый — берутся, своя незаписанная правка — остаётся', () => {
    const time = (second: number) => `2026-12-07T10:00:${String(second).padStart(2, '0')}.000Z`;
    const old = answer(0, { answeredAt: time(1) });
    const other = answer(0, { optionIds: ['C'], answeredAt: time(5) });
    const mine = answer(1, { optionIds: ['B'], answeredAt: time(3) });
    const landed = { ...mine, elapsedMs: 40_000 };
    const kept = answer(3, { answeredAt: time(4) });
    const shown = { 0: old, 1: mine, 2: answer(2, { answeredAt: time(2) }), 3: kept };
    const before = { 0: old, 2: answer(2, { answeredAt: time(2) }), 3: answer(3, { answeredAt: time(0) }) };
    const after = { 0: other, 1: landed, 3: answer(3, { optionIds: ['C'], answeredAt: time(6) }), 4: answer(4, { answeredAt: time(7) }) };
    const result = adoptAnswers(shown, before, after);
    // 0 — ответ другого устройства; 1 — своя правка легла в копию (с полным временем); 2 — сервер его снял;
    // 3 — своя правка ещё не в копии, чужой ответ её не затирает; 4 — новый ответ другого устройства.
    expect(result.answers).toEqual({ 0: other, 1: landed, 3: kept, 4: after[4] });
    expect(result.replaced).toEqual([0, 2, 4]);
    expect(adoptAnswers({ 5: mine }, {}, {})).toEqual({ answers: { 5: mine }, replaced: [] });
  });
  it('поправка часов — serverNow минус момент получения', () => {
    const attempt = mockAttempt({ serverNow: '2026-12-07T10:00:10.000Z' });
    expect(storedMock(attempt, Date.parse('2026-12-07T10:00:00.000Z')).offsetMs).toBe(10_000);
  });
});
