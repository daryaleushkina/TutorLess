// Строка истории — одна на «Прогрессе» (G1) и во «Всей истории» (G7): тип или раздел, подпись, счёт и куда ведёт.
import type { Section, TrainingHistoryItem } from '@greprep/api-client';
import { Link } from '@tanstack/react-router';
import { ChevronRightIcon } from '../../components/icons';
import { useI18n } from '../../i18n/i18n';
import styles from '../screens.module.css';
import { historyTitle, sectionNameLang } from './progress';

/**
 * Откуда открыли тренировку из истории: «Назад» из неё вернёт туда же — на «Прогресс» (G1) или во «Всю историю» с тем
 * же фильтром (G7).
 */
export type HistoryOrigin = { from: 'progress' } | { section?: Section };

export function HistoryRow({ item, meta, origin }: { item: TrainingHistoryItem; meta: string; origin: HistoryOrigin }) {
  const { t } = useI18n();
  const single = item.questionTypes.length === 1;
  const body = <>
    <span className={styles.progressDot} aria-hidden="true" />
    <span><b lang={single ? 'en' : sectionNameLang(item.section)}>{historyTitle(item, t)}</b><small>{meta}</small></span>
    {/* У незаконченной счёта нет: ход уже в подписи, а «3/10» рядом с «4 из 10» читалось бы как итог (решение Даши
        06.12.2026). */}
    {item.finishedAt && <span className={styles.progressResult}><span aria-hidden="true">{item.correct}/{item.size}</span><span className="visually-hidden">{t.progress.result(item.correct, item.size)}</span></span>}
    <ChevronRightIcon />
  </>;
  // Незаконченная открывается сессией (решение Даши 17.11.2026): ещё можно продолжить — продолжение, у «Проверки»
  // вышло время — экран сессии сам закроет её по лимиту и покажет итог. Законченная — итог с темами и вопросами (G8,
  // решение Даши 05.12.2026).
  return <li data-section={item.section}>{!item.finishedAt
    ? <Link to="/training/$trainingId" params={{ trainingId: item.id }} className={styles.progressRow}>{body}</Link>
    : <Link to="/progress/history/$trainingId" params={{ trainingId: item.id }} search={origin} className={styles.progressRow}>{body}</Link>}</li>;
}
