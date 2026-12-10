import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, type ReactNode } from 'react';
import { BackIcon, ChevronRightIcon } from '../components/icons';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { useActiveExam } from '../training/exam';
import { SessionFooter } from '../training/SessionFooter';
import { useActiveWordSession, useWordsToday } from './hooks';
import { howSeen, markHowSeen } from './howSeen';
import { BuildIcon, MeetIcon, MicIcon, RecognizeIcon, TranslateIcon, WriteIcon } from './icons';
import { usePref, type LearnPref } from './prefs';
import { speechSupported } from './speech';
import { SESSION_FAMILIAR, SESSION_NEW } from './plan';
import { useStartWordSession } from './useStart';
import styles from './Learn.module.css';

/** Сколько слов будет в занятии: до пяти знакомых со сроком и до пяти новых — как собирает сервер. */
function useComposition() {
  const exam = useActiveExam();
  const today = useWordsToday(exam);
  const due = today.data?.due ?? 0;
  const fresh = Math.min(today.data?.newAvailable ?? 0, SESSION_NEW);
  const familiar = Math.min(due, SESSION_FAMILIAR);
  // Незаконченное занятие этого экзамена на устройстве: старт и карта продолжают его, а не начинают ещё одно.
  const active = useActiveWordSession(exam);
  return { today, due, fresh, familiar, total: fresh + familiar, active };
}

/** «Продолжить» незаконченное занятие — как на вкладке «Слова» (W1). */
function useContinue(active: ReturnType<typeof useComposition>['active']) {
  const navigate = useNavigate();
  return active ? () => void navigate({ to: '/learn/session/$sessionId', params: { sessionId: active.session.id }, replace: true }) : undefined;
}

function StartFrame({ back, backLabel, footer, children }: { back: '/words' | '/learn'; backLabel: string; footer: ReactNode; children: ReactNode }) {
  const { shell } = useShell();
  const navigate = useNavigate();
  useBackButton(shell === 'telegram' ? () => void navigate({ to: back }) : null);
  return <FocusLayout scrollable session footer={<SessionFooter>{footer}</SessionFooter>}>
    <div className={styles.screen}>
      {shell === 'site' && <Link to={back} className={styles.back}><BackIcon />{backLabel}</Link>}
      {children}
    </div>
  </FocusLayout>;
}

/**
 * Переключатель старта W9 — вся строка (как в настройках iOS): нажимается и подпись, зона нажатия во всю строку.
 * Подписи — «Звук» и «Микрофон», включены по умолчанию (решение Даши 09.12.2026: без двойного отрицания макета «Без
 * звука»); в браузере хранится то же «выключено» (prefs.ts).
 */
function PrefSwitch({ pref, label, note }: { pref: LearnPref; label: string; note: string }) {
  const [off, set] = usePref(pref);
  const id = `learn-${pref}`;
  return <button type="button" role="switch" aria-checked={!off} aria-labelledby={id} aria-describedby={`${id}-note`} className={styles.switchRow} onClick={() => set(!off)}>
    <span className={styles.switchText}><span id={id}>{label}</span><small id={`${id}-note`}>{note}</small></span>
    <span className={styles.switch} aria-hidden="true" />
  </button>;
}

/**
 * W9 — старт «Учить слова»: состав занятия и переключатели «Без звука» и «Без микрофона» (часть 2, решение Даши
 * 09.12.2026: запоминаются на устройстве). «Без микрофона» — только там, где браузер распознаёт речь: в мини-аппе
 * говорить вслух не просим вовсе. Количества кнопками нет — состав собирает сервер. Перед первым занятием «Начать» ведёт
 * на карту занятия W21, дальше — сразу в занятие.
 */
export function LearnStartScreen() {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const exam = useActiveExam();
  const { today, due, fresh, familiar, total, active } = useComposition();
  const start = useStartWordSession(exam);
  const resume = useContinue(active);
  const empty = !resume && today.isSuccess && total === 0;
  // Отказ счётчиков сказан в самом блоке состава; у кнопки — только то, что мешает начать.
  const note = resume ? undefined : empty ? t.learn.noWords : start.note;
  const begin = () => { if (howSeen()) void start.start(); else void navigate({ to: '/learn/how' }); };
  return <StartFrame back="/words" backLabel={t.learn.back} footer={<>
    {note && <p role="status" className={styles.footerNote}>{note}</p>}
    <TrainingActions primary={resume ? { text: t.learn.continue, disabled: false, onClick: resume } : { text: t.learn.start, disabled: start.disabled || empty, busy: start.busy, onClick: begin }} />
  </>}>
    <div className={styles.prompt}>
      <h1 className={styles.title}>{t.learn.title}</h1>
      <p className={styles.lead}>{t.learn.lead(speechSupported(shell))}</p>
    </div>
    <section className={styles.count} aria-live="polite" aria-busy={today.isPending}>
      {today.isSuccess ? <>
        <p className={styles.countNumber}><b>{total}</b><span>{t.learn.wordsUnit(total)}</span></p>
        {total > 0 && <p className={styles.note}>{t.learn.composition(fresh, familiar, due)}</p>}
      </> : <p className={styles.note}>{today.isError ? t.learn.todayFailed : t.learn.todayLoading}</p>}
    </section>
    <div className={styles.switches}>
      <PrefSwitch pref="noSound" label={t.learn.soundSwitch} note={t.learn.soundSwitchNote} />
      {speechSupported(shell) && <PrefSwitch pref="noMicrophone" label={t.learn.micSwitch} note={t.learn.micSwitchNote} />}
    </div>
    <Link to="/learn/how" className={styles.row}><span>{t.learn.how}</span><ChevronRightIcon /></Link>
  </StartFrame>;
}

/**
 * W21 — «Как проходит занятие»: сам перед первым занятием, дальше по ссылке со старта. Шесть шагов, как в макете; где
 * распознавания речи нет (мини-апп), — пять, без «Сказать»: обещать шаг, которого не будет, нельзя.
 */
export function LearnHowScreen() {
  const { t } = useI18n();
  const { shell } = useShell();
  const speak = speechSupported(shell);
  const exam = useActiveExam();
  const { today, total, active } = useComposition();
  const start = useStartWordSession(exam);
  const resume = useContinue(active);
  useEffect(markHowSeen, []);
  const icons = [MeetIcon, RecognizeIcon, BuildIcon, WriteIcon, TranslateIcon, MicIcon];
  const empty = !resume && today.isSuccess && total === 0;
  return <StartFrame back="/learn" backLabel={t.back} footer={<>
    {!resume && (empty || start.note) && <p role="status" className={styles.footerNote}>{empty ? t.learn.noWords : start.note}</p>}
    <TrainingActions primary={resume ? { text: t.learn.continue, disabled: false, onClick: resume } : { text: total > 0 ? t.learn.startWith(`${total}\u00a0${t.learn.wordsUnit(total)}`) : t.learn.start,
      disabled: start.disabled || empty, busy: start.busy, onClick: () => void start.start() }} />
  </>}>
    <div className={styles.prompt}>
      <h1 className={styles.title}>{t.learn.howTitle}</h1>
      <p className={styles.lead}>{t.learn.howLead(speak)}</p>
    </div>
    <ol className={styles.steps}>
      {t.learn.steps.slice(0, speak ? undefined : -1).map((step, index) => {
        const Icon = icons[index]!;
        return <li key={step.title} className={styles.step}><span className={styles.stepIcon}><Icon /></span><div><b>{step.title}</b><span>{step.text}</span></div></li>;
      })}
    </ol>
    <p className={styles.note}>{t.learn.howNote(speak)}</p>
  </StartFrame>;
}
