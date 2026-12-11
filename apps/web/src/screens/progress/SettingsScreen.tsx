import { isApiError, setLocale, signOutOtherSessions } from '@greprep/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { APP_VERSION } from '../../config';
import { ConfirmSheet } from '../../components/ConfirmSheet';
import { AlertIcon, CardIcon, CheckIcon, KeyIcon, MailIcon } from '../../components/icons';
import { GRE_DISCLAIMER } from '../../i18n/dict';
import { useI18n } from '../../i18n/i18n';
import type { Locale } from '../../i18n/locale';
import { BackLink } from '../../layout/AppLayout';
import { useTabHistory } from '../../layout/TabsContext';
import { sendUnsent, unsentOnDevice } from '../../session/beforeSignOut';
import { onUnauthorized, SESSION_KEY, useAccount, useSession, type SessionData } from '../../session/session';
import { HOME_PATH } from '../../homePath';
import type { Shell } from '../../shell';
import { useShell } from '../../shellContext';
import { applyTheme, readTheme, saveTheme, type Theme } from '../../styles/theme';
import { useBackButton } from '../../telegram/hooks';
import { telegramRuntime } from '../../telegram/runtime';
import { useOnline } from '../../useOnline';
import { useStillHere } from '../../useStillHere';
import { unsentTotal, type SignOutOptions, type Unsent } from '../../unsent';
import styles from '../screens.module.css';

/**
 * Тема — в хранилище устройства Telegram, когда оно есть (модуль SDK грузится только в мини-аппе), иначе — в браузере.
 * Вне компонента: import() внутри него React Compiler не умеет (reactCompiler.test.ts).
 */
async function storeTheme(next: Theme, shell: Shell): Promise<void> {
  await saveTheme(next, shell === 'telegram' ? (await import('../../telegram/sdk')).telegramThemeStorage() : undefined);
}

