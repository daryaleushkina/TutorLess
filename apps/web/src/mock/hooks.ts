import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSession } from '../session/session';
import { useOnline } from '../useOnline';
import { MockOfflineError, mockRepository } from './repository';
import { useHeldError } from '../heldError';

/** Ключи запросов пробника: копии на устройстве — ['mock', …], сервер — ['mocks', …] (список X1) и ['mock-result', …]. */
export const MOCK_KEY = 'mock';
export const MOCKS_KEY = 'mocks';

/** Изменения своей и соседней вкладки читаются заново; сервер принял очередь — список попыток X1 уже другой. */
export function useMockUpdates(): void {
  const client = useQueryClient();
  useEffect(() => mockRepository.store.subscribe((change) => {
    void client.invalidateQueries({ queryKey: [MOCKS_KEY] });
    void client.invalidateQueries({ predicate: (query) => query.queryKey[0] === MOCK_KEY &&
      (change.kind === 'owner' || query.queryKey[2] === 'active' || change.ids.includes(String(query.queryKey[2]))) });
  }), [client]);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') mockRepository.requestSync(); };
    window.addEventListener('online', mockRepository.requestSync);
    document.addEventListener('visibilitychange', visible);
    return () => { window.removeEventListener('online', mockRepository.requestSync); document.removeEventListener('visibilitychange', visible); };
  }, []);
}

export function useMockStorage() { return useSyncExternalStore(mockRepository.subscribe, mockRepository.storageStatus); }

/** Попытка с устройства; нет — с сервера. Без сети и без копии — offline, экран предложит повтор. */
export function useStoredMock(id: string) {
  const { session } = useSession();
  const storage = useMockStorage();
  // Отказ держится до ответа перезапроса (#110): смена владельца хранилища перезапрашивает попытку — экран не мигает.
  const query = useHeldError(useQuery({ queryKey: [MOCK_KEY, session.status === 'signedIn' ? session.user.id : null, id],
    queryFn: async () => await mockRepository.load(id) ?? null,
    // Без сети запрос повторится сам, когда она вернётся (при networkMode 'always' TanStack Query этого не делает).
    enabled: session.status === 'signedIn' && storage === 'ready', networkMode: 'always', retry: false, refetchOnReconnect: true }));
  const offline = query.error instanceof MockOfflineError;
  return { ...query, data: storage === 'ready' ? query.data : undefined, storage, offline, failed: query.isError && !offline };
}

/**
 * Копия сверяется с сервером при открытии и заново — когда сеть вернулась: часть могла закрыться по времени,
 * попытку могли продолжить на другом устройстве. Не в queryFn: его перезапускает каждая запись ответа.
 * Сверка сделана, только если чтение дошло до сервера. Иначе (нет сети, 5xx, очередь не ушла) — повтор по событию
 * online и при возврате на вкладку, как у очереди: при холодном старте без сети onlineManager всё равно считает,
 * что сеть есть, и его значение при её возврате не меняется — эффект сам не перезапустится.
 * Событие, пришедшее во время сверки, не теряется: если та не дошла, следующая идёт сразу (#105).
 */
export function useMockRefresh(id: string): void {
  const storage = useMockStorage();
  const online = useOnline();
  const done = useRef<string | undefined>(undefined);
  // Событие пришло, пока сверка шла: оно просило свою, и если идущая не дойдёт до сервера, эта сверка — его.
  const askedDuring = useRef(false);
  useEffect(() => {
    // Без сети сверки нет, а после её возврата нужна новая: пока сети не было, сервер мог уйти вперёд.
    if (!online) { done.current = undefined; return; }
    if (storage !== 'ready') return;
    let live = true;
    const refresh = () => {
      // Сверка идёт или уже сделана — второй разом не нужно; идущая, если не дойдёт, запустит следующую.
      if (done.current === id) { askedDuring.current = true; return; }
      done.current = id;
      askedDuring.current = false;
      const settle = (reached: boolean) => {
        if (reached || done.current !== id) return;
        done.current = undefined;
        if (live && askedDuring.current) refresh();
      };
      // Сначала очередь, потом чтение, и обе под замком очереди (refresh): чтение после дедлайна закрывает часть на
      // сервере, а снимок не должен лечь поверх ответа, подтверждённого во время чтения. Отказы сервера уже
      // обработаны в refresh (401 — вход, сбой — отчёт); не дошло — повтор по событию.
      void mockRepository.refresh(id).then(settle, () => settle(false));
    };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => { live = false; window.removeEventListener('online', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [storage, id, online]);
}

/** Незаконченная попытка на устройстве — «Продолжить» на вкладке «Экзамен», даже без сети. */
export function useActiveMock() {
  const { session } = useSession();
  const storage = useMockStorage();
  const query = useQuery({ queryKey: [MOCK_KEY, session.status === 'signedIn' ? session.user.id : null, 'active'],
    queryFn: async () => await mockRepository.active() ?? null, enabled: session.status === 'signedIn' && storage === 'ready', networkMode: 'always' });
  return storage === 'ready' ? query.data ?? undefined : undefined;
}
