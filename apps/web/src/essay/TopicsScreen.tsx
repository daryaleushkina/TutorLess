// X8 — выбор темы эссе: три своих темы, «Случайная тема», «Вставить свою тему» со ссылкой на пул ETS (темы ETS в
// приложении не показываем — решение Даши 10.12.2026) и таймер 30 минут, включённый по умолчанию (решение Даши
// 09.12.2026). Шаг внутри вкладки «Экзамен»: вкладки на месте, вместо шапки раздела — «Назад».
import { listEssayTopics, startEssay, type EssayStart } from '@greprep/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { AlertIcon, BackIcon, ChevronDownIcon, ChevronRightIcon, OfflineIcon, ShuffleIcon } from '../components/icons';
import { ESSAY_TASK } from '../i18n/essay';
import { useI18n } from '../i18n/i18n';
import home from '../screens/home/Home.module.css';
import screens from '../screens/screens.module.css';
import { useAccount } from '../session/session';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { useOnline } from '../useOnline';
import { day, ESSAY_KEY, ESSAYS_KEY, useEssayError } from './hooks';
import styles from './Essay.module.css';
import { essayOnDevice } from './rules';
import { useStillHere } from '../useStillHere';
import { isOffline } from '../offline';
import { isRetrying, useHeldError } from '../heldError';
import { RetryButton } from '../components/RetryButton';
import { startIntents } from '../startIntents';

export const TOPICS_KEY = 'essay-topics';
const CLAIM_MAX = 1000;

export function TopicsScreen() {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const stillHere = useStillHere();
  const client = useQueryClient();
  const owner = useAccount().id;
  const online = useOnline();
  const describe = useEssayError();
  const timerHint = useId();
  const ownForm = useId();
  const [timed, setTimed] = useState(true);
  const [owning, setOwning] = useState(false);
  const [claim, setClaim] = useState('');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  // Отказ — у того места, откуда начинали: у своей темы внизу экрана его иначе не видно.
  const [error, setError] = useState<{ text: string; own: boolean }>();
  // Родная кнопка Telegram ведёт к родителю маршрута, а не по истории: мини-апп открывают и глубокой ссылкой.
  useBackButton(shell === 'telegram' ? () => void navigate({ to: '/exam' }) : null);
  // Отказ держится до ответа перезапроса (#110).
  const topics = useHeldError(useQuery({ queryKey: [TOPICS_KEY, owner], queryFn: ({ signal }) => listEssayTopics({ signal }), staleTime: 0 }));
  const offline = isOffline(online, topics);
  const data = topics.data;
  const start = (request: Omit<EssayStart, 'timed'>, own = false) => {
    setBusy(true);
    setError(undefined);
    const here = stillHere();
    const body = { ...request, timed };
    // Повтор нажатия после обрыва — с тем же Idempotency-Key: второе эссе не создаётся и лимит не тратится (startIntents.ts).
    void startIntents.start(owner, 'essay', body, '', (key) => startEssay(body, { headers: { 'Idempotency-Key': key } })).then((essay) => {
      client.setQueryData([ESSAY_KEY, owner, essay.id], essayOnDevice(essay, Date.now()));
      void client.invalidateQueries({ queryKey: [ESSAYS_KEY, owner] });
      if (!here()) { setBusy(false); return; }
      // Кнопки ждут, пока откроется письмо: второе нажатие начало бы второе эссе.
      return navigate({ to: '/exam/essay/$essayId', params: { essayId: essay.id } }).then(() => setBusy(false));
    }, (failure: unknown) => {
      setBusy(false);
      setError({ text: describe(failure, { offline: t.essay.startOffline, other: t.essay.startFailed }), own });
    });
  };
  const own = (event: FormEvent) => {
    event.preventDefault();
    const text = instructions.trim();
    start({ claim: claim.trim(), ...(text && { instructions: text }) }, true);
  };
  return <section className={`${screens.screen} ${styles.topics}`} aria-busy={busy || !data && !offline && !topics.isError}>
    {shell === 'site' && <Link to="/exam" className={screens.wordsBack}><BackIcon />{t.tabs.exam}</Link>}
    <div className={styles.topicsHead}>
      <h1 className={screens.title}>{t.essay.card}</h1>
      <p className={screens.lead}><span lang="en">{ESSAY_TASK}</span> · {t.essay.minutes}</p>
      {data && <p className={styles.quota}>{t.essay.quota(data.quota.remaining, data.quota.limit, day(data.quota.resetsAt, locale))}</p>}
    </div>
    {data ? <>
      <label className={styles.switch}>
        <span className={styles.switchText}><b>{t.essay.timer}</b><small id={timerHint}>{t.essay.timerHint}</small></span>
        <input type="checkbox" role="switch" checked={timed} aria-describedby={timerHint} onChange={(event) => setTimed(event.target.checked)} />
      </label>
      {error && !error.own && <p role="alert" className={home.notice}><AlertIcon />{error.text}</p>}
      {data.topics.length > 0 ? <>
        <ul className={styles.topicList}>{data.topics.map((topic) => <li key={topic.id}>
          <button type="button" className={styles.topic} disabled={busy} onClick={() => start({ topicId: topic.id })}>
            <span lang="en">“{topic.claim}”</span><ChevronRightIcon />
          </button>
        </li>)}</ul>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => start({ random: true })}><ShuffleIcon />{t.essay.random}</button>
      </> : <p className={screens.lead}>{t.essay.noTopics}</p>}
      <div className={styles.own}>
        <button type="button" className={styles.ownToggle} aria-expanded={owning} aria-controls={ownForm} onClick={() => setOwning(!owning)}>{t.essay.own}<ChevronDownIcon /></button>
        {owning && <form id={ownForm} className={styles.ownForm} onSubmit={own}>
          <label>{t.essay.ownClaim}<textarea className={styles.input} lang="en" rows={3} maxLength={CLAIM_MAX} value={claim} onChange={(event) => setClaim(event.target.value)} /></label>
          <label>{t.essay.ownInstructions}<textarea className={styles.input} lang="en" rows={3} maxLength={CLAIM_MAX} value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
          <div className={styles.ownActions}>
            <button type="submit" className={styles.secondary} disabled={busy || !claim.trim()}>{t.essay.ownStart}</button>
            <a className={screens.quietLink} href={data.poolUrl} target="_blank" rel="noreferrer">{t.essay.pool}</a>
          </div>
          {error?.own && <p role="alert" className={home.notice}><AlertIcon />{error.text}</p>}
        </form>}
      </div>
    </> : offline || topics.isError ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.essay.topicsFailed}</h2>
      <p>{offline ? t.essay.topicsOffline : t.home.failedText}</p>
      <RetryButton className={home.retry} retrying={isRetrying(topics)} onRetry={() => void topics.refetch()} />
    </div> : <p role="status" className={screens.lead}>{t.essay.topicsLoading}</p>}
  </section>;
}
