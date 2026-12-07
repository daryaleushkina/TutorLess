import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSession } from '../session/session';
import { useOnline } from '../useOnline';
import { MockOfflineError, mockRepository } from './repository';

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
  const query = useQuery({ queryKey: [MOCK_KEY, session.status === 'signedIn' ? session.user.id : null, id],
    queryFn: async () => await mockRepository.load(id) ?? null,
    // Без сети запрос повторится сам, когда она вернётся (при networkMode 'always' TanStack Query этого не делает).
    enabled: session.status === 'signedIn' && storage === 'ready', networkMode: 'always', retry: false, refetchOnReconnect: true });
  const offline = query.error instanceof MockOfflineError;
  return { ...query, data: storage === 'ready' ? query.data : undefined, storage, offline, failed: query.isError && !offline };
}

/**
 * Копия сверяется с сервером при открытии с сетью и заново — когда сеть вернулась: часть могла закрыться по
 * времени, попытку могли продолжить на другом устройстве. Не в queryFn: его перезапускает каждая запись ответа.
 */
export function useMockRefresh(id: string): void {
  const storage = useMockStorage();
  const online = useOnline();
  const done = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Без сети сверки нет, а после её возврата нужна новая: пока сети не было, сервер мог уйти вперёд.
    if (!online) { done.current = undefined; return; }
    if (storage !== 'ready' || done.current === id) return;
    done.current = id;
    // Сначала очередь, потом сверка, и обе под замком очереди (refresh): чтение после дедлайна закрывает часть на
    // сервере, а снимок не должен лечь поверх ответа, подтверждённого во время чтения.
    // Фон: отказы сервера уже обработаны в refresh (401 — вход, сбой — отчёт); без сети работает своя копия.
    void mockRepository.refresh(id).catch(() => {});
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
