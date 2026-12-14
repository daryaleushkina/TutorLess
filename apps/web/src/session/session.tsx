// Сессия: кто вошёл. Мини-апп входит сам, по initData (ноль экранов на входе, PRODUCT.md «Operating Context»),
// токен держит в памяти — после перезапуска мини-апп снова входит по свежей initData. Сайт ходит с кукой
// __Host-session (HttpOnly — скрипту её не видно) и узнаёт, кто вошёл, у /api/me.
import {
  ApiError,
  configureHttp,
  getMe,
  isApiError,
  signInWithTelegramMiniApp,
  signOut as apiSignOut,
  type User,
} from '@greprep/api-client';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, type ReactNode } from 'react';
import { reportError } from '../errors/report';
import type { TelegramLaunch } from '../telegram/sdk';
import { TRAINING_HEADERS } from '../training/capabilities';
import type { SignOutOptions } from '../unsent';
import { isRetrying, useHeldError } from '../heldError';

export const SESSION_KEY = ['session'] as const;

/** Токен мини-аппа — только в памяти вкладки (api/openapi.yaml, Session.token). */
let miniAppToken: string | null = null;
/** Номер токена: растёт при каждой смене, запросы помнят, под каким ушли (ApiError.authTag). */
let authTag = 0;
configureHttp({ getToken: () => miniAppToken, getAuthTag: () => authTag, headers: TRAINING_HEADERS });

function setMiniAppToken(token: string | null): void {
  miniAppToken = token;
  authTag++;
}

export function currentAuthTag(): number {
  return authTag;
}

export type Session =
  | { status: 'loading' }
  | { status: 'signedIn'; user: User }
  /** expired — сессия была и кончилась (сервер ответил 401): на экране входа — «Вход закончился». */
  | { status: 'signedOut'; expired: boolean; signedOutByUser?: true }
  | { status: 'error'; error: unknown; retry: () => void; retrying: boolean };

interface SessionApi {
  session: Session;
  /** Вошли на сайте (кнопкой или подменой): сервер уже поставил куку, здесь — кто вошёл. */
  signedIn: (user: User) => Promise<void>;
  /** keepUnsent — неотправленное остаётся на устройстве до следующего входа того же человека (unsent.ts). */
  signOut: (options?: SignOutOptions) => Promise<void>;
}

const SessionContext = createContext<SessionApi | null>(null);

/** Данные запроса сессии: человек или null (не вошёл); expired — помечает, что сессия кончилась сама. */
export type SessionData = { user: User | null; expired: boolean; signedOutByUser?: true; keepUnsent?: true };

/**
 * Вход мини-аппа заранее, пока Telegram отвечает про окно: SessionProvider найдёт тот же запрос в кэше
 * (ключ SESSION_KEY) и не пошлёт второй.
 */
export function prefetchMiniAppSession(queryClient: QueryClient, initDataRaw: string): void {
  void queryClient.prefetchQuery({ queryKey: SESSION_KEY, queryFn: () => loadSession({ initDataRaw }), staleTime: Infinity });
}

async function loadSession(launch: Pick<TelegramLaunch, 'initDataRaw'> | null): Promise<SessionData> {
  if (launch) {
    const res = await signInWithTelegramMiniApp({ initData: launch.initDataRaw });
    // Вход по initData — всегда с токеном в теле (transport bearer); без него мини-апп не сможет ни одного запроса.
    if (!res.token) throw new ApiError('contract', { status: 200, message: 'telegram-mini-app sign-in returned no token' });
    setMiniAppToken(res.token);
    return { user: res.user, expired: false };
  }
  try {
    const user = await getMe();
    return { user, expired: false };
  } catch (e) {
    if (isApiError(e) && e.status === 401) return { user: null, expired: false };
    throw e;
  }
}

