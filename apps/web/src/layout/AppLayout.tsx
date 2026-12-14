import { BrandMark } from '../components/BrandMark';
// Оболочка экранов после входа.
//   • AppGate — пускает только вошедших: сайт без сессии уводит на вход; мини-апп, который не смог войти по
//     initData, показывает причину и «Повторить».
//   • TabsLayout — нижние вкладки на телефоне, боковая панель на широком сайте.
import { isApiError } from '@greprep/api-client';
import { Link, Navigate, Outlet, useMatch, useMatchRoute, useRouter, useRouterState } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ExamProvider, ExamSelection, ExamSwitch } from '../screens/exams/ExamSelection';
import { BRAND_NAME } from '../config';
import { returnToSearch } from '../auth/returnTo';
import { BackIcon, ExamIcon, ProgressIcon, TrainIcon, WordsIcon } from '../components/icons';
import { FullScreenStatus } from '../components/FullScreenStatus';
import { useOnline } from '../useOnline';
import { useI18n } from '../i18n/i18n';
import { useSession } from '../session/session';
import { useShell } from '../shellContext';
import { telegramRuntime } from '../telegram/runtime';
import { loadSections, SCREEN_CHUNK_ROUTES } from '../sections';
import { useTrainingSwipes } from '../telegram/hooks';
import { useStoredTraining } from '../training/hooks';
import { useStoredWordSession } from '../learn/hooks';
import styles from './AppLayout.module.css';
import { TabHistoryProvider, useTabHistory } from './TabsContext';
import { TAB_ROOTS, tabForHref } from './tabHistory';
import { HOME_PATH } from '../homePath';

export function AppGate(): ReactNode {
  const { session } = useSession();
  const { t } = useI18n();
  const { shell } = useShell();
  const online = useOnline();
  const href = useRouterState({ select: (state) => state.location.href });
  // Navigate меняет адрес раньше, чем уходит AppGate: не заменяем исходный экран адресом самого входа. Адрес прошлых
  // отрисовок — состоянием, сверяемым во время рендера: ref при отрисовке не пишется и не читается (react.dev, useRef).
  const [returnTo, setReturnTo] = useState(href);
  if (session.status !== 'signedOut' && returnTo !== href) setReturnTo(href);
  const router = useRouter();
  useEffect(() => {
    if (session.status !== 'signedIn') return;
    const preload = () => {
      if (navigator.onLine) {
        // Необязательный фон: при отказе переход покажет «Нет сети» с повтором; online попробует догрузить.
        void loadSections().catch(() => {});
        // Куски экранов тренировки, слов, пробника и эссе — тоже заранее: «Продолжить» без сети в метро должно открыть
        // экран, а не «Нет сети» (обзор 10.12.2026). При экономии трафика — только по переходу.
        if (!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) {
          for (const id of SCREEN_CHUNK_ROUTES) void Promise.resolve(router.loadRouteChunk(router.routesById[id])).catch(() => {});
        }
      }
    };
    // Даём первому экрану кадр, прежде чем догружать вкладки.
    const frame = requestAnimationFrame(preload);
    window.addEventListener('online', preload);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('online', preload); };
  }, [session.status, router]);
  // Сверяем id маршрута: сопоставление одного пути приняло бы /training/new за id тренировки.
  const questionId = useMatch({ from: '/app/training/$trainingId', shouldThrow: false, select: (match) => match.params.trainingId });
  const report = useMatch({ from: '/app/training/$trainingId/report/$position', shouldThrow: false, select: () => true });
  // Теория — длинное чтение, часто посреди тренировки: свайп вниз у верха статьи не сворачивает мини-апп.
  const theory = useMatch({ from: '/app/theory/$topicId', shouldThrow: false, select: () => true });
  const training = useStoredTraining(questionId ?? '', shell === 'telegram' && Boolean(questionId));
  // Незаконченное занятие словами — так же: случайный свайп не закрывает мини-апп посреди шага.
  const wordSessionId = useMatch({ from: '/app/learn/session/$sessionId', shouldThrow: false, select: (match) => match.params.sessionId });
  const words = useStoredWordSession(wordSessionId ?? '', shell === 'telegram' && Boolean(wordSessionId));
  // Один владелец свайпа переживает переход вопрос ↔ жалоба и вопрос ↔ теория, включая загрузку ленивого маршрута.
  useTrainingSwipes(shell === 'telegram' && session.status === 'signedIn' &&
    (Boolean(report) || Boolean(theory) || Boolean(questionId && (training.isPending || training.data && !training.data.finish))
      || Boolean(wordSessionId && (words.isPending || words.data && !words.data.finish))));
  if (session.status === 'signedOut') {
    return <Navigate to="/signin" search={{ ...(!session.signedOutByUser && returnToSearch(returnTo)), ...(session.expired && { reason: 'expired' }) }} replace />;
  }
  if (session.status === 'error') {
    const offline = isApiError(session.error) && session.error.kind === 'network';
    const tooMany = isApiError(session.error) && session.error.code === 'too_many_requests';
    // initData протухла (мини-апп свёрнут дольше недели): «Повторить» шлёт её же по кругу — помогает только
    // открыть мини-апп заново, тогда Telegram даст свежую. Другие отказы initData — прежний экран и отчёт.
    if (shell === 'telegram' && isApiError(session.error) && session.error.code === 'init_data_expired') {
      return <FullScreenStatus live title={t.signIn.reopenTitle} text={t.signIn.reopenText} action={{ label: t.signIn.close, onClick: () => telegramRuntime()?.miniApp.close.ifAvailable() }} />;
    }
    return (
      <FullScreenStatus
        live
        title={offline ? t.home.offlineTitle : t.signIn.failedTitle}
        text={offline ? t.signIn.offline : tooMany ? t.signIn.tooMany : t.home.failedText}
        retry={{ retrying: session.retrying, onRetry: session.retry }}
      />
    );
  }
  if (session.status === 'loading') return <FullScreenStatus live title={online ? t.tabs.train : t.home.offlineTitle} text={online ? t.home.loading : t.home.offlineText} />;
  return <ExamProvider><TabHistoryProvider key={`${session.user.id}:${session.user.activeExam}`}>{session.user.activeExam === null ? <ExamSelection /> : <Outlet />}</TabHistoryProvider></ExamProvider>;
}

