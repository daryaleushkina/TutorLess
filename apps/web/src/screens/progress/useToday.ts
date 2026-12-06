import { useEffect, useState } from 'react';

/**
 * «Сегодня» экрана «Прогресса» и истории. Местная дата меняется в полночь и при возврате на экран на следующий день
 * (вкладку оставили на ночь, мини-апп свернули): иначе календарь выделял бы вчерашний день, после конца месяца не
 * пускал бы в новый, а история подписывала бы вчерашние тренировки «Сегодня».
 */
export function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setToday((current) => { const now = new Date(); return now.toDateString() === current.toDateString() ? current : now; });
    const midnight = new Date(today); midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(refresh, midnight.getTime() - Date.now() + 1000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); };
  }, [today]);
  return today;
}
