// Пробник для тестов: формы, попытки и итог по договору (проверяет та же схема Zod, что в бою).
import { schemas, type ExamQuestion, type MockAttempt, type MockCatalog, type MockGivenAnswer, type MockItem, type MockPart, type MockPartName, type MockResult, type MockReview } from '@greprep/api-client';

export const ATTEMPT_ID = '00000000-0000-4000-8000-0000000000a1';
export const FORM_ID = 'dev-practice-1';
const LIMITS: Record<MockPartName, number> = { essay: 1800, verbal1: 1080, verbal2: 1380, quant1: 1260, quant2: 1560 };
const COUNTS: Record<MockPartName, number> = { essay: 0, verbal1: 12, verbal2: 15, quant1: 12, quant2: 15 };

export const formParts = (parts: MockPartName[] = ['essay', 'verbal1', 'verbal2', 'quant1', 'quant2']) =>
  parts.map((part) => ({ part, questions: COUNTS[part], timeLimitSeconds: LIMITS[part] }));

export function mockCatalog(over: Partial<MockCatalog> = {}): MockCatalog {
  return schemas.MockCatalog.parse({ forms: [{ id: FORM_ID, title: 'Practice Test 1', parts: formParts() }, { id: 'dev-practice-2', title: 'Practice Test 2', parts: formParts() }], attempts: [], ...over });
}

/**
 * Законченные попытки для «Прогресса» и «Истории» (#65): полный пробник с оценкой (новее) и эссе без оценки баллов
 * (старше). По порядку от новой к старой, как отдаёт сервер.
 */
export const FINISHED_ATTEMPTS: MockCatalog['attempts'] = [
  { id: '00000000-0000-4000-8000-0000000007a1', formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: new Date(2026, 11, 2, 10, 0).toISOString(),
    finishedAt: new Date(2026, 11, 2, 12, 0).toISOString(), abandoned: false, verbal: { point: 156, low: 152, high: 160 }, quant: { point: 158, low: 155, high: 162 } },
  { id: '00000000-0000-4000-8000-0000000007a2', formId: 'dev-practice-2', title: 'Practice Test 2', scope: 'essay', startedAt: new Date(2026, 10, 20, 10, 0).toISOString(),
    finishedAt: new Date(2026, 10, 20, 10, 30).toISOString(), abandoned: false },
];

/** Задание секции: выбор одного варианта из трёх, верный — A (в review). Quant — сравнение величин. */
export function examQuestion(position: number, part: MockPartName, over: Partial<ExamQuestion> = {}): ExamQuestion {
  const quant = part.startsWith('quant');
  return schemas.ExamQuestion.parse({ id: `00000000-0000-4000-8000-${String(100000000000 + position + (quant ? 500 : 0) + (part.endsWith('2') ? 100 : 0))}`,
    questionType: quant ? 'quantitative_comparison' : 'text_completion', section: quant ? 'quant' : 'verbal',
    prompt: quant ? '' : `Question ${position + 1} ___.`, groups: [{ options: [{ id: 'A', text: quant ? 'Quantity A is greater.' : 'alpha' }, { id: 'B', text: quant ? 'Quantity B is greater.' : 'beta' }, { id: 'C', text: quant ? 'The two quantities are equal.' : 'gamma' }] }],
    selectCount: 1, ...(quant && { quantityA: `${position} + 1`, quantityB: `${position + 2}` }), ...over });
}

export function review(over: Partial<MockReview> = {}): MockReview {
  return { topicId: 'contrast', topicTitle: { ru: 'Контраст', en: 'Contrast' }, difficulty: 'medium', answer: ['A'],
    explanation: { solution: { ru: '*Ключ* — A.', en: '*Key* is A.' }, options: [{ optionId: 'B', text: { ru: 'B не подходит.', en: 'B does not fit.' } }] }, correct: false, ...over };
}

export const answer = (position: number, over: Partial<MockGivenAnswer> = {}): MockGivenAnswer =>
  ({ position, optionIds: ['A'], flagged: false, answeredAt: new Date().toISOString(), elapsedMs: 20_000, ...over });

export function items(part: MockPartName, count = COUNTS[part], extra: (position: number) => Partial<MockItem> = () => ({})): MockItem[] {
  return Array.from({ length: count }, (_, position) => ({ position, question: examQuestion(position, part), ...extra(position) }));
}

/** Идущая часть: старт сейчас по часам сервера, дедлайн — через лимит (или через remainingSeconds). */
export function activePart(part: MockPartName, over: Partial<MockPart> & { remainingSeconds?: number } = {}): MockPart {
  const { remainingSeconds, ...rest } = over;
  const now = Date.now();
  const left = remainingSeconds ?? LIMITS[part];
  return { part, status: 'active', timeLimitSeconds: LIMITS[part], questions: COUNTS[part], timedOut: false, ...(part !== 'essay' && { stage: 's1' }),
    startedAt: new Date(now - (LIMITS[part] - left) * 1000).toISOString(), deadline: new Date(now + left * 1000).toISOString(),
    ...(part === 'essay' ? { essay: { claim: 'Cities should spend more on ordinary streets.', instructions: 'Discuss the extent to which you agree.', body: '', revision: 0 } } : { items: items(part) }), ...rest };
}

