// Эссе для тестов: эссе, оценка, темы и сервер по договору с состоянием (проверяет та же схема Zod, что в бою).
import { schemas, type Essay, type EssayScore, type EssayQuota, type EssayRewrite, type EssayTip } from '@greprep/api-client';
import { countWords } from '../essay/rules';
import { apiError, json, QUOTA, type Handler } from './app';

export const ESSAY_ID = '00000000-0000-4000-8000-0000000000e1';
export const CLAIM = 'A city that closes its center to cars becomes a better place to live for everyone.';
export const INSTRUCTIONS = 'Write a response in which you discuss the extent to which you agree or disagree with the statement.';
/** Три абзаца: совет о мысли — к последнему, о связности и языке — к первому (как у подмены сервера). */
export const BODY = [
  'Closing a city center to cars is usually presented as simple gain: cleaner air and quieter streets.',
  'The strongest case for the claim is what happens to public space when people stay.',
  'In the end, closing a center to cars makes a city better for most of its residents.',
].join('\n\n');

export const TIPS: EssayTip[] = [
  { kind: 'argument', title: 'Пример общий, а не конкретный', quote: 'In the end, closing a center', body: 'Назовите один город и что там изменилось.', paragraph: 2, more: 0 },
  { kind: 'coherence', title: 'Вывод повторяет вступление', quote: 'Closing a city center', body: 'Закончите тем, что следует из доводов.', paragraph: 0, more: 0 },
  { kind: 'language', title: 'Пропущен артикль', quote: 'as simple gain', body: 'Нужен артикль: a simple gain.', paragraph: 0, more: 4 },
];

export function essay(over: Partial<Essay> = {}): Essay {
  // Начали полминуты назад: на таймере «29:…», минут письма — одна. Новое эссе сервер отдаёт с отметкой сохранения на
  // нижней границе (начало минус сутки): первое сохранение по отстающим часам устройства не проигрывает.
  const started = Date.now() - 30_000;
  return schemas.Essay.parse({ id: ESSAY_ID, kind: 'training', topicId: 'dev-car-free-centers', claim: CLAIM, instructions: INSTRUCTIONS, body: '', revision: 1, timed: true,
    startedAt: new Date(started).toISOString(), savedAt: new Date(started - 86_400_000).toISOString(), words: 0, evaluating: false, rewrites: [], ...over });
}

export function evaluation(over: Partial<EssayScore> = {}): EssayScore {
  const body = over.body ?? BODY;
  return schemas.EssayScore.parse({ id: '00000000-0000-4000-8000-0000000000f1', essayId: ESSAY_ID, createdAt: new Date().toISOString(), body, words: countWords(body),
    band: { low: 3.5, high: 4.5, nearest: 4 }, tips: TIPS, minutes: 34, overTime: true, ...over });
}

export const scored = (over: Partial<Essay> = {}, evaluated: Partial<EssayScore> = {}) => essay({ body: BODY, words: countWords(BODY), evaluation: evaluation(evaluated), ...over });

export const rewrite = (over: Partial<EssayRewrite> = {}): EssayRewrite => ({ id: '00000000-0000-4000-8000-0000000000f2', paragraph: 2,
  before: 'In the end, closing a center to cars makes a city better for most of its residents.',
  after: 'In the end, Pontevedra shows that a closed center works when deliveries keep their hours.',
  comment: 'Теперь пример конкретный.', applied: 'yes', createdAt: new Date().toISOString(), ...over });

export const less = (quota: EssayQuota, n = 1): EssayQuota => ({ ...quota, used: quota.used + n, remaining: quota.remaining - n });

/**
 * Сервер эссе по договору: сохранения, оценка и правка абзаца меняют эссе и лимит; что пришло — в sent.
 * Ответы можно подменить в тесте поверх handlers.
 */
export function essayServer(initial: Essay = essay(), quota: EssayQuota = QUOTA) {
  let current: Essay & { revision: number } = { ...initial, revision: initial.revision ?? 1 };
  let left = quota;
  const sent = { saves: [] as { body: string; savedAt: string; keepalive: boolean; ifMatch: string | null }[], evaluations: [] as unknown[], rewrites: [] as unknown[] };
  const base = `/api/essays/${current.id}`;
  const handlers: Record<string, Handler> = {
    'GET /api/essays': () => json({ items: [], quota: left }),
    [`GET ${base}`]: () => json(current),
    [`PUT ${base}/body`]: async (req) => {
      const body = schemas.EssayBody.parse(await req.json());
      const ifMatch = req.headers.get('If-Match');
      sent.saves.push({ ...body, keepalive: req.keepalive, ifMatch });
      // Как сервер: с If-Match — только поверх той же версии (иначе 412), без него — самый поздний текст по savedAt.
      if (ifMatch !== null && ifMatch !== `"${current.revision}"`) {
        return apiError(412, 'essay_revision_conflict');
      }
      if (ifMatch !== null || Date.parse(body.savedAt) >= Date.parse(current.savedAt)) {
        const changed = body.body !== current.body;
        const savedAt = ifMatch !== null && Date.parse(current.savedAt) > Date.parse(body.savedAt) ? current.savedAt : body.savedAt;
        current = { ...current, body: body.body, savedAt, words: countWords(body.body), revision: current.revision + (changed ? 1 : 0) };
      }
      // Как сервер: без If-Match — 204 без тела (установленные приложения), с ним — 200 с версией.
      if (ifMatch === null) return new Response(null, { status: 204 });
      return json(schemas.EssaySaved.parse({ revision: current.revision, savedAt: current.savedAt }));
    },
    [`POST ${base}/evaluate`]: async (req) => {
      sent.evaluations.push(await req.json());
      left = less(left);
      current = { ...current, evaluation: evaluation({ body: current.body }), rewrites: [] };
      return json({ evaluation: current.evaluation, quota: left });
    },
    [`POST ${base}/rewrites`]: async (req) => {
      const request = schemas.EssayRewriteRequest.parse(await req.json());
      sent.rewrites.push(request);
      left = less(left);
      const paragraphs = current.body.split('\n\n');
      const done = rewrite({ paragraph: request.paragraph, before: paragraphs[request.paragraph]!, after: request.text });
      paragraphs[request.paragraph] = request.text;
      current = { ...current, body: paragraphs.join('\n\n'), revision: current.revision + 1, rewrites: [...current.rewrites, done] };
      return json({ rewrite: done, body: current.body, revision: current.revision, quota: left });
    },
  };
  /** Другое устройство записало свой текст: новая версия на сервере. */
  const elsewhere = (body: string) => { current = { ...current, body, words: countWords(body), revision: current.revision + 1, savedAt: new Date().toISOString() }; };
  return { handlers, sent, current: () => current, elsewhere };
}
