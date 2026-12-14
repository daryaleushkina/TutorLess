// X3 — эссе пробника: тема Analyze an Issue, поле, счётчик слов, таймер. Текст пишется на устройство почти сразу,
// на сервер — с паузой ~2 с и при уходе; оценка — позже, отдельной задачей (решение Даши 07.12.2026).
import type { MockPart } from '@greprep/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OfflineIcon } from '../components/icons';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { SessionFooter } from '../training/SessionFooter';
import { TrainingSheet } from '../training/TrainingSheet';
import { useOnline } from '../useOnline';
import { ExamBar, LeaveSheet } from './ExamBar';
import { EXAM_TEXT } from './examText';
import { ESSAY_MAX_LENGTH, type StoredMock } from './model';
import { mockRepository } from './repository';
import { countWords, PART_NAMES, remainingSeconds } from './rules';
import styles from './Mock.module.css';

const LOCAL_DELAY_MS = 400;
const SEND_DELAY_MS = 2000;

export function EssayPart({ stored, part, now }: { stored: StoredMock; part: MockPart; now: number }) {
  const navigate = useNavigate();
  const { shell } = useShell();
  const online = useOnline();
  const text = EXAM_TEXT;
  const id = stored.attempt.id;
  const remaining = remainingSeconds(part, stored.offsetMs, now);
  const expired = remaining === 0;
  const [body, setBody] = useState(stored.essay?.body ?? '');
  const [sheet, setSheet] = useState<'leave' | 'end'>();
  const [failed, setFailed] = useState(false);
  const latestBody = useRef(body);
  const savedBody = useRef(body);
  const localTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const finishing = useRef(false);
  /**
   * Запись последнего текста на устройство; send — сразу поставить отправку (уход, конец части). false — текст не
   * записался: ошибка уже на экране, а текст остаётся в поле для повтора.
   */
  const save = (send: boolean): Promise<boolean> => {
    clearTimeout(localTimer.current);
    const value = latestBody.current;
    const write = value === savedBody.current ? Promise.resolve() : mockRepository.essay(id, value).then(() => { savedBody.current = value; setFailed(false); });
    return write.then(() => { if (send) { clearTimeout(sendTimer.current); mockRepository.requestSync(); } return true; }, () => { setFailed(true); return false; });
  };
  // После конца времени поле только для чтения: изменений уже не будет.
  const change = (value: string) => {
    latestBody.current = value; setBody(value);
    clearTimeout(localTimer.current); localTimer.current = setTimeout(() => void save(false), LOCAL_DELAY_MS);
    clearTimeout(sendTimer.current); sendTimer.current = setTimeout(() => void save(true), SEND_DELAY_MS);
  };
  const end = (timedOut: boolean) => {
    if (finishing.current) return;
    finishing.current = true;
    // Текст, набранный до конца времени, — в очередь раньше конца части. Не записался — часть не заканчивается: конец
    // ушёл бы без последнего текста, и тот пропал бы насовсем. Экран остаётся с ошибкой, конец можно повторить.
    void save(false).then(async (saved) => {
      if (!saved) { finishing.current = false; return; }
      await mockRepository.finish(id, 'essay', timedOut);
    }).catch(() => { finishing.current = false; setFailed(true); });
  };
  // Копия обновилась (сверка с сервером, другая вкладка): текст другого устройства — в поле, если здесь нет набора,
  // ещё не записанного на устройство (печатается, запись в пути или не удалась): его сверка не затирает.
  const storedBody = stored.essay?.body ?? '';
  useEffect(() => {
    if (latestBody.current !== savedBody.current || latestBody.current === storedBody) return;
    latestBody.current = storedBody; savedBody.current = storedBody; setBody(storedBody);
  }, [storedBody]);
  const latest = useRef({ save, end });
  useLayoutEffect(() => { latest.current = { save, end }; });
  useEffect(() => { if (expired) latest.current.end(true); }, [expired]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') void latest.current.save(true); };
    const leaving = () => void latest.current.save(true);
    document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', leaving);
    return () => {
      document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', leaving);
      clearTimeout(sendTimer.current);
      void latest.current.save(true);
    };
  }, []);
  useBackButton(shell === 'telegram' && !sheet ? () => setSheet('leave') : null);
  const words = countWords(body);
  const essay = part.essay;
  return <FocusLayout training wide session footer={<SessionFooter><div lang="en" className={styles.en}>
    {failed && <p role="alert" className={styles.error}>{text.saveFailed}</p>}
    <TrainingActions primary={{ text: text.next, disabled: expired, onClick: () => setSheet('end') }} />
  </div></SessionFooter>}>
    <div className={`${styles.screen} ${styles.part}`} data-section="essay" lang="en">
      <ExamBar part="essay" label={PART_NAMES.essay} remaining={remaining} onClose={() => setSheet('leave')} />
      {!online && <p className={styles.notice} role="status"><OfflineIcon />{text.offline}</p>}
      <div className={styles.write}>
        <section className={styles.prompt}>
          <h1 className={styles.claim}>“{essay?.claim}”</h1>
          <p className={styles.instructions}>{essay?.instructions}</p>
        </section>
        <section className={styles.editor}>
          <textarea className={styles.field} aria-label={text.essayLabel} value={body} readOnly={expired} maxLength={ESSAY_MAX_LENGTH} spellCheck={false} autoCapitalize="sentences"
            onChange={(event) => change(event.target.value)} onBlur={() => void save(false)} />
          <p className={styles.count}>{text.words(words)}</p>
        </section>
      </div>
      {sheet === 'leave' && <LeaveSheet onStay={() => setSheet(undefined)} onLeave={() => { setSheet(undefined); void save(true); void navigate({ to: '/exam' }); }} />}
      {sheet === 'end' && <TrainingSheet title={text.endSectionTitle} onClose={() => setSheet(undefined)}>
        <p>{text.endSectionText(0)}</p>
        <TrainingActions secondary={{ text: text.keepWorking, disabled: false, onClick: () => setSheet(undefined) }} primary={{ text: text.endSection, disabled: false, onClick: () => { setSheet(undefined); end(false); } }} />
      </TrainingSheet>}
    </div>
  </FocusLayout>;
}
