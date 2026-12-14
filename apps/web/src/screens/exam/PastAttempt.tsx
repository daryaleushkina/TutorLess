// Строка законченной попытки пробника: название формы, дата, часть и примерные баллы V/Q с пометкой «наша оценка»; ведёт
// к итогу X7. Общая для вкладки «Экзамен», «Прогресса» и «Всей истории» (#65), чтобы попытка выглядела одинаково везде.
import type { MockAttemptBrief, MockCatalog, MockScoreRange } from '@greprep/api-client';
import { Link } from '@tanstack/react-router';
import { ChevronRightIcon } from '../../components/icons';
import type { Dict } from '../../i18n/dict';
import { useI18n } from '../../i18n/i18n';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';

const range = (score: MockScoreRange) => `${score.low}–${score.high}`;

/** Название формы: RU — «Пробный экзамен N» по порядку форм каталога, EN — название с сервера; формы нет — как пришло. */
export function mockFormTitle(catalog: MockCatalog | undefined, formId: string, title: string, t: Dict): string {
  const index = catalog?.forms.findIndex((form) => form.id === formId) ?? -1;
  return index === -1 ? title : t.mock.formTitle(index + 1, title);
}

/** Законченные попытки, новые сверху (порядок каталога). */
export const finishedAttempts = (catalog: MockCatalog | undefined) => catalog?.attempts.filter((attempt) => attempt.finishedAt) ?? [];

export function PastAttempt({ attempt, title }: { attempt: MockAttemptBrief; title: string }) {
  const { t, locale } = useI18n();
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(attempt.startedAt));
  const scores = [attempt.verbal && `V ${range(attempt.verbal)}`, attempt.quant && `Q ${range(attempt.quant)}`].filter(Boolean).join(' · ');
  return <Link to="/exam/mock/$attemptId/result" params={{ attemptId: attempt.id }} className={`${home.row} ${styles.pastAttempt}`}>
    <span className={styles.pastAttemptMain}>
      <span className={`${home.rowBody} ${styles.rowBodyFull}`}><b>{title}</b><small>{[date, attempt.scope !== 'full' && t.mock.attemptScope[attempt.scope]].filter(Boolean).join(' · ')}</small></span>
      <span className={`${home.stat} ${styles.examScore} ${styles.pastAttemptScore}`}>{scores ? <><b>{scores}</b><small>{t.mock.estimate}</small></> : <small>{t.mock.noEstimate}</small>}</span>
    </span>
    <ChevronRightIcon />
  </Link>;
}