export function SettingsScreen(): ReactNode {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const { signOut } = useSession();
  const account = useAccount();
  const client = useQueryClient();
  const router = useRouter();
  const history = useTabHistory();
  const [busy, setBusy] = useState(false);
  const [localeBusy, setLocaleBusy] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const [large, setLarge] = useState(() => document.documentElement.dataset.textSize === 'large');
  const [failed, setFailed] = useState<string | null>(null);
  const [othersBusy, setOthersBusy] = useState(false);
  const [othersDone, setOthersDone] = useState(false);
  // Ответ на нажатие под списками: на низком телефоне он ниже края экрана — прокрутить к нему.
  const outcome = useRef<HTMLDivElement>(null);
  // Пока уходит неотправленное (до 5 с) — «Отправляем…» под списком и читалке: кнопка занята, но не выключена.
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (othersDone || failed || sending) outcome.current?.scrollIntoView?.({ block: 'nearest' });
  }, [othersDone, failed, sending]);
  useBackButton(shell === 'telegram' ? () => void router.navigate({ href: history.profileBack }) : null);
  // Неотправленное, которое не ушло и перед выходом: «Выйти и сохранить» / «Выйти и удалить» / «Отмена» (решение Даши
  // 11.12.2026, как Figma и Apple: выход не стирает прогресс молча, удаление — явный выбор для чужого компьютера).
  // 'unknown' — хранилище устройства не прочиталось: то же окно с «Не удалось проверить, всё ли отправлено».
  const online = useOnline();
  const stillHere = useStillHere();
  const [asking, setAsking] = useState<Unsent | 'unknown'>();
  const signOutButton = useRef<HTMLButtonElement>(null);
  // Отказ — новым элементом на каждое нажатие: тот же текст в прежнем role="alert" читалка второй раз не произнесёт.
  const [failedAt, setFailedAt] = useState(0);
  const fail = (text: string) => { setFailed(text); setFailedAt((count) => count + 1); };
  const finishSignOut = async (options: SignOutOptions = {}) => {
    setAsking(undefined); setBusy(true); setFailed(null);
    try { await signOut(options); }
    catch (error) {
      fail(isApiError(error) && error.kind === 'network' ? t.settings.signOutOffline : t.settings.signOutFailed); setBusy(false);
      signOutButton.current?.focus();
    }
  };
  // Выход стирает устройство, поэтому сначала уходит то, чего сервер ещё не получил; осталось — решает человек.
  const onSignOut = async () => {
    if (busy) return;
    // Без сети выйти нельзя (сессию гасит сервер) — не спрашиваем о том, что всё равно не случится (обзор 11.12.2026).
    if (!online) { fail(t.settings.signOutOffline); return; }
    // Прежнее «Вы вышли на других устройствах» не должно прозвучать снова, когда кончится «Отправляем…».
    setBusy(true); setFailed(null); setOthersDone(false);
    const here = stillHere();
    let left = await unsentOnDevice(account.id);
    if (left && unsentTotal(left) > 0) { setSending(true); await sendUnsent(account.id); setSending(false); left = await unsentOnDevice(account.id); }
    // Ушли с настроек, пока шла отправка, — выход не случается молча на другом экране.
    if (!here()) return;
    if (!left || unsentTotal(left) > 0) { setAsking(left ?? 'unknown'); setBusy(false); return; }
    await finishSignOut();
  };
  // Украденная или забытая на чужом компьютере сессия гаснет сразу; эта остаётся. Без окна подтверждения
  // (решение Даши 10.12.2026): на других устройствах достаточно войти заново.
  const onSignOutOthers = async () => {
    setOthersBusy(true); setFailed(null); setOthersDone(false);
    const haptic = (kind: 'success' | 'error') => telegramRuntime()?.hapticFeedback?.notificationOccurred.ifAvailable(kind);
    try { await signOutOtherSessions(); setOthersDone(true); haptic('success'); }
    catch (error) {
      haptic('error');
      // 401: сайт уводит на вход с «Вход закончился»; мини-апп входит заново молча — значит, о неудаче говорим мы,
      // а повторное нажатие уйдёт уже с новым токеном.
      if (isApiError(error) && error.status === 401) onUnauthorized(client, error, shell === 'telegram');
      if (!(isApiError(error) && error.status === 401) || shell === 'telegram') {
        setFailed(isApiError(error) && error.kind === 'network' ? t.settings.signOutOffline : t.settings.signOutFailed);
      }
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    setOthersBusy(false);
  };
  const changeLocale = async (next: Locale) => {
    if (localeBusy || next === locale) return;
    setLocaleBusy(true); setFailed(null);
    await client.cancelQueries({ queryKey: SESSION_KEY });
    client.setQueryData<SessionData>(SESSION_KEY, { user: { ...account, locale: next }, expired: false });
    try {
      const saved = await setLocale({ locale: next });
      client.setQueryData<SessionData>(SESSION_KEY, (current) => current?.user?.id === account.id ? { ...current, user: saved } : current);
    } catch {
      client.setQueryData<SessionData>(SESSION_KEY, (current) => current?.user?.id === account.id ? { ...current, user: { ...current.user, locale } } : current);
      setFailed(t.settings.localeFailed);
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    setLocaleBusy(false);
  };
  const changeTheme = async (next: Theme) => {
    if (themeBusy || next === theme) return;
    setFailed(null); setThemeBusy(true); setTheme(next); applyTheme(next);
    try { await storeTheme(next, shell); }
    catch { setTheme(theme); applyTheme(theme); setFailed(t.settings.saveFailed); }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    setThemeBusy(false);
  };
  const changeSize = (next: boolean) => {
    // Размер — до try: условного выражения внутри try React Compiler не умеет (reactCompiler.test.ts).
    const size = next ? 'large' : 'normal';
    try { localStorage.setItem('greprep.textSize', size); document.documentElement.dataset.textSize = size; setLarge(next); setFailed(null); }
    catch { setFailed(t.settings.saveFailed); }
  };
  const identity = shell === 'telegram' ? 'telegram' : account.identities.find((entry) => entry.provider === 'apple' || entry.provider === 'google')?.provider;
  const provider = identity === 'apple' ? t.signIn.apple : identity === 'google' ? t.signIn.google : t.settings.telegram;
  return <section className={styles.profileScreen}>
    {shell === 'site' && <BackLink fallback={HOME_PATH} narrowOnly />}
    <h1 className={styles.profileTitle}>{t.navigation.profile}</h1>
    <div className={styles.me}><span className={styles.avatar} aria-hidden="true">{Array.from(account.name.trim())[0]?.toLocaleUpperCase()}</span><span><b>{account.name}</b><small>{provider}</small></span></div>
    <ul className={styles.profileList}>
      <li className={styles.setting}><span>{t.settings.language}</span><Segment label={t.settings.language} disabled={localeBusy} values={[{ value: 'ru', label: 'Русский' }, { value: 'en', label: 'English' }]} selected={locale} change={(value) => void changeLocale(value)} /></li>
      <li className={styles.setting}><span>{t.settings.theme}</span><Segment label={t.settings.theme} disabled={themeBusy} values={[{ value: 'light', label: t.settings.light }, { value: 'dark', label: t.settings.dark }]} selected={theme} change={(value) => void changeTheme(value)} /></li>
      <li className={styles.setting}><span>{t.settings.textSize}</span><Segment label={t.settings.textSize} values={[{ value: false, label: t.settings.normal }, { value: true, label: t.settings.large }]} selected={large} change={changeSize} /></li>
    </ul>
    <ul className={styles.profileList}>{[{ text: t.settings.subscription, Icon: CardIcon }, { text: t.settings.identities, Icon: KeyIcon }, { text: t.settings.contact, Icon: MailIcon }].map(({ text, Icon }) => <li key={text}><button className={styles.setting} type="button" disabled><span className={styles.rowIcon}><Icon /></span><span>{text}</span></button></li>)}</ul>
    <ul className={styles.profileList}>
      <li><button className={styles.setting} type="button" onClick={() => void onSignOutOthers()} disabled={othersBusy}>{t.settings.signOutOthers}</button></li>
      {shell === 'site' && <li><button ref={signOutButton} className={styles.setting} type="button" onClick={() => void onSignOut()} aria-disabled={busy || undefined}>{t.settings.signOut}</button></li>}
    </ul>
    {asking && <ConfirmSheet title={asking === 'unknown' ? t.settings.signOutUnknownTitle : t.settings.signOutUnsentTitle}
      text={asking === 'unknown' ? t.settings.signOutKeepText : t.settings.signOutUnsentText(asking)} onCancel={() => setAsking(undefined)} actions={[
        { text: t.settings.signOutKeep, tone: 'primary', onClick: () => void finishSignOut({ keepUnsent: true }) },
        { text: t.settings.signOutDelete, tone: 'destructive', onClick: () => void finishSignOut() },
        { text: t.settings.signOutCancel, tone: 'secondary', onClick: () => setAsking(undefined) },
      ]} />}
    {/* Объявление — постоянной областью: вставленную вместе с текстом читалки объявляют через раз. Она вне потока
        (visually-hidden — absolute), а обёртка ответа — только вместе с ответом: пустая добавила бы отступ колонки. */}
    <span className="visually-hidden" role="status" aria-atomic="true">{sending ? t.settings.signOutSending : othersDone ? t.settings.signOutOthersDone : ''}</span>
    {(othersDone || failed || sending) && <div ref={outcome}>
      {sending && <p className={styles.done} aria-hidden="true">{t.settings.signOutSending}</p>}
      {othersDone && <p className={styles.done} aria-hidden="true"><CheckIcon />{t.settings.signOutOthersDone}</p>}
      {failed && <p key={failedAt} className={styles.error} role="alert"><AlertIcon />{failed}</p>}
    </div>}
    <footer className={styles.legal}><p lang="en">{GRE_DISCLAIMER}</p><p>{t.settings.version(APP_VERSION || 'dev')}</p></footer>
  </section>;
}

function Segment<T extends string | boolean>({ label, disabled = false, values, selected, change }: { label: string; disabled?: boolean; values: { value: T; label: string }[]; selected: T; change: (value: T) => void }) {
  return <div className={styles.segment} role="group" aria-label={label}>{values.map((entry) => <button type="button" key={String(entry.value)} disabled={disabled} aria-pressed={entry.value === selected} onClick={() => change(entry.value)}>{entry.label}</button>)}</div>;
}