const TABS = [
  { to: HOME_PATH, key: 'train', Icon: TrainIcon },
  { to: '/words', key: 'words', Icon: WordsIcon },
  { to: '/exam', key: 'exam', Icon: ExamIcon },
  { to: '/progress', key: 'progress', Icon: ProgressIcon },
] as const;

export function TabsLayout(): ReactNode {
  const matchRoute = useMatchRoute();
  const nested = Boolean(matchRoute({ to: '/settings' }) || matchRoute({ to: '/words/$wordId' }));
  // История «Прогресса» (G7, G8) — шаг внутри вкладки: вкладки остаются (макеты G7 и G8), а вместо шапки раздела —
  // «Назад» (на сайте ссылка, в мини-аппе кнопка Telegram).
  // Выбор темы эссе (X8) — тоже шаг внутри вкладки «Экзамен».
  const inner = Boolean(matchRoute({ to: '/progress/history', fuzzy: true }) || matchRoute({ to: '/exam/essay' }));
  return <ShellFrame nested={nested} header={!inner}><Outlet /></ShellFrame>;
}

function ShellFrame({ children, nested = false, wide = false, training = false, header = true, footer }: { children: ReactNode; nested?: boolean; wide?: boolean; training?: boolean; header?: boolean; footer?: ReactNode }) {
  const { shell } = useShell();
  return <div className={styles.frame} data-shell={shell} data-tabs data-nested={nested || undefined} data-wide={wide || undefined} data-training={training || undefined}>
    {shell === 'site' && <SiteNav />}
    <main className={`app-shell ${styles.main}`} id="main"><div className={styles.column}>
      {header && !nested && !training && <SectionHeader />}
      {children}
    </div></main>
    {footer}<TabBar />
  </div>;
}

