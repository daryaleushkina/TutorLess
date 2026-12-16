// Одно эссе: письмо (X9), ожидание «Читаем эссе…» и оценка (X10, вариант Б «Пометки на тексте» — выбор Даши
// 10.12.2026, design/night-studio/essay-x10/b.html): советы с номерами, полоса, текст с теми же номерами; правка абзаца
// прямо в тексте и «было — стало». Неоценённое эссе — письмо; эссе пробника — только чтение.
import { evaluateEssay, isApiError, rewriteEssayParagraph, type Essay, type EssayBand, type EssayScore, type EssayQuota, type EssayRewrite, type EssaySaved, type EssayTip } from '@greprep/api-client';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { AlertIcon, CheckIcon, ChevronLeftIcon, ClockIcon, MinusIcon, OfflineIcon, SearchIcon, TrashIcon } from '../components/icons';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { StatusScreen } from '../components/StatusScreen';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import mock from '../mock/Mock.module.css';
import { clock } from '../mock/rules';
import { onUnauthorized, useAccount } from '../session/session';
import { useShell } from '../shellContext';
import { useBackButton, useTrainingSwipes } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { Cross } from '../training/QuestionContent';
import { SessionFooter } from '../training/SessionFooter';
import training from '../training/Training.module.css';
import { useOnline } from '../useOnline';
import { essayDrafts, openDraft } from './drafts';
import { holdEditorLock, saveDraft } from './save';
import { applyEssay, day, ESSAY_KEY, essayGoneInCache, essayResponses, essayVanished, fetchEssay, isEssayGone, removeEssay, uncertainFailure, useEssay, useEssayError, useEssays, useEssayWait } from './hooks';
import { bandText, countWords, marks, MAX_BODY, MIN_WORDS, minutesSince, nextSavedAt, oneParagraph, paragraphs, sameText, secondsLeft, wordDiff, type Mark, SCORING_DEADLINE_MS } from './rules';
import styles from './Essay.module.css';
import { isNetworkError, isOffline } from '../offline';
import { isRetrying, useHeldError } from '../heldError';

