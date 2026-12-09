import { getWordsToday, type Exam } from '@greprep/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useSession } from '../session/session';
import { useTrainingStorage } from '../training/hooks';
import { wordPlayer, type PlayResult } from './audio';
import { WordSessionOfflineError, wordRepository } from './repository';

const LEARN_KEY = 'learn';

/**
 * Записи своей и соседней вкладки перечитываются заново; ушла очередь — счётчики «на сегодня» уже другие. Сервер принял
 * старт, «Уже знаю» или конец — карточки словаря (inStudy, known) тоже: иначе кэш (staleTime 30 с) покажет старые.
 */
export function useWordUpdates(): void {
  const client = useQueryClient();
  useEffect(() => wordRepository.store.base.subscribe((change) => {
    if (change.kind !== 'words' && change.kind !== 'owner') return;
    void client.invalidateQueries({ queryKey: [LEARN_KEY] });
    void client.invalidateQueries({ queryKey: ['words-today'] });
    if (change.kind === 'words' && change.confirmed) void client.invalidateQueries({ queryKey: ['word'] });
  }), [client]);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') wordRepository.requestSync(); };
    window.addEventListener('online', wordRepository.requestSync);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', wordRepository.requestSync);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
}

/** «N слов на сегодня» (W1) и состав занятия (W9): сроков и дат клиент не получает. */
export function useWordsToday(exam: Exam) {
  const { session } = useSession();
  return useQuery({ queryKey: ['words-today', session.status === 'signedIn' ? session.user.id : null, exam],
    queryFn: ({ signal }) => getWordsToday({ exam }, { signal }), enabled: session.status === 'signedIn' });
}

/** Незаконченное занятие экзамена на этом устройстве: блок W1 продолжает его, а не начинает новое. */
export function useActiveWordSession(exam: Exam) {
  const { session } = useSession();
  const storage = useTrainingStorage();
  const query = useQuery({ queryKey: [LEARN_KEY, session.status === 'signedIn' ? session.user.id : null, 'active', exam],
    queryFn: async () => await wordRepository.active(exam) ?? null, enabled: session.status === 'signedIn' && storage === 'ready', networkMode: 'always' });
  return storage === 'ready' ? query.data : null;
}

/**
 * Занятие с устройства; нет его здесь — с сервера (другое устройство или оболочка). Без сети запрос повторится сам,
 * когда она вернётся (при networkMode 'always' TanStack Query этого сам не делает), а не трижды подряд сейчас.
 */
export function useStoredWordSession(id: string, enabled = true) {
  const { session } = useSession();
  const storage = useTrainingStorage();
  const query = useQuery({ queryKey: [LEARN_KEY, session.status === 'signedIn' ? session.user.id : null, id],
    queryFn: async () => await wordRepository.get(id) ?? await wordRepository.load(id) ?? null,
    enabled: enabled && session.status === 'signedIn' && storage === 'ready', networkMode: 'always', retry: false, refetchOnReconnect: true });
  const offline = query.error instanceof WordSessionOfflineError;
  return { ...query, data: storage === 'ready' ? query.data : null, offline, failed: query.isError && !offline };
}

type Load = 'idle' | 'loading' | 'unavailable';

/**
 * Звук одного файла: загрузка с устройства или сервера, игра через общий плеер, «играет ли сейчас». Живёт здесь, а не
 * в Listen.tsx: им пользуются и занятие, и карточка словаря, а модуль грузится с первым экраном — общая зависимость двух
 * ленивых пакетов иначе стала бы отдельным файлом и без сети отравила бы повтор import() (sections.build.test.ts).
 */
export function useWordSound(exam: Exam, audioKey: string | undefined) {
  const [load, setLoad] = useState<Load>('idle');
  const playing = useSyncExternalStore(
    useCallback((notify: () => void) => wordPlayer.subscribe(() => notify()), []),
    () => audioKey !== undefined && wordPlayer.current() === audioKey,
  );
  // Другой файл — другая попытка: прежний отказ к нему не относится.
  useEffect(() => { setLoad('idle'); }, [audioKey]);
  const play = async (slow = false): Promise<PlayResult> => {
    if (!audioKey) return 'failed';
    setLoad('loading');
    const data = await wordRepository.audio(exam, audioKey);
    if (!data) { setLoad('unavailable'); return 'failed'; }
    setLoad('idle');
    return wordPlayer.play(audioKey, data, slow);
  };
  return { available: audioKey !== undefined && load !== 'unavailable', loading: load === 'loading', playing, play };
}
