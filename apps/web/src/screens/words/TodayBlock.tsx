import type { Exam } from '@greprep/api-client';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n/i18n';
import { useActiveWordSession, useWordsToday } from '../../learn/hooks';
import { progress } from '../../learn/plan';
import styles from '../screens.module.css';

/**
 * W1 — «N слов на сегодня» на вкладке «Слова» (решение Даши 07.12.2026): число — слова со сроком повторения. Повторять
 * нечего, а новые есть — блок зовёт учить новые; нет ни того, ни другого — режима не видно. Незаконченное занятие на
 * этом устройстве продолжается, а не начинается заново. Без ответа сервера блок молчит: словарь ниже и так скажет про сеть.
 */
export function TodayBlock({ exam }: { exam: Exam }) {
  const { t } = useI18n();
  const today = useWordsToday(exam);
  const active = useActiveWordSession(exam);
  if (active) {
    const step = progress(active);
    return <section className={styles.today} aria-labelledby="words-today">
      <h2 id="words-today" className={styles.todayTitle}>{t.learn.todayUnfinished}</h2>
      <p className={styles.todayNote}>{t.learn.progress(step.position, step.total)}</p>
      <Link to="/learn/session/$sessionId" params={{ sessionId: active.session.id }} className={styles.todayAction}>{t.learn.continue}</Link>
    </section>;
  }
  const counts = today.data;
  if (!counts || counts.due === 0 && counts.newAvailable === 0) return null;
  return <section className={styles.today} aria-labelledby="words-today">
    {counts.due > 0
      ? <h2 id="words-today" className={styles.todayCount}><b>{counts.due}</b> <span>{t.learn.todayDue(counts.due)}</span></h2>
      : <><h2 id="words-today" className={styles.todayTitle}>{t.learn.todayNew}</h2><p className={styles.todayNote}>{t.learn.todayNewNote}</p></>}
    <Link to="/learn" className={styles.todayAction}>{t.learn.start}</Link>
  </section>;
}
