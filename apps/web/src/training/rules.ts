import type { LocalizedText, TrainingRequest } from '@greprep/api-client';
import type { StoredTraining } from './model';
import { answerFormat } from './answerFormats';
import { ChoiceRules } from './choiceRules';

/**
 * hasTheory — у темы есть статья теории (R18): в «Что повторить» тема ведёт на неё. Берётся из hasTheory заданий темы и
 * пишется, только когда есть: итоги общего договора (api/conformance/training-rules.json) этого поля не знают.
 */
export interface TopicReview { topicId: string; title: LocalizedText; mistakes: number; positions: number[]; hasTheory?: true; theoryMinutes?: number }
export interface TopicScore { topicId: string; title: LocalizedText; correct: number; total: number }

export const TrainingRules = {
  repeatCount: (mistakes: number) => Math.min(10, Math.max(5, mistakes * 2)),
  timeLimitSeconds: (count: number, paceSeconds: number) => count * paceSeconds,
  ...ChoiceRules,
  remainingSeconds(training: StoredTraining, nowMillis: number): number | undefined {
    const limit = training.session.timeLimitSeconds;
    if (training.session.mode !== 'check' || limit === undefined) return undefined;
    return Math.max(0, limit - Math.trunc((nowMillis - training.startedAtMillis) / 1000));
  },
  durationSeconds(training: StoredTraining): number {
    if (!training.finish) return 0;
    const seconds = Math.max(0, Math.trunc((Date.parse(training.finish.finishedAt) - training.startedAtMillis) / 1000));
    return training.session.mode === 'check' && training.session.timeLimitSeconds !== undefined ? Math.min(seconds, training.session.timeLimitSeconds) : seconds;
  },
  summaryMinutes(durationSeconds: number, limitSeconds?: number) {
    const limitMinutes = limitSeconds === undefined ? undefined : Math.ceil(limitSeconds / 60);
    const minutes = Math.max(1, Math.round(durationSeconds / 60));
    return { minutes: limitMinutes === undefined ? minutes : Math.min(minutes, limitMinutes), limitMinutes };
  },
  result(training: StoredTraining) {
    const timedOut = training.session.mode === 'check' && training.finish?.timedOut === true;
    let correct = 0;
    let unanswered = 0;
    const byTopic = new Map<string, TopicReview>();
    for (const item of training.session.items) {
      const answer = training.answers[String(item.position)];
      const format = answerFormat(item.question);
      if (format?.isCorrect(item.question, answer)) { correct++; continue; }
      if (!answer || !format?.decode(answer).some(Boolean)) { unanswered++; if (timedOut && !answer?.dontKnow) continue; }
      const q = item.question;
      const previous = byTopic.get(q.topicId);
      // Минуты чтения — у задания с теорией; сессия, сохранённая до theoryMinutes, — без них (строка без минут).
      const minutes = q.hasTheory && q.theoryMinutes !== undefined ? { theoryMinutes: q.theoryMinutes } : {};
      if (previous) {
        previous.mistakes++; previous.positions.push(item.position);
        if (q.hasTheory) Object.assign(previous, { hasTheory: true }, previous.theoryMinutes === undefined && minutes);
      } else byTopic.set(q.topicId, { topicId: q.topicId, title: q.topicTitle, mistakes: 1, positions: [item.position], ...(q.hasTheory && { hasTheory: true as const }), ...minutes });
    }
    // Равные темы остаются в порядке вопросов, как в Android и общем договоре.
    const review = [...byTopic.values()].sort((a, b) => b.mistakes - a.mistakes).slice(0, 3);
    return { correct, total: training.session.items.length, unanswered, durationSeconds: this.durationSeconds(training), review };
  },
  /**
   * Все темы тренировки со счётом «2 из 4» (G8): верных из всех вопросов темы. Сначала темы с бо́льшим числом
   * неверных, равные — в порядке вопросов, как «Что повторить» в итоге.
   */
  topicScores(training: StoredTraining): TopicScore[] {
    const topics = new Map<string, TopicScore>();
    for (const item of training.session.items) {
      const q = item.question;
      const topic = topics.get(q.topicId) ?? { topicId: q.topicId, title: q.topicTitle, correct: 0, total: 0 };
      topic.total++;
      if (answerFormat(q)?.isCorrect(q, training.answers[String(item.position)])) topic.correct++;
      topics.set(q.topicId, topic);
    }
    return [...topics.values()].sort((a, b) => (b.total - b.correct) - (a.total - a.correct));
  },
  /**
   * «Повторить ошибки»: новая «Практика» по темам ошибок этой тренировки (итог R15 и тренировка из истории G8).
   * Ошибок для повторения нет — undefined.
   */
  repeatRequest(training: StoredTraining): TrainingRequest | undefined {
    const { review } = this.result(training);
    if (!review.length) return undefined;
    const { session } = training;
    return { exam: session.exam ?? 'gre', section: session.section, questionTypes: session.questionTypes, mode: 'practice',
      count: this.repeatCount(review.reduce((sum, topic) => sum + topic.mistakes, 0)), topicIds: review.map((topic) => topic.topicId) };
  },
};