function TabLink({ tab, className }: { tab: typeof TABS[number]; className: string | undefined }) {
  const { t } = useI18n();
  const history = useTabHistory();
  const router = useRouter();
  const href = useRouterState({ select: (state) => state.location.href });
  const { shell } = useShell();
  const localHref = shell === 'telegram' ? href.replace(/^\/tg(?=[/?#]|$)/, '') || '/' : href;
  const active = localHref.split(/[?#]/)[0] === '/settings' ? undefined : tabForHref(localHref) ?? history.active;
  return <Link to={tab.to} className={className} aria-current={active === tab.key ? 'page' : undefined}
    onClick={(e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      // Нажатие на уже выбранную вкладку возвращает к её началу, как в iOS, у всех вкладок (решение Даши 06.12.2026):
      // «Прогресс» во всей истории — на «Прогресс», «Тренировка» в конструкторе — на главную. Другая вкладка
      // открывает свой последний адрес.
      void router.navigate({ href: active === tab.key ? TAB_ROOTS[tab.key] : history.destination(tab.key) });
    }}>
    <tab.Icon /><span>{t.tabs[tab.key]}</span>
  </Link>;
}

function TabBar(): ReactNode {
  const { t } = useI18n();
  return <nav aria-label={t.tabs.sections} className={`tabbar ${styles.tabBar}`}>
    {TABS.map((tab) => <TabLink key={tab.key} tab={tab} className={styles.tab} />)}
  </nav>;
}

function ProfileLink({ compact = false }: { compact?: boolean }): ReactNode {
  const { t } = useI18n();
  const { session } = useSession();
  const name = session.status === 'signedIn' ? session.user.name : '';
  return <Link to="/settings" aria-label={compact ? t.navigation.profile : undefined} className={compact ? styles.topAvatar : styles.profile}
    activeProps={{ 'aria-current': 'page' }}>
    <span className={styles.avatar} aria-hidden="true">{Array.from(name.trim())[0]?.toLocaleUpperCase() ?? ''}</span>
    {!compact && <span className={styles.profileText}><b title={name}>{name}</b><small>{t.navigation.profile}</small></span>}
  </Link>;
}

function SectionHeader(): ReactNode {
  return <header className={styles.sectionHeader}><ExamSwitch /><ProfileLink compact /></header>;
}

function SiteNav(): ReactNode {
  const { t } = useI18n();
  return <aside className={styles.sideWrap}><nav aria-label={t.tabs.sections} className={styles.side}>
    <span className={styles.brand}><BrandMark />{BRAND_NAME}</span>
    <ExamSwitch />
    {TABS.map((tab) => <TabLink key={tab.key} tab={tab} className={styles.navItem} />)}
    <ProfileLink />
  </nav></aside>;
}

/**
 * Экран сессии без вкладок (шаг ленты): режим фокуса — без панели и капсулы, та же колонка
 * (DESIGN.md, «Navigation»: «сессии — режим фокуса без панели»).
 */
const FooterHost = createContext<HTMLElement | null>(null);

/** Форма владеет состоянием действия, а панель остаётся вне прокрутки общей оболочки. */
export function FocusFooter({ children, inlineOnWide = false }: { children: ReactNode; inlineOnWide?: boolean }): ReactNode {
  const host = useContext(FooterHost);
  const { shell } = useShell();
  // Граница layout.breakpoint-wide; CSS media и matchMedia не принимают var().
  const [wide, setWide] = useState(() => matchMedia('(min-width: 900px)').matches);
  useEffect(() => {
    if (!inlineOnWide || shell !== 'site') return;
    const media = matchMedia('(min-width: 900px)');
    const changed = () => setWide(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, [inlineOnWide, shell]);
  return inlineOnWide && shell === 'site' && wide ? children : host && createPortal(children, host);
}

/**
 * scrollable — прокрутку можно взять с клавиатуры (WCAG 2.1.1, axe scrollable-region-focusable): экраны слов, где в
 * прокручиваемой части нет ни одной кнопки (карточка, итог), а все действия — в панели снизу.
 */
export function FocusLayout({ children, footer, training = false, wide = false, session = false, tabs = false, scrollable = false }: { children: ReactNode; footer?: ReactNode; training?: boolean; wide?: boolean; session?: boolean; tabs?: boolean; scrollable?: boolean }): ReactNode {
  const { shell } = useShell();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  if (tabs) return <FooterHost.Provider value={host}><ShellFrame training wide={wide} footer={<div className={styles.footerHost} ref={setHost} />}>{children}</ShellFrame></FooterHost.Provider>;
  return (
    <FooterHost.Provider value={host}><div className={styles.frame} data-shell={shell} data-nested data-training={training || undefined} data-wide={wide || undefined} data-session={session || undefined} data-footer={Boolean(footer) || undefined}>
      <main className={`app-shell ${styles.main}`} id="main" tabIndex={scrollable ? 0 : undefined}>
        <div className={styles.column}>{children}</div>
      </main>
      {footer}
      <div className={styles.footerHost} ref={setHost} />
    </div></FooterHost.Provider>
  );
}

/**
 * «Назад» на сайте для вложенных экранов (в мини-аппе — кнопка «назад» Telegram). narrowOnly — только уже 600 px:
 * шире у того же экрана есть панель разделов.
 */
export function BackLink({ fallback, narrowOnly = false }: { fallback: typeof HOME_PATH | '/progress'; narrowOnly?: boolean }): ReactNode {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <Link
      to={fallback}
      className={narrowOnly ? `${styles.back} ${styles.narrowOnly}` : styles.back}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        // Пришли изнутри приложения — назад по истории (сохраняется прокрутка); открыли по ссылке — в раздел.
        if (router.history.canGoBack()) {
          e.preventDefault();
          router.history.back();
        }
      }}
    >
      <BackIcon />
      {t.back}
    </Link>
  );
}
