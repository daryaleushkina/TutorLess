// «Тренировка из истории» (G8): итог законченной тренировки, как R15, — «8 из 10 верно», темы со счётом,
// «Повторить ошибки» — и все вопросы; вопрос открывает разбор (решение Даши 05.12.2026). Тренировки может не быть на
// устройстве: её берёт с сервера useStoredTraining, состояния — те же, что у разборов (ReadTraining).
import type { Section } from '@greprep/api-client';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useId } from 'react';
import { BackIcon, CheckIcon, ChevronRightIcon, CrossIcon, MinusIcon } from '../../components/icons';
import { StatusScreen } from '../../components/StatusScreen';
import { useI18n } from '../../i18n/i18n';
import { useShell } from '../../shellContext';
import { useBackButton } from '../../telegram/hooks';
import { answerFormat } from '../../training/answerFormats';
import { useRepeatMistakes, useStoredTraining, useTrainingStorage } from '../../training/hooks';
import type { StoredTraining } from '../../training/model';
import { trainingRepository } from '../../training/repository';
import { TrainingRules } from '../../training/rules';
import styles from '../screens.module.css';
import { historyTitle, historyWhen, sectionNameLang } from './progress';
import { useToday } from './useToday';
import { isRetrying } from '../../heldError';

type Outcome = 'correct' | 'wrong' | 'unanswered';

export function HistoryTrainingScreen() {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const { trainingId } = useParams({ from: '/app/tabs/progress/history/$trainingId' });
  const { section, from } = useSearch({ from: '/app/tabs/progress/history/$trainingId' });
  // «Назад» — туда, откуда открыли: на «Прогресс» (G1) или во «Всю историю» с тем же фильтром (макет G8: «Назад —
  // История»), а не шаг по истории браузера: туда же возвращает и разбор вопроса.
  const back = from === 'progress' ? { to: '/progress', search: {} } as const : { to: '/progress/history', search: section ? { section } : {} } as const;
  const origin = from ?? section ?? 'all';
  useBackButton(shell === 'telegram' ? () => void navigate(back) : null);
  // Законченную копию не сверяем; незаконченную здесь могли закончить на другом устройстве — refresh.
  const training = useStoredTraining(trainingId, true, true);
  const storage = useTrainingStorage();
  // Те же состояния, что у ReadTraining. Свой код, а не сам ReadTraining: он из пакета тренировки, а пакет разделов
  // может статически тянуть только то, что уже загружено с первым экраном (sections.build.test.ts).
  const state = storage === 'blocked' ? <StatusScreen live title={t.training.training_updating_title} text={t.training.training_updating_message}
    action={{ label: t.training.training_retry, onClick: trainingRepository.retryStorage }} />
    : storage === 'unavailable' ? <StatusScreen title={t.training.training_storage_title} text={t.training.training_storage_message} />
      : training.isPending ? <p role="status" className={styles.wordsNotice}>{t.home.loading}</p>
        : training.offline || training.failed ? <StatusScreen live title={training.offline ? t.home.offlineTitle : t.home.failedTitle}
          text={training.offline ? t.home.offlineText : t.home.failedText} retry={{ retrying: isRetrying(training), onRetry: () => void training.refetch() }} />
          : !training.data ? <StatusScreen title={t.training.training_missing_title} text={t.training.training_missing_message} /> : null;
  // Незаконченную открывает сессия (решение Даши 17.11.2026): продолжение или закрытие по лимиту, как из строки истории.
  if (!state && training.data && !training.data.finish) return <Navigate to="/training/$trainingId" params={{ trainingId }} replace />;
  return <div className={`${styles.progress} ${styles.historyItem}`}>
    {shell === 'site' && <Link {...back} className={styles.wordsBack}><BackIcon />{t.back}</Link>}
    {state ?? (training.data && <HistoryTraining training={training.data} origin={origin} />)}
  </div>;
}