export function pendingPart(part: MockPartName, over: Partial<MockPart> = {}): MockPart {
  return { part, status: 'pending', timeLimitSeconds: LIMITS[part], questions: COUNTS[part], timedOut: false, ...over };
}

export function finishedPart(part: MockPartName, over: Partial<MockPart> = {}): MockPart {
  const active = activePart(part);
  return { ...active, status: 'finished', finishedAt: new Date().toISOString(), ...(part !== 'essay' && { items: items(part, COUNTS[part], (position) => ({ review: review({ correct: position % 2 === 0 }) })) }), ...over };
}

export function mockAttempt(over: Partial<MockAttempt> = {}): MockAttempt {
  return schemas.MockAttempt.parse({ id: ATTEMPT_ID, formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: new Date(Date.now() - 60_000).toISOString(),
    abandoned: false, serverNow: new Date().toISOString(), parts: [activePart('essay'), pendingPart('verbal1'), pendingPart('verbal2'), pendingPart('quant1'), pendingPart('quant2')], ...over });
}

export function mockResult(over: Partial<MockResult> = {}): MockResult {
  return schemas.MockResult.parse({ attemptId: ATTEMPT_ID, formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: '2026-10-02T09:00:00Z', finishedAt: '2026-10-02T11:00:00Z',
    durationSeconds: 7080, abandoned: false, percentiles: { id: 'ets-2026-27', windowStart: '2022-07-01', windowEnd: '2025-06-30' },
    measures: [{ measure: 'verbal', correct: 19, total: 27, careless: false, repeat: false, score: { point: 154, low: 146, high: 162, percentileLow: 27, percentileHigh: 90 } },
      { measure: 'quant', correct: 21, total: 27, careless: false, repeat: false, score: { point: 160, low: 153, high: 167, percentileLow: 0, percentileHigh: 0 } }],
    essay: { words: 312 }, ...over });
}

type Handler = (req: Request) => Response | Promise<Response>;
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Сервер пробника по договору с состоянием: старт части раскрывает её вопросы, конец закрывает с разбором, последняя
 * часть заканчивает попытку. Ответы, тексты эссе и концы частей запоминаются для проверок.
 */
export function mockServer(initial: MockAttempt = mockAttempt({ parts: [pendingPart('essay'), pendingPart('verbal1'), pendingPart('verbal2'), pendingPart('quant1'), pendingPart('quant2')] })) {
  let current = initial;
  const sent = { answers: [] as MockGivenAnswer[], essays: [] as { body: string; savedAt: string }[], finishes: [] as { part: MockPartName; finishedAt: string; timedOut: boolean }[], starts: [] as MockPartName[] };
  const base = `/api/mocks/attempts/${current.id}`;
  const view = () => ({ ...current, serverNow: new Date().toISOString() });
  const update = (part: MockPartName, change: (p: MockPart) => MockPart) => { current = { ...current, parts: current.parts.map((p) => p.part === part ? change(p) : p) }; };
  const handlers: Record<string, Handler> = {
    'POST /api/mocks/attempts': () => respond(view(), 201),
    [`GET ${base}`]: () => respond(view()),
    [`POST ${base}/abandon`]: () => { current = { ...current, finishedAt: new Date().toISOString(), abandoned: true }; return respond(view()); },
    [`PUT ${base}/essay`]: async (req) => { sent.essays.push(await req.json() as { body: string; savedAt: string }); return respond({ revision: sent.essays.length }); },
  };
  for (const part of ['essay', 'verbal1', 'verbal2', 'quant1', 'quant2'] as const) {
    handlers[`POST ${base}/parts/${part}/start`] = () => { sent.starts.push(part); update(part, () => activePart(part)); return respond(view()); };
    handlers[`POST ${base}/parts/${part}/answers`] = async (req) => { sent.answers.push(...(await req.json() as { answers: MockGivenAnswer[] }).answers); return new Response(null, { status: 204 }); };
    handlers[`POST ${base}/parts/${part}/finish`] = async (req) => {
      const body = await req.json() as { finishedAt: string; timedOut: boolean };
      sent.finishes.push({ part, ...body });
      update(part, () => finishedPart(part, { timedOut: body.timedOut }));
      if (current.parts.at(-1)?.part === part) current = { ...current, finishedAt: new Date().toISOString() };
      return respond(view());
    };
  }
  return { handlers, sent, get attempt() { return current; }, set attempt(next: MockAttempt) { current = next; } };
}