/** Начало текста другой версии для плашки: до 160 знаков по границе слова, без переносов строк. */
function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`;
}

/** Как у эссе пробника: на устройство — почти сразу, на сервер — после паузы в наборе и при уходе. */
const LOCAL_DELAY_MS = 400;
const SEND_DELAY_MS = 2000;
/** Новый абзац — не длиннее договора (EssayRewriteRequest.text). */
const PARAGRAPH_MAX = 5000;

export function EssayScreen() {
  const { essayId } = useParams({ from: '/app/exam/essay/$essayId' });
  const navigate = useNavigate();
  // Отказ держится до ответа перезапроса (#110): возврат в окно перезапрашивает эссе — экран отказа не мигает.
  const essay = useHeldError(useEssay(essayId));
  const online = useOnline();
  const owner = useAccount().id;
  const close = () => void navigate({ to: '/exam' });
  // Эссе удалено или уже оценено (оценили с другого устройства): черновик на устройстве больше никуда не уйдёт, а
  // висел бы «не дошёл до сервера» при каждом выходе (обзор ветки tutorless-ac).
  const gone = isEssayGone(essay.error);
  const evaluated = essay.data?.evaluation !== undefined;
  useEffect(() => { if (gone || evaluated) essayDrafts.remove(owner, essayId); }, [gone, evaluated, owner, essayId]);
  // Письмо и оценка — по ответу сервера после открытия: копия из кэша прошлого открытия могла устареть (текст, идущая
  // оценка), и следующий набор затёр бы на сервере всё эссе. Без сети — копия кэша, текст новее — в черновике устройства.
  // Удалённое (перечитали после 404 сохранения, оценки или правки) — «Эссе не найдено», хотя прошлый ответ ещё в кэше:
  // неудачный перечёт данные не убирает (#78).
  // Текст старее версии, которую сервер уже принял с этого устройства: ответ шёл, пока соседняя вкладка сохраняла, или
  // это копия кэша без сети (внешнее ревью #107). Такой текст устарел, а пустым дал бы удалить эссе без вопроса: вместо
  // него — ожидание. Свежий ответ старее — перечитать один раз; новый успешный ответ снова старее — сервер откатили:
  // верить ему и стереть ровно ту отметку. Перечитать не вышло (сеть, 5xx) — отказ с повтором, отметка остаётся. Только
  // при открытии: идущее письмо отметка не сбивает — его же версия приходит в кэш сразу за ней (settle).
  const accepted = essayDrafts.acceptedRevision(owner, essayId);
  const client = useQueryClient();
  const [checked, setChecked] = useState(false);
  // Перечитывание: для какой отметки и сколько ответов было в кэше, когда оно началось (essayResponses, #143).
  const [recheck, setRecheck] = useState<{ accepted: number; responses: number }>();
  const fresh = essay.isFetchedAfterMount && essay.data !== undefined;
  const revisionNow = essay.data?.revision;
  const behind = !checked && accepted !== undefined && revisionNow !== undefined && accepted > revisionNow;
  useEffect(() => {
    if (checked || !fresh || essay.fetchStatus !== 'idle') return;
    if (!behind) setChecked(true);
    else if (recheck?.accepted !== accepted) { setRecheck({ accepted: accepted!, responses: essayResponses(client, owner, essayId) }); void essay.refetch(); }
    else if (essayResponses(client, owner, essayId) > recheck.responses) { essayDrafts.forgetAccepted(owner, essayId, recheck.accepted); setChecked(true); }
  }, [checked, fresh, behind, recheck, accepted, essay, client, owner, essayId]);
  const data = !gone && !behind && (essay.isFetchedAfterMount || !online || essay.fetchStatus === 'paused') ? essay.data : undefined;
  if (data?.evaluation) return <ScoreView key={data.id} essay={data} evaluation={data.evaluation} close={close} />;
  if (data) return <WriteView key={data.id} essay={data} fresh={essay.isFetchedAfterMount} close={close} />;
  return <EssayState query={essay} close={close} />;
}

function EssayState({ query, close }: { query: UseQueryResult<Essay>; close: () => void }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const online = useOnline();
  useBackButton(shell === 'telegram' ? close : null);
  const offline = isOffline(online, query);
  return <FocusLayout training wide session><div className={mock.screen}>
    <Head title="" onClose={close} closeLabel={t.essay.close} />
    {isEssayGone(query.error) ? <StatusScreen title={t.essay.missing} />
      : offline || query.isError ? <StatusScreen live title={offline ? t.home.offlineTitle : t.essay.loadFailed} text={offline ? t.essay.loadOffline : t.home.failedText}
        retry={{ retrying: isRetrying(query), onRetry: () => void query.refetch() }} />
      : <p role="status" className={mock.lead}>{t.essay.loading}</p>}
  </div></FocusLayout>;
}

/** Шапка: на сайте — «Закрыть» или «Назад», в мини-аппе их заменяет кнопка Telegram. heading — название экрана (h1). */
function Head({ title, onClose, closeLabel, back = false, heading, children }: {
  title: string; onClose: () => void; closeLabel: string; back?: boolean; heading?: Ref<HTMLHeadingElement>; children?: ReactNode;
}) {
  const { shell } = useShell();
  return <header className={mock.head}>
    {shell === 'site' && <button type="button" className={mock.iconButton} aria-label={closeLabel} onClick={onClose}>{back ? <ChevronLeftIcon /> : <Cross />}</button>}
    {heading ? <h1 ref={heading} tabIndex={-1} className={mock.headTitle}>{title}</h1> : <span className={mock.headTitle}>{title}</span>}
    {children}
  </header>;
}

/**
 * «Удалить эссе» в шапке эссе тренировки (#78, решение Даши 14.12.2026): окно подтверждения, у пустого черновика без
 * оценки — сразу. Удалено — на вкладку «Экзамен». Не удалось — причина в окне рядом с кнопками, повтор тем же «Удалить».
 * onDeleting — перед запросом: письмо гасит свои таймеры сохранения; onFailed — не удалось: письмо шлёт набранное.
 */
function DeleteEssay({ essay, empty, onDeleting, onDeleted, onFailed }: {
  essay: Essay; empty: boolean; onDeleting?: () => void; onDeleted: () => void; onFailed?: () => void;
}) {
  const { t } = useI18n();
  const { shell } = useShell();
  const client = useQueryClient();
  const owner = useAccount().id;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const text = t.essay.remove;
  const remove = () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    onDeleting?.();
    removeEssay(client, owner, essay.id).then(onDeleted, (failure: unknown) => {
      setBusy(false);
      onFailed?.();
      onUnauthorized(client, failure, shell === 'telegram');
      setError(isNetworkError(failure) ? text.offline
        : isApiError(failure) && failure.code === 'essay_evaluation_pending' ? text.evaluating : text.failed);
      setAsking(true);
    });
  };
  return <>
    <button type="button" className={`${mock.iconButton} ${styles.deleteButton}`} aria-label={text.label} disabled={busy}
      onClick={() => { if (empty) remove(); else { setError(undefined); setAsking(true); } }}><TrashIcon /></button>
    {asking && <ConfirmSheet title={text.title} text={essay.evaluation ? text.textScored : text.text} error={error}
      onCancel={() => { if (!busy) setAsking(false); }}
      actions={[{ text: text.confirm, tone: 'destructive', onClick: remove }, { text: text.cancel, tone: 'secondary', onClick: () => { if (!busy) setAsking(false); } }]} />}
  </>;
}

/** Заголовок нового состояния экрана получает фокус: диктор читает, где человек, клавиатура начинает отсюда. */
function useHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return heading;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Ожидание оценки (10–30 с, до 3 минут): спокойная полоса цвета эссе и подсказка, что экран можно закрыть. */
function Reading({ heading }: { heading: Ref<HTMLHeadingElement> }) {
  const { t } = useI18n();
  // Без role="status": заголовок получает фокус, и диктор прочёл бы его дважды.
  return <div className={styles.scoring}>
    <span className={styles.reading} aria-hidden="true" />
    <h1 ref={heading} tabIndex={-1}>{t.essay.scoring}</h1>
    <p>{t.essay.scoringText}</p>
  </div>;
}

const quotaNote = (quota: EssayQuota, text: (remaining: number) => string, limit: (date: string) => string, locale: 'ru' | 'en') =>
  quota.remaining > 0 ? text(quota.remaining - 1) : limit(day(quota.resetsAt, locale));

// ---------- X9 — письмо ----------

function WriteView({ essay, fresh, close }: { essay: Essay; fresh: boolean; close: () => void }) {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const owner = useAccount().id;
  const client = useQueryClient();
  const online = useOnline();
  const describe = useEssayError();
  const quota = useEssays().data?.quota;
  const readOnly = essay.kind === 'mock';
  // Черновик устройства, которого сервер не видел, — в поле он и уходит на сервер. Не дошёл, а другое устройство тем
  // временем записало своё, — в поле он же, но отправка ждёт выбора человека (openDraft, плашка «изменено на другом
  // устройстве»).
  const [opened] = useState(() => {
    const local = essayDrafts.get(owner, essay.id);
    const { state, base } = openDraft(local, essay);
    // Сервер взят, а черновик не отмечен «дошло»: на сервере тот же текст или новее (черновик до версий) — он не уйдёт
    // никогда, и его место — в уборке, а не в «не дошёл до сервера» при выходе.
    return { draft: state === 'server' ? undefined : local, conflict: state === 'conflict', base, stale: state === 'server' && local !== undefined && !local.sent };
  });
  // Только по свежему ответу сервера: копия кэша без сети могла устареть, а удаление не вернуть (внешнее ревью).
  useEffect(() => { if (opened.stale && fresh) essayDrafts.remove(owner, essay.id); }, [opened.stale, fresh, owner, essay.id]);
  // Пока экран письма открыт, черновик этого эссе шлёт он сам: досылка вне экрана (вход, «Выйти», соседняя вкладка) его
  // пропускает и не поднимает версию под набором (save.ts, deliverDrafts).
  useEffect(() => holdEditorLock(essay.id), [essay.id]);
  const draft = opened.draft;
  const [body, setBody] = useState(draft?.body ?? essay.body);
  // Версия текста сервера, поверх которой набран текст поля: с ней уходит If-Match (ревью s2b п. 4). Пока человек
  // выбирает версию, она прежняя — черновик на устройстве так и остаётся «не дошёл поверх старой».
  const revision = useRef(opened.base);
  const [conflict, setConflict] = useState<Essay | undefined>(opened.conflict ? essay : undefined);
  const conflictRef = useRef(conflict);
  // Текст, ответ на сохранение которого потерялся: если сервер его всё же записал, 412 на следующем — не чужая правка.
  const uncertain = useRef<string>(undefined);
  // Сохранения по одному: следующее — с версией из ответа предыдущего, иначе своё же второе получило бы 412.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [failed, setFailed] = useState(false);
  const [kept, setKept] = useState(true);
  const [error, setError] = useState<string>();
  // sending — запрос оценки в пути, waiting — оценка идёт на сервере (ответ потерялся, «уже идёт» или открыли эссе посреди неё).
  const [phase, setPhase] = useState<'write' | 'sending' | 'waiting'>(essay.evaluating ? 'waiting' : 'write');
  const scoring = phase !== 'write';
  const unsent = useRef(draft && { body: draft.body, savedAt: draft.savedAt });
  // Своя последняя отметка сохранения: следующая — строго позже неё и сохранения на сервере (nextSavedAt).
  const lastSavedAt = useRef(draft?.savedAt);
  const localTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sendTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waiting = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const conflictBox = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const previous = useRef(phase);
  // Ожидание кончилось без оценки — сначала спросить сервер: оценка могла поставиться, а вторая отправка её бы списала.
  const recheck = useRef(false);
  // Эссе на сервере больше нет (#78: удалили отсюда или узнали 404 об удалении на другом устройстве): набор больше
  // никуда не пишется — ни на устройство, ни на сервер. Иначе сброс при уходе с экрана (send в очистке) вернул бы текст
  // в черновик и отправил его на сервер уже после удаления (как флаг deleted в приложении Apple).
  const deleted = useRef(false);
  const now = useNow(essay.timed && !readOnly);
  useBackButton(shell === 'telegram' ? close : null);
  // Как в части пробника: случайный свайп вниз у верха поля не сворачивает мини-апп посреди эссе.
  useTrainingSwipes(shell === 'telegram' && !readOnly);
  /** Последний набор — на устройство; не записался (место, запрет данных сайта) — экран скажет. */
  const keep = () => {
    clearTimeout(localTimer.current);
    if (unsent.current && !deleted.current) setKept(essayDrafts.save(owner, essay.id, { ...unsent.current, sent: false, base: revision.current }));
  };
  /** Таймеры набора — стоп: удаление не должно встретить запись черновика или сохранение, ушедшие по таймеру. */
  const stopTimers = () => {
    clearTimeout(localTimer.current);
    clearTimeout(sendTimer.current);
  };
  /** Эссе удалено: набор забыт, черновик стёрт (ещё раз — сохранение в пути могло отметить его после удаления). */
  const forget = () => {
    deleted.current = true;
    stopTimers();
    unsent.current = undefined;
    essayDrafts.remove(owner, essay.id);
  };
  /**
   * Ответ сервера — «эссе нет»: забыть набор и перечитать эссе — экран скажет «Эссе не найдено». Вызвавший сбрасывает
   * свою фазу: если перечитать не вышло (сеть, 5xx), экран остаётся письмом, а не «Читаем эссе…» навсегда.
   */
  const vanished = () => {
    forget();
    essayVanished(client, owner, essay.id);
  };
  const showConflict = (theirs: Essay | undefined) => {
    conflictRef.current = theirs;
    setConflict(theirs);
  };
  /**
   * 412: на сервере другая версия. Если там тот же текст, что это устройство отправляло (своё сохранение с потерянным
   * ответом или та же правка из второй вкладки), — это не расхождение: берём версию и отправляем дальше. Иначе — плашка.
   * true — можно отправлять снова.
   */
  const reconcile = async (text: { body: string }): Promise<boolean> => {
    const fresh = await fetchEssay(client, owner, essay.id);
    if (fresh.body === text.body || fresh.body === uncertain.current) {
      revision.current = fresh.revision;
      uncertain.current = undefined;
      return true;
    }
    showConflict(fresh);
    return false;
  };
  /** Сохранение дошло: версия из ответа — следующему (её нет у 204 — дальше без If-Match), текст — в кэше эссе. */
  const settle = (text: { body: string; savedAt: string }, saved: EssaySaved) => {
    const next = saved.revision;
    revision.current = next;
    uncertain.current = undefined;
    // Сохранённое — и в кэш эссе: следующее открытие начинается с него, а не с текста первой загрузки.
    client.setQueryData<Essay>([ESSAY_KEY, owner, essay.id], (cached) => cached && (next === undefined || cached.revision === undefined || next >= cached.revision)
      ? { ...cached, body: text.body, savedAt: saved.savedAt ?? text.savedAt, revision: next, words: countWords(text.body) } : cached);
    if (unsent.current === text) unsent.current = undefined;
    setFailed(false);
  };
  /** Одно сохранение. undefined — дошло или слать нечего, иначе — отказ. */
  const sendOnce = async (keepalive: boolean, retried = false): Promise<unknown> => {
    keep();
    clearTimeout(sendTimer.current);
    const text = unsent.current;
    // Пока человек выбирает версию, на сервер ничего не уходит: набранное ждёт на устройстве. Удалённое — тем более.
    if (!text || conflictRef.current || deleted.current) return undefined;
    const result = await saveDraft(owner, essay.id, text, revision.current, keepalive);
    // Пока шёл ответ, эссе удалили: ни отметок, ни повтора.
    if (deleted.current) return undefined;
    if (result.saved) { settle(text, result.saved); return undefined; }
    const failure = result.failure;
    onUnauthorized(client, failure, shell === 'telegram');
    // Эссе удалили на другом устройстве (#78): не «не удалось сохранить» навсегда, а «Эссе не найдено».
    if (isEssayGone(failure)) { vanished(); return undefined; }
    if (isApiError(failure) && failure.code === 'essay_revision_conflict') {
      // Сверка с сервером не удалась — её ошибка (нет сети и т. п.), а не 412: про «другое устройство» без выбора
      // версии сказать нечего (обзор интерфейса).
      const again = await reconcile(text).catch((cause: unknown) => cause);
      if (deleted.current) return undefined;
      // 412, а сверка — 404: эссе удалили между ними.
      if (isEssayGone(again)) { vanished(); return undefined; }
      if (again === true && !retried) return sendOnce(keepalive, true);
      if (again === true || again === false) { setFailed(false); return failure; }
      setFailed(!isNetworkError(again));
      return again;
    }
    // Ответ мог потеряться после записи: запомним текст, чтобы не принять своё сохранение за чужое.
    if (isNetworkError(failure)) uncertain.current = text.body;
    // Без сети текст ждёт на устройстве, а строка «Нет сети» уже на экране; отказ сервера — своя строка.
    setFailed(!isNetworkError(failure));
    return failure;
  };
  /**
   * Набор — на сервер (keepalive — при уходе со страницы), после уже идущего сохранения. На устройство — сразу: пока
   * ждёт очередь, страница может выгрузиться, и последний набор не попал бы ни в черновик, ни в запрос.
   */
  const send = (keepalive = false): Promise<unknown> => {
    keep();
    const next = queue.current.then(() => sendOnce(keepalive));
    queue.current = next.catch(() => undefined);
    return next;
  };
  /** «Взять ту версию»: текст другого устройства — в поле, свой черновик стирается (человек выбрал сам). */
  const takeTheirs = () => {
    const theirs = conflictRef.current;
    if (!theirs) return;
    clearTimeout(localTimer.current);
    clearTimeout(sendTimer.current);
    revision.current = theirs.revision;
    unsent.current = undefined;
    lastSavedAt.current = undefined;
    essayDrafts.remove(owner, essay.id);
    setBody(theirs.body);
    showConflict(undefined);
    // Нажатая кнопка исчезла вместе с плашкой: фокус — в поле, не на «Получить оценку» (двойной Enter потратил бы оценку).
    field.current?.focus({ preventScroll: true });
  };
  /** «Оставить мою»: текст поля уходит поверх той версии. Пока решали, могла появиться ещё одна — тогда плашка снова. */
  const keepMine = () => {
    const theirs = conflictRef.current;
    if (!theirs) return;
    revision.current = theirs.revision;
    showConflict(undefined);
    field.current?.focus({ preventScroll: true });
    const savedAt = nextSavedAt(Date.now(), theirs.savedAt, lastSavedAt.current);
    lastSavedAt.current = savedAt;
    unsent.current = { body, savedAt };
    void send();
  };
  const change = (value: string) => {
    setBody(value);
    setError(undefined);
    const savedAt = nextSavedAt(Date.now(), essay.savedAt, lastSavedAt.current);
    lastSavedAt.current = savedAt;
    unsent.current = { body: value, savedAt };
    clearTimeout(localTimer.current);
    localTimer.current = setTimeout(keep, LOCAL_DELAY_MS);
    clearTimeout(sendTimer.current);
    sendTimer.current = setTimeout(() => void send(), SEND_DELAY_MS);
  };
  const gone = () => deleted.current || essayGoneInCache(client, owner, essay.id);
  const latest = useRef({ send, keep, gone, forget });
  useLayoutEffect(() => { latest.current = { send, keep, gone, forget }; });
  // Сеть вернулась или черновик устройства новее сервера — неотправленный текст уходит сам.
  useEffect(() => { if (online && unsent.current) void latest.current.send(); }, [online]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') void latest.current.send(true); };
    const leaving = () => void latest.current.send(true);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leaving);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leaving);
      // Экран закрылся, потому что эссе удалено (здесь или узнали 404): набор не возвращается ни в черновик, ни на сервер.
      if (latest.current.gone()) latest.current.forget();
      else void latest.current.send();
    };
  }, []);
  useEffect(() => { if (scoring) waiting.current?.focus({ preventScroll: true }); }, [scoring]);
  // Плашка выбора версии — в фокус: диктор читает её сразу, клавиатура начинает с выбора.
  // Плашка — в фокус, если человек не печатает: посреди набора фокус увёл бы буквы и закрыл клавиатуру, а role="alert"
  // и так её объявит (обзор интерфейса).
  useEffect(() => { if (conflict && document.activeElement !== field.current) conflictBox.current?.focus({ preventScroll: true }); }, [conflict]);
  // Ожидание сменилось письмом — заголовок в фокусе исчез: фокус на причине, а не на body.
  useEffect(() => {
    if (previous.current !== 'write' && phase === 'write') alert.current?.focus({ preventScroll: true });
    previous.current = phase;
  }, [phase]);
  // Оценка закончилась: есть — экран оценки придёт из кэша; нет — можно отправить снова; время вышло — сначала спросить.
  useEssayWait(essay.id, phase === 'waiting', (fresh) => {
    if (fresh?.evaluation) { essayDrafts.remove(owner, essay.id); return; }
    recheck.current = !fresh;
    setPhase('write');
    setError(fresh ? t.essay.errors.failed : t.essay.waitLong);
  });
  const submit = async () => {
    // Счёт слов — то же правило, что у сервера: короткое эссе не уходит и не тратит ни запроса, ни оценки.
    if (countWords(body) < MIN_WORDS) { setError(t.essay.errors.tooShort); return; }
    setError(undefined);
    setPhase('sending');
    if (recheck.current) {
      try {
        const fresh = await fetchEssay(client, owner, essay.id);
        recheck.current = false;
        if (fresh.evaluation) { essayDrafts.remove(owner, essay.id); return; }
        if (fresh.evaluating) { setPhase('waiting'); return; }
      } catch (failure) {
        setPhase('write');
        setError(describe(failure));
        return;
      }
    }
    // Оценивается текст сервера — сначала он должен получить последний набор; не дошёл — оценка не уходила.
    const unsaved = await send();
    // Эссе удалено (404 сохранения): экран уже перечитывает эссе и скажет «Эссе не найдено».
    if (deleted.current) return;
    // Разошлось с другим устройством — плашка уже на экране, ошибкой её не дублируем.
    if (unsaved !== undefined || conflictRef.current) { setPhase('write'); if (!conflictRef.current) setError(describe(unsaved)); return; }
    // Минуты — только с таймером: без него «дольше 30» человеку ни о чём не говорит. До try: условного выражения
    // внутри try React Compiler не умеет (reactCompiler.test.ts).
    const minutes = essay.timed ? minutesSince(essay.startedAt, Date.now()) : undefined;
    const timing = minutes === undefined ? {} : { minutes };
    try {
      const result = await evaluateEssay(essay.id, timing, { deadlineMs: SCORING_DEADLINE_MS });
      essayDrafts.remove(owner, essay.id);
      applyEssay(client, owner, { ...essay, body, evaluating: false, evaluation: result.evaluation, rewrites: [] }, result.quota);
    } catch (failure) {
      // Эссе удалили на другом устройстве (#78) — «Эссе не найдено», а не «Не получилось».
      if (isEssayGone(failure)) { vanished(); setPhase('write'); return; }
      // Ответ потерялся или оценка уже идёт: сервер мог списать оценку — ждём его, а не отправляем снова.
      if (uncertainFailure(failure)) { setPhase('waiting'); return; }
      setPhase('write');
      setError(describe(failure));
    }
  };
  const left = essay.timed && !readOnly ? secondsLeft(essay.startedAt, now) : undefined;
  const footer = !readOnly && !scoring && <SessionFooter>
    {conflict ? <>
      <div ref={conflictBox} tabIndex={-1} role="alert" className={styles.conflict}>
        <AlertIcon />
        <div className={styles.conflictBody}>
          <b>{t.essay.conflict.title}</b>
          <p>{t.essay.conflict.text(countWords(conflict.body), countWords(body))}</p>
          {conflict.body.trim() !== '' && <p>{t.essay.conflict.preview} <q lang="en">{excerpt(conflict.body)}</q></p>}
        </div>
      </div>
      <TrainingActions secondary={{ text: t.essay.conflict.theirs, disabled: false, onClick: takeTheirs }}
        primary={{ text: t.essay.conflict.mine, disabled: false, onClick: keepMine }} />
    </> : <>
      {error && <p ref={alert} tabIndex={-1} role="alert" className={mock.error}>{error}</p>}
      <TrainingActions primary={{ text: t.essay.submit, disabled: quota?.remaining === 0, onClick: () => void submit() }} />
      {quota && <p className={training.note}>{quotaNote(quota, (remaining) => t.essay.willRemain(remaining, quota.limit, day(quota.resetsAt, locale)), t.essay.errors.limit, locale)}</p>}
    </>}
  </SessionFooter>;
  return <FocusLayout training wide session footer={footer || undefined}>
    <div className={mock.screen} data-section="essay">
      <Head title={t.essay.card} onClose={close} closeLabel={t.essay.close}>
        {left !== undefined && (left > 0
          ? <span role="timer" className={mock.time} data-low={left <= 60} aria-label={t.essay.timeLeft(Math.ceil(left / 60))}>{clock(left)}</span>
          : <span className={styles.timeUp}>{t.essay.timeUp}</span>)}
        {/* Не удалось удалить — набранное, чьё сохранение погашено перед запросом, уходит сейчас. */}
        {!readOnly && !scoring && <DeleteEssay essay={essay} empty={body.trim() === '' && essay.body.trim() === ''} onDeleting={stopTimers}
          onDeleted={() => { forget(); close(); }} onFailed={() => { if (unsent.current) void send(); }} />}
      </Head>
      {scoring ? <Reading heading={waiting} /> : <>
        {readOnly ? <p className={mock.notice}>{t.essay.readOnly}</p>
          : !online ? <p className={mock.notice} role="status"><OfflineIcon />{t.essay.offline}</p>
          : failed && <p className={mock.notice} role="status"><AlertIcon />{t.essay.saveFailed}</p>}
        {!kept && <p className={mock.notice} role="alert"><AlertIcon />{t.essay.localFailed}</p>}
        <div className={mock.write}>
          <section className={mock.prompt}>
            <h1 className={mock.claim} lang="en">“{essay.claim}”</h1>
            <p className={mock.instructions} lang="en">{essay.instructions}</p>
          </section>
          <section className={mock.editor}>
            <textarea ref={field} className={mock.field} aria-label={t.essay.field} lang="en" value={body} readOnly={readOnly} maxLength={MAX_BODY} spellCheck={false} autoCapitalize="sentences"
              onChange={(event) => change(event.target.value)} onBlur={keep} />
            <p className={mock.count}>{t.essay.words(countWords(body))}</p>
          </section>
        </div>
      </>}
    </div>
  </FocusLayout>;
}

// ---------- X10 — оценка ----------

/** Проверка абзаца, пришедшая после before прежних, — последняя в эссе; новой нет — undefined. */
const rewriteAfter = (essay: Essay, before: number) => essay.rewrites.length > before ? essay.rewrites.at(-1) : undefined;

/**
 * Правки без проверенного абзаца. Вне компонента: деструктуризацию с вычисляемым ключом React Compiler не умеет
 * (reactCompiler.test.ts).
 */
function withoutParagraph(edits: Record<number, string>, paragraph: number): Record<number, string> {
  const { [paragraph]: _checked, ...rest } = edits;
  return rest;
}

/** waiting — проверка абзаца идёт на сервере; paragraph — какой проверяли (нет — эссе открыли посреди проверки), before — сколько проверок было. */
type Mode = { kind: 'score' } | { kind: 'edit'; paragraph: number } | { kind: 'result'; rewrite: EssayRewrite } | { kind: 'waiting'; paragraph?: number; before: number };

function ScoreView({ essay, evaluation, close }: { essay: Essay; evaluation: EssayScore; close: () => void }) {
  const { shell } = useShell();
  const quota = useEssays().data?.quota;
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>(essay.evaluating ? { kind: 'waiting', before: essay.rewrites.length } : { kind: 'score' });
  // Набранное в других абзацах не пропадает, пока человек выбирает, какой проверить.
  const [edits, setEdits] = useState<Record<number, string>>({});
  // Причина, по которой проверка вернулась к правке (оценка не прошла или идёт слишком долго).
  const [notice, setNotice] = useState<string>();
  // Ожидание проверки кончилось по времени: сколько проверок было до неё. Следующая проверка сначала спрашивает эссе —
  // проверка могла пройти, и вторая отправка показала бы ошибку вместо готового «было — стало».
  const [recheck, setRecheck] = useState<number>();
  const toScore = () => setMode({ kind: 'score' });
  const edit = (paragraph: number) => { setNotice(undefined); setMode({ kind: 'edit', paragraph }); };
  useBackButton(shell === 'telegram' ? mode.kind === 'score' || mode.kind === 'waiting' ? close : toScore : null);
  // Проверка закончилась: новая — «было — стало»; нет — к правке с причиной (или к советам, если открыли посреди неё).
  useEssayWait(essay.id, mode.kind === 'waiting', (fresh) => {
    if (mode.kind !== 'waiting') return;
    const checked = fresh ? rewriteAfter(fresh, mode.before) : undefined;
    if (checked) { setMode({ kind: 'result', rewrite: checked }); return; }
    if (mode.paragraph === undefined) { setMode({ kind: 'score' }); return; }
    setMode({ kind: 'edit', paragraph: mode.paragraph });
    setNotice(fresh ? t.essay.errors.failed : t.essay.waitLong);
    setRecheck(fresh ? undefined : mode.before);
  });
  if (mode.kind === 'waiting') return <WaitView title={t.essay.scoreTitle(evaluation.words, essay.kind === 'mock')} close={close} />;
  // По умолчанию — абзац первого совета; можно выбрать любой (решение Даши 09.12.2026).
  if (mode.kind === 'score') return <ScoreMain essay={essay} evaluation={evaluation} quota={quota} close={close} onRewrite={() => edit(evaluation.tips[0]?.paragraph ?? 0)}
    onResult={(rewrite) => setMode({ kind: 'result', rewrite })} />;
  if (mode.kind === 'edit') return <EditView essay={essay} evaluation={evaluation} quota={quota} paragraph={mode.paragraph} edits={edits} setEdits={setEdits} notice={notice}
    recheck={recheck} onRechecked={() => setRecheck(undefined)}
    onSelect={edit} onBack={toScore} onResult={(rewrite) => setMode({ kind: 'result', rewrite })}
    onWait={(paragraph) => setMode({ kind: 'waiting', paragraph, before: essay.rewrites.length })} />;
  const rewrite = mode.rewrite;
  return <ResultView essay={essay} rewrite={rewrite} quota={quota} onBack={toScore}
    onAnother={() => edit(evaluation.tips.find((tip) => tip.paragraph !== rewrite.paragraph)?.paragraph ?? rewrite.paragraph)} />;
}

/** Проверка или оценка идёт на сервере: ждём здесь же, без кнопок — повторная отправка списала бы вторую оценку. */
function WaitView({ title, close }: { title: string; close: () => void }) {
  const { t } = useI18n();
  const heading = useHeading();
  return <FocusLayout training wide session scrollable><div className={mock.screen} data-section="essay">
    <Head title={title} onClose={close} closeLabel={t.essay.closeScore} />
    <Reading heading={heading} />
  </div></FocusLayout>;
}

function QuotaLine({ quota }: { quota: EssayQuota | undefined }) {
  const { t, locale } = useI18n();
  return quota && <p>{t.essay.quota(quota.remaining, quota.limit, day(quota.resetsAt, locale))}</p>;
}

function ScoreMain({ essay, evaluation, quota, close, onRewrite, onResult }: {
  essay: Essay; evaluation: EssayScore; quota: EssayQuota | undefined; close: () => void; onRewrite: () => void; onResult: (rewrite: EssayRewrite) => void;
}) {
  const { t } = useI18n();
  const heading = useHeading();
  const checked = useId();
  const mockEssay = essay.kind === 'mock';
  const tips = evaluation.tips;
  const done = { text: t.essay.done, disabled: false, onClick: close };
  return <FocusLayout training wide session scrollable footer={<SessionFooter>
    <TrainingActions {...mockEssay ? { primary: done } : { secondary: done, primary: { text: t.essay.rewrite, disabled: false, onClick: onRewrite } }} />
  </SessionFooter>}>
    <div className={mock.screen} data-section="essay">
      <Head title={t.essay.scoreTitle(evaluation.words, mockEssay)} onClose={close} closeLabel={t.essay.closeScore}>
        {!mockEssay && <DeleteEssay essay={essay} empty={false} onDeleted={close} />}
      </Head>
      <div className={styles.layout}>
        <div className={styles.side}>
          <h1 ref={heading} tabIndex={-1} className={styles.h}>{t.essay.tipsTitle(tips.length)}</h1>
          {tips.length > 0 && <ol className={styles.tips}>{tips.map((tip, index) => <TipItem key={index} tip={tip} n={index + 1} />)}</ol>}
          <Band band={evaluation.band} />
          <div className={styles.meta}>
            {/* Без таймера минут нет и пометки нет (решение Даши 10.12.2026): человек сам выбрал писать без ограничения. */}
            {essay.timed && evaluation.overTime && <p className={styles.time}><ClockIcon />{t.essay.overTime(evaluation.minutes)}</p>}
            {/* Пробник: пометка об оценке вырезана до модели, эссе оценено без неё (решение Даши 10.12.2026). */}
            {evaluation.ignoredFragments?.map((fragment, index) => <p key={`${index}:${fragment}`} className={styles.ignored}><AlertIcon />
              <span>{t.essay.ignored.before}<span lang="en">{fragment}</span>{t.essay.ignored.after}</span></p>)}
            <QuotaLine quota={quota} />
          </div>
          {essay.rewrites.length > 0 && <section className={styles.checked} aria-labelledby={checked}>
            <h2 id={checked} className={styles.label}>{t.essay.rewrites}</h2>
            <ul>{essay.rewrites.map((rewrite) => <li key={rewrite.id}>
              <button type="button" className={styles.checkedRow} onClick={() => onResult(rewrite)}>
                <b>{t.essay.resultTitle(rewrite.paragraph + 1)}</b><small>{t.essay.applied[rewrite.applied]}</small>
              </button>
            </li>)}</ul>
          </section>}
        </div>
        <Paper legend={tips.length > 0 && t.essay.legend}>
          {paragraphs(evaluation.body).map((text, index) => <p key={index} className={styles.para}><Num n={index + 1} /><Marked text={text} marks={marks(text, tips, index)} /></p>)}
        </Paper>
      </div>
    </div>
  </FocusLayout>;
}

function TipItem({ tip, n }: { tip: EssayTip; n: number }) {
  const { t } = useI18n();
  return <li className={styles.tip}>
    <span className={styles.marker} aria-hidden="true">{n}</span>
    <div className={styles.tipBody}>
      <span className={styles.kind}>{t.essay.kinds[tip.kind]} · {t.essay.paragraph(tip.paragraph + 1)}</span>
      <b className={styles.tipTitle}>{tip.title}</b>
      {tip.quote && <span className={styles.quote} lang="en">“{tip.quote}”</span>}
      <p className={styles.why}>{tip.body}</p>
      {tip.more > 0 && <p className={styles.find}><SearchIcon />{t.essay.more(tip.more)}</p>}
    </div>
  </li>;
}

/** Полоса на шкале 0–6: отрезок — «примерно», точка — «ближе к»; подписи шкалы обязательны (research/notes.md, 13). */
function Band({ band }: { band: EssayBand }) {
  const { t, locale } = useI18n();
  const text = bandText(band, locale);
  const title = useId();
  return <section className={styles.score} aria-labelledby={title}>
    <h2 id={title} className={styles.label}>{t.essay.bandTitle}</h2>
    <p className={styles.scoreLine}><span>{t.essay.about}</span><span className={styles.range}>{text.range}</span><span>{t.essay.closer}<b>{text.nearest}</b></span></p>
    <div className={styles.band} role="img" aria-label={t.essay.bandLabel(text.low, text.high, text.nearest)}>
      <div className={styles.track} style={{ '--from': band.low, '--to': band.high, '--at': band.nearest } as CSSProperties}>
        <span className={styles.bandRange} /><span className={styles.dot} />
      </div>
      <div className={styles.scale} aria-hidden="true">{[0, 1, 2, 3, 4, 5, 6].map((value) => <span key={value}>{value}</span>)}</div>
    </div>
    <p className={styles.note}>{t.essay.practice}</p>
  </section>;
}

/** Текст ученика — «лист»: номера абзацев на полях; абзацы по-английски, подписи — на языке интерфейса. */
function Paper({ legend, children }: { legend: ReactNode; children: ReactNode }) {
  const { t } = useI18n();
  const title = useId();
  return <section className={styles.paper} aria-labelledby={title}>
    <div className={styles.paperHead}><h2 id={title} className={styles.label}>{t.essay.yourText}</h2>{legend && <span className={styles.legend}>{legend}</span>}</div>
    <div className={styles.text} lang="en">{children}</div>
  </section>;
}

/** Номер абзаца на полях: видно цифру, диктор читает «абзац 4» — на этот номер ссылаются советы. */
function Num({ n, label }: { n: number; label?: string }) {
  const { t, locale } = useI18n();
  return <span className={styles.pn}><span className="visually-hidden" lang={locale}>{label ?? t.essay.paragraph(n)} </span><span aria-hidden="true">{n}</span></span>;
}

function Marked({ text, marks: list }: { text: string; marks: Mark[] }) {
  const { t, locale } = useI18n();
  const parts: ReactNode[] = [];
  let at = 0;
  for (const mark of list) {
    parts.push(text.slice(at, mark.start));
    if (mark.end > mark.start) parts.push(<mark key={`m${mark.start}`} className={styles.mark}>{text.slice(mark.start, mark.end)}</mark>);
    for (const n of mark.tips) parts.push(<span key={`t${n}`} className={styles.sup}><span className="visually-hidden" lang={locale}> {t.essay.tipMark(n)}</span><span aria-hidden="true">{n}</span></span>);
    at = mark.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

// ---------- X10 — переписать абзац ----------

function EditView({ essay, evaluation, quota, paragraph, edits, setEdits, notice, recheck, onRechecked, onSelect, onBack, onResult, onWait }: {
  essay: Essay; evaluation: EssayScore; quota: EssayQuota | undefined; paragraph: number; edits: Record<number, string>;
  setEdits: (update: (edits: Record<number, string>) => Record<number, string>) => void; notice: string | undefined;
  recheck: number | undefined; onRechecked: () => void;
  onSelect: (paragraph: number) => void; onBack: () => void; onResult: (rewrite: EssayRewrite) => void; onWait: (paragraph: number) => void;
}) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const owner = useAccount().id;
  const describe = useEssayError();
  const heading = useHeading();
  const tag = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const shown = useRef(paragraph);
  const { shell } = useShell();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(notice);
  // Набранный абзац не пропадает от случайного свайпа вниз в мини-аппе.
  useTrainingSwipes(shell === 'telegram');
  // Абзацы — текущего текста: после прошлых проверок в нём уже новые абзацы, номера те же (договор, rewriteEssayParagraph).
  const current = paragraphs(essay.body);
  const before = current[paragraph] ?? '';
  const text = edits[paragraph] ?? before;
  const next = text.trim();
  const tipIndex = evaluation.tips.findIndex((tip) => tip.paragraph === paragraph);
  const tip = evaluation.tips[tipIndex];
  // Выбран другой абзац — фокус в его поле: кнопка свёрнутого абзаца, на которую нажали, исчезла.
  useEffect(() => {
    if (shown.current === paragraph) return;
    shown.current = paragraph;
    field.current?.focus();
  }, [paragraph]);
  const check = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (recheck !== undefined) {
        const fresh = await fetchEssay(client, owner, essay.id);
        onRechecked();
        const checked = rewriteAfter(fresh, recheck);
        if (checked) { setEdits((edits) => withoutParagraph(edits, checked.paragraph)); onResult(checked); return; }
        if (fresh.evaluating) { onWait(paragraph); return; }
      }
      const result = await rewriteEssayParagraph(essay.id, { paragraph, text: next }, { deadlineMs: SCORING_DEADLINE_MS });
      applyEssay(client, owner, { ...essay, evaluating: false, body: result.body, revision: result.revision, rewrites: [...essay.rewrites, result.rewrite] }, result.quota);
      setEdits((edits) => withoutParagraph(edits, paragraph));
      onResult(result.rewrite);
    } catch (failure) {
      // Эссе удалили на другом устройстве (#78) — «Эссе не найдено», а не «Не получилось».
      if (isEssayGone(failure)) { essayVanished(client, owner, essay.id); setBusy(false); return; }
      // Ответ потерялся или проверка уже идёт: ждём сервер, а не отправляем снова (вторая оценка из 20).
      if (uncertainFailure(failure)) { onWait(paragraph); return; }
      setBusy(false);
      setError(describe(failure));
    }
  };
  // Проверка тратит одну оценку из 20 (решение Даши 09.12.2026): без правки её не отправить.
  const footer = <SessionFooter>
    {error && <p role="alert" className={mock.error}>{error}</p>}
    <TrainingActions primary={{ text: busy ? t.essay.checking : t.essay.check, disabled: !next || sameText(next, before) || quota?.remaining === 0, busy, onClick: () => void check() }} />
    {quota && <p className={training.note}>{quotaNote(quota, (remaining) => t.essay.cost(remaining, quota.limit), t.essay.errors.limit, locale)}</p>}
  </SessionFooter>;
  return <FocusLayout training wide session footer={footer}>
    <div className={mock.screen} data-section="essay">
      <Head back heading={heading} title={t.essay.editTitle} onClose={onBack} closeLabel={t.essay.backToTips} />
      <div className={styles.layout}>
        <div className={styles.side}>
          {tip && <div className={styles.tip}>
            <span className={styles.marker} aria-hidden="true">{tipIndex + 1}</span>
            <div className={styles.tipBody}>
              <span className={styles.kind}>{t.essay.tipOf(tipIndex + 1, paragraph + 1)}</span>
              <b className={styles.tipTitle}>{tip.title}</b>
              <p className={styles.why}>{tip.body}</p>
            </div>
          </div>}
          <p className={styles.howto}>{t.essay.howto}</p>
        </div>
        <Paper legend={t.essay.selected(paragraph + 1)}>
          {current.map((value, index) => index === paragraph
            ? <div key={index} className={styles.editing}>
              <Num n={index + 1} />
              <span id={tag} className={styles.editingTag} lang={locale}>{t.essay.editing(index + 1, tip && tipIndex + 1)}</span>
              {/* Пока идёт проверка, поле заперто: набранное после отправки пропало бы с ответом. */}
              <textarea ref={field} className={styles.editField} aria-labelledby={tag} value={text} readOnly={busy} maxLength={PARAGRAPH_MAX} spellCheck={false}
                onChange={(event) => { setError(undefined); setEdits((all) => ({ ...all, [paragraph]: oneParagraph(event.target.value) })); }} />
            </div>
            : <p key={index} className={styles.para}>
              <button type="button" className={styles.row} onClick={() => { setError(undefined); onSelect(index); }}>
                <Num n={index + 1} label={t.essay.editParagraph(index + 1)} /><span className={styles.rowText}>{edits[index] ?? value}</span>
              </button>
            </p>)}
          <span className={styles.count}>{t.essay.paragraphWords(countWords(text))}</span>
        </Paper>
      </div>
    </div>
  </FocusLayout>;
}

// ---------- X10 — было и стало ----------

function ResultView({ essay, rewrite, quota, onBack, onAnother }: { essay: Essay; rewrite: EssayRewrite; quota: EssayQuota | undefined; onBack: () => void; onAnother: () => void }) {
  const { t, locale } = useI18n();
  const heading = useHeading();
  const current = paragraphs(essay.body);
  const hidden = (text: string) => <span className="visually-hidden" lang={locale}>{text}: </span>;
  return <FocusLayout training wide session scrollable footer={<SessionFooter>
    <TrainingActions secondary={{ text: t.essay.another, disabled: false, onClick: onAnother }} primary={{ text: t.essay.done, disabled: false, onClick: onBack }} />
  </SessionFooter>}>
    <div className={mock.screen} data-section="essay">
      <Head back heading={heading} title={t.essay.resultTitle(rewrite.paragraph + 1)} onClose={onBack} closeLabel={t.essay.backToTips} />
      <div className={styles.layout}>
        <div className={styles.side}>
          <section className={styles.verdict}>
            <p className={styles.applied} data-applied={rewrite.applied}>{rewrite.applied === 'yes' ? <CheckIcon /> : <MinusIcon />}{t.essay.applied[rewrite.applied]}</p>
            <p className={styles.comment}>{rewrite.comment}</p>
          </section>
          <div className={styles.meta}><p>{t.essay.noRescore}</p><QuotaLine quota={quota} /></div>
        </div>
        <Paper legend={<span className={styles.key}><del className={styles.del}>{t.essay.was}</del><ins className={styles.ins}>{t.essay.became}</ins></span>}>
          {current.map((value, index) => index === rewrite.paragraph
            ? <p key={index} className={styles.para}><Num n={index + 1} />{wordDiff(rewrite.before, rewrite.after).map((part, at) => part.kind === 'same' ? <Fragment key={at}>{part.text}</Fragment>
              : part.kind === 'del' ? <del key={at} className={styles.del}>{hidden(t.essay.was)}{part.text}</del>
              : <ins key={at} className={styles.ins}>{hidden(t.essay.became)}{part.text}</ins>)}</p>
            : <p key={index} className={`${styles.para} ${styles.dim}`}><Num n={index + 1} /><span className={styles.rowText}>{value}</span></p>)}
        </Paper>
      </div>
    </div>
  </FocusLayout>;
}