function HistoryTraining({ training, origin }: { training: StoredTraining; origin: Section | 'all' | 'progress' }) {
  const { t, locale } = useI18n();
  const today = useToday();
  const topicsHeading = useId();
  const questionsHeading = useId();
  const { session } = training;
  const result = TrainingRules.result(training);
  const repeat = useRepeatMistakes(training);
  const minutes = TrainingRules.summaryMinutes(result.durationSeconds).minutes;
  const meta = [historyWhen(session.startedAt, today, locale, t), session.mode === 'check' ? t.training.mode_check : t.training.mode_practice, t.home.duration(minutes)].join(' · ');
  const outcome = (position: number): Outcome => {
    const item = session.items[position]!;
    const answer = training.answers[String(position)];
    const format = answerFormat(item.question);
    return format?.isCorrect(item.question, answer) ? 'correct' : !answer || !format?.decode(answer).some(Boolean) ? 'unanswered' : 'wrong';
  };
  const single = session.questionTypes.length === 1;
  // data-two-columns снимает с колонки вкладки предел ширины текста на широком сайте, как у сетки G1.
  return <div className={styles.historyItemGrid} data-section={session.section} data-two-columns>
    <section className={styles.historyHead}>
      <h1 className={styles.title} lang={single ? 'en' : sectionNameLang(session.section)}>{historyTitle(session, t)}</h1>
      <p className={styles.historyMeta}><span className={styles.progressDot} aria-hidden="true" /><span>
        <span lang={sectionNameLang(session.section)}>{t.sections[session.section]}</span> · {meta}</span></p>
      <p className={styles.historyScore}><strong>{result.correct}</strong> <span>{t.training.summary_of(result.total)} {t.training.review_correct}</span></p>
      {/* Отметки по вопросам, как в итоге R15: галочка и крестик, а не только цвет («Правило двух цветов ответа»,
          DESIGN.md главнее макета); без ответа — пустой контур. Для глаза: диктору то же скажет список «Вопросы». */}
      <ol className={styles.historyMarks} aria-hidden="true">{session.items.map((item) => {
        const state = outcome(item.position);
        return <li key={item.position} data-outcome={state}>{state === 'correct' ? <CheckIcon /> : state === 'wrong' ? <CrossIcon /> : null}</li>;
      })}</ol>
      <section className={styles.historyTopics} aria-labelledby={topicsHeading}>
        <h2 id={topicsHeading}>{t.training.topics_title}</h2>
        <ul>{TrainingRules.topicScores(training).map((topic) => <li key={topic.topicId}>
          <span>{topic.title[locale]}</span><b>{t.progress.topicScore(topic.correct, topic.total)}</b>
        </li>)}</ul>
      </section>
      {training.finish?.timedOut && <p className={styles.historyNote}>{t.training.summary_timed_out}</p>}
      {/* Ошибок нет — как в итоге R15: одна строка вместо кнопки. */}
      {repeat.request ? <div className={styles.historyRepeat}>
        <button type="button" className={styles.historyAction} disabled={repeat.disabled} aria-busy={repeat.busy} onClick={() => void repeat.start()}>
          {repeat.busy ? t.training.builder_starting : t.progress.repeatMistakes(t.training.questionsCount(repeat.request.count))}
        </button>
        {repeat.note && <p role="status" className={styles.historyNote}>{repeat.note}</p>}
      </div> : !result.unanswered && <p className={styles.historyNote}>{t.training.summary_perfect}</p>}
    </section>
    <section className={styles.historyQuestions} aria-labelledby={questionsHeading}>
      <h2 id={questionsHeading}>{t.progress.questions}</h2>
      <ol>{session.items.map(({ position, question }) => {
        const state = outcome(position);
        return <li key={position}>
          <Link to="/training/$trainingId/review/$position" params={{ trainingId: session.id, position }} search={{ filter: 'all', history: origin }} className={styles.historyQuestion}>
            {/* Диктору — «Вопрос 3, неверно, Контраст»: номер и отметка видны глазу без слов. */}
            <span className={styles.historyNumber}><span className="visually-hidden">{t.training.review_question(position + 1)}</span><span aria-hidden="true">{position + 1}</span></span>
            <span className={styles.historyOutcome} data-outcome={state}>{state === 'correct' ? <CheckIcon /> : state === 'wrong' ? <CrossIcon /> : <MinusIcon />}
              <span className="visually-hidden">{`, ${state === 'correct' ? t.training.review_correct : state === 'wrong' ? t.training.review_wrong : t.training.review_unanswered}, `}</span></span>
            <span className={styles.historyTopic}>{question.topicTitle[locale]}</span>
            <ChevronRightIcon />
          </Link>
        </li>;
      })}</ol>
    </section>
  </div>;
}