export function SessionProvider({ launch, children }: { launch: TelegramLaunch | null; children: ReactNode }): ReactNode {
  const queryClient = useQueryClient();
  // Отказ входа держится до ответа «Повторить» (#110): экран не сменяется на «Загрузку» и обратно.
  const query = useHeldError(useQuery({
    queryKey: SESSION_KEY,
    queryFn: () => loadSession(launch),
    staleTime: Infinity,
  }));

  // Ответ сервера не по договору при входе — ошибка у нас, а не у человека: в отчёт. Отказ подписи initData
  // (не просрочка) — тоже у нас: чужой токен бота на сервере, часы сервера.
  const error = query.error;
  useEffect(() => {
    if (isApiError(error) && (error.kind === 'contract' || error.code === 'invalid_init_data')) reportError(error);
  }, [error]);

  let session: Session;
  // Ошибка — раньше данных: мини-апп, который не смог войти заново, не должен показывать прошлую сессию.
  if (query.isError) {
    session = { status: 'error', error: query.error, retry: () => void query.refetch(), retrying: isRetrying(query) };
  } else if (query.data) {
    session = query.data.user ? { status: 'signedIn', user: query.data.user } : { status: 'signedOut', expired: query.data.expired, signedOutByUser: query.data.signedOutByUser };
  } else {
    session = { status: 'loading' };
  }

  const api: SessionApi = {
    session,
    signedIn: async (user) => {
      // Запрос «кто вошёл», отправленный до входа (кука ещё не стояла), ответит «никто» позже — и затёр бы
      // только что открытую сессию. Сначала его отменяем, потом записываем вошедшего.
      await queryClient.cancelQueries({ queryKey: SESSION_KEY });
      queryClient.setQueryData<SessionData>(SESSION_KEY, { user, expired: false });
    },
    signOut: async (options?: SignOutOptions) => {
      try {
        await apiSignOut();
      } catch (e) {
        // 401 — сессии на сервере уже нет (вышли в другой вкладке, срок кончился): цель выхода достигнута, данные
        // с экрана всё равно стираем. Остальные отказы — экран как был: кука, может быть, ещё жива.
        if (!(isApiError(e) && e.status === 401)) throw e;
      }
      setMiniAppToken(null);
      forgetUserData(queryClient, false, options?.keepUnsent ?? false);
    },
  };
  return <SessionContext value={api}>{children}</SessionContext>;
}

export function useSession(): SessionApi {
  const api = use(SessionContext);
  if (!api) throw new Error('useSession outside SessionProvider');
  return api;
}

/** Только внутри AppGate: загрузку и отсутствие аккаунта уже обработала оболочка. */
export function useAccount(): User {
  const { session } = useSession();
  if (session.status !== 'signedIn') throw new Error('account screen outside signed-in AppGate');
  return session.user;
}

/**
 * Сессия кончилась посреди работы (сервер ответил 401 на запрос данных). Сайт — на вход с «Вход закончился»;
 * мини-апп — входит заново по initData (её срок — сутки; дальше Telegram даст свежую при следующем запуске).
 * false — 401 ничего не меняет (поздний ответ старого входа или повтор чаще раза в 10 секунд): хранилищам
 * тренировок и пробников ждать нового входа незачем, иначе они остались бы на паузе до перезагрузки.
 */
export function onUnauthorized(queryClient: QueryClient, error: unknown, isMiniApp: boolean): boolean {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  if (isMiniApp) {
    // Запрос ушёл под старым токеном, а новый уже есть — его не трогаем.
    if (error.authTag !== undefined && error.authTag !== authTag) return false;
    // Не чаще раза в 10 секунд: если сервер отвечает 401 и свежей сессии, заново не входим по кругу —
    // экран покажет ошибку как есть.
    const now = Date.now();
    if (now - lastReauthAt < REAUTH_EVERY_MS) return false;
    lastReauthAt = now;
    setMiniAppToken(null);
    void queryClient.refetchQueries({ queryKey: SESSION_KEY }).then(() => {
      // Вошли заново — перечитать то, что упало на старой сессии; не вошли — экран входа скажет, а запросы без
      // токена слать незачем.
      if (queryClient.getQueryState(SESSION_KEY)?.status !== 'success') return;
      return queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
    });
    return true;
  }
  forgetUserData(queryClient, true);
  return true;
}

const REAUTH_EVERY_MS = 10_000;
let lastReauthAt = 0;

/** Для тестов: каждый тест — свежий запуск мини-аппа. */
export function resetReauthForTests(): void {
  lastReauthAt = 0;
}

/** Чужие данные в кэше после выхода не остаются: следующий, кто войдёт на этом компьютере, их не увидит. */
function forgetUserData(queryClient: QueryClient, expired: boolean, keepUnsent = false): void {
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
  queryClient.setQueryData<SessionData>(SESSION_KEY, { user: null, expired, ...(!expired && { signedOutByUser: true }), ...(keepUnsent && { keepUnsent: true }) });
}
