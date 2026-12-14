// Попытка пробника: идущая часть (эссе X3 или секция X4–X5), пауза между частями (X6), конец — итог (X7).
// Время части идёт по часам сервера и не останавливается, пока человека нет: при возврате — тот же вопрос, если
// время осталось (решение Даши 07.12.2026).
import { isApiError, type MockPart } from '@greprep/api-client';
import { Navigate, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CheckIcon, OfflineIcon } from '../components/icons';
import { I18nProvider } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { useBackButton, useTrainingSwipes } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { SessionFooter } from '../training/SessionFooter';
import { TrainingSheet } from '../training/TrainingSheet';
import { useOnline } from '../useOnline';
import { EssayPart } from './EssayPart';
import { EXAM_TEXT } from './examText';
import { useMockRefresh, useStoredMock } from './hooks';
import type { StoredMock } from './model';
import { ExamHead, ExamState, PartMap } from './parts';
import { MockPendingError, mockRepository } from './repository';
import { attemptStage, hasPending, measureOf, PART_NAMES, partClosed } from './rules';
import { SectionPart } from './SectionPart';
import styles from './Mock.module.css';
import { isRetrying } from '../heldError';

export function AttemptScreen() {
  const { attemptId } = useParams({ from: '/app/exam/mock/$attemptId' });
  const navigate = useNavigate();
  const { shell } = useShell();
  const stored = useStoredMock(attemptId);
  useMockRefresh(attemptId);
  const ready = Boolean(stored.data);
  useBackButton(shell === 'telegram' && !ready ? () => void navigate({ to: '/exam' }) : null);
  // Экраны попытки — по-английски целиком, как на экзамене, включая подписи общих рендереров и калькулятора.
  return <I18nProvider locale="en">{stored.data ? <Attempt key={attemptId} stored={stored.data} /> : <FocusLayout training session><div className={styles.screen} lang="en">
    <ExamHead title={EXAM_TEXT.test} closeLabel={EXAM_TEXT.close} onClose={() => void navigate({ to: '/exam' })} />
    <ExamState storage={stored.storage} pending={stored.isPending} offline={stored.offline} failed={stored.failed} retry={{ retrying: isRetrying(stored), onRetry: () => void stored.refetch() }} />
  </div></FocusLayout>}</I18nProvider>;
}

/** Часы экрана: раз в секунду и сразу при возвращении на вкладку — фон и сон таймер не останавливают. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const interval = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick); window.addEventListener('pageshow', tick);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick); window.removeEventListener('pageshow', tick); };
  }, []);
  return now;
}

function Attempt({ stored }: { stored: StoredMock }) {
  const now = useNow();
  const { shell } = useShell();
  const stage = attemptStage(stored, now);
  // Случайный свайп не закрывает мини-апп посреди секции: время пошло бы без человека.
  useTrainingSwipes(shell === 'telegram' && (stage.kind === 'part' || stage.kind === 'expired'));
  if (stage.kind === 'done') return <Navigate to="/exam/mock/$attemptId/result" params={{ attemptId: stored.attempt.id }} replace />;
  if (stage.kind === 'between') return <Between stored={stored} next={stage.next} previous={stage.previous} />;
  return stage.part.part === 'essay' ? <EssayPart key="essay" stored={stored} part={stage.part} now={now} />
    : <SectionPart key={stage.part.part} stored={stored} part={stage.part} now={now} />;
}

/** X6 — между частями: карта, «Start» следующей части (только с сетью) и «End test». */
function Between({ stored, next, previous }: { stored: StoredMock; next: MockPart; previous?: MockPart }) {
  const navigate = useNavigate();
  const { shell } = useShell();
  const online = useOnline();
  const text = EXAM_TEXT;
  const id = stored.attempt.id;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const acting = useRef(false);
  const close = () => void navigate({ to: '/exam' });
  useBackButton(shell === 'telegram' && !confirm ? close : null);
  const act = async (action: () => Promise<void>, failure: string) => {
    if (acting.current) return;
    acting.current = true; setBusy(true); setProblem(undefined);
    try { await action(); }
    catch (error) {
      setProblem(error instanceof MockPendingError || isApiError(error) && error.kind === 'network' ? text.pending : failure);
      // Сервер уже в другом состоянии (часть идёт на другом устройстве, попытка закончена) — берём его.
      if (isApiError(error) && error.status === 409) await mockRepository.load(id, true).catch(() => undefined);
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    acting.current = false; setBusy(false);
  };
  const timedOut = previous && (stored.finishes[previous.part]?.timedOut ?? previous.timedOut);
  const pending = hasPending(stored);
  const minutes = EXAM_TEXT.minutes(next.timeLimitSeconds);
  return <FocusLayout training wide session footer={<SessionFooter><div lang="en" className={styles.en}>
    {(problem ?? (!online && text.betweenOffline)) && <p role={problem ? 'alert' : 'status'} className={styles.notice}>{!problem && <OfflineIcon />}{problem ?? text.betweenOffline}</p>}
    <TrainingActions secondary={{ text: text.endTest, disabled: busy, onClick: () => setConfirm(true) }}
      primary={{ text: text.startPart(PART_NAMES[next.part]), disabled: !online, busy, onClick: () => void act(() => mockRepository.startPart(id, next.part), text.partFailed) }} />
  </div></SessionFooter>}>
    <div className={styles.screen} lang="en" data-pending={pending || undefined}>
      <ExamHead title={stored.attempt.title} closeLabel={text.close} onClose={close} />
      <div className={styles.between}>
        <section className={styles.betweenHead} data-section={measureOf((previous ?? next).part)}>
          <span className={styles.badge} aria-hidden="true"><CheckIcon /></span>
          <h1 className={styles.title}>{previous ? timedOut ? text.timeUp(PART_NAMES[previous.part]) : text.complete(PART_NAMES[previous.part]) : text.ready}</h1>
          <p className={styles.lead}>{text.nextPart(PART_NAMES[next.part], text.partDetails(next.part, next.questions), minutes)}</p>
        </section>
        <PartMap focusable parts={stored.attempt.parts} state={(part) => part === next.part ? 'next' : partClosed(stored, stored.attempt.parts.find((p) => p.part === part)!) ? 'done' : 'todo'} />
      </div>
      {confirm && <TrainingSheet title={text.endTestTitle} onClose={() => setConfirm(false)}>
        <p>{text.endTestText}</p>
        <TrainingActions secondary={{ text: text.keepWorking, disabled: false, onClick: () => setConfirm(false) }}
          primary={{ text: text.endTestConfirm, disabled: busy, onClick: () => { setConfirm(false); void act(() => mockRepository.abandon(id), text.endFailed); } }} />
      </TrainingSheet>}
    </div>
  </FocusLayout>;
}
