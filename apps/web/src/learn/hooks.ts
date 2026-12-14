import { getWordsToday, type Exam } from '@greprep/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSession } from '../session/session';
import { useTrainingStorage } from '../training/hooks';
import { wordPlayer, type PlayResult } from './audio';
import { WordSessionOfflineError, wordRepository } from './repository';
import { useHeldError } from '../heldError';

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

/** «N слов на сегодня» (W1) и состав занятия (W9): сроков и дат клиент не получает. «Сегодня» — по суткам человека
 * (с 04:00 в его зоне), поэтому зона идёт в запрос. */
export function useWordsToday(exam: Exam) {
  const { session } = useSession();
  return useQuery({ queryKey: ['words-today', session.status === 'signedIn' ? session.user.id : null, exam],
    queryFn: ({ signal }) => getWordsToday({ exam, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, { signal }), enabled: session.status === 'signedIn' });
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
  // Отказ держится до ответа перезапроса (#110).
  const query = useHeldError(useQuery({ queryKey: [LEARN_KEY, session.status === 'signedIn' ? session.user.id : null, id],
    queryFn: async () => await wordRepository.get(id) ?? await wordRepository.load(id) ?? null,
    enabled: enabled && session.status === 'signedIn' && storage === 'ready', networkMode: 'always', retry: false, refetchOnReconnect: true }));
  const offline = query.error instanceof WordSessionOfflineError;
  return { ...query, data: storage === 'ready' ? query.data : null, offline, failed: query.isError && !offline };
}

type Load = 'idle' | 'loading' | 'offline' | 'failed';

/**
 * Звук одного файла: загрузка с устройства или сервера, игра через общий плеер, «играет ли сейчас». Живёт здесь, а не
 * в Listen.tsx: им пользуются и занятие, и карточка словаря, а модуль грузится с первым экраном — общая зависимость двух
 * ленивых пакетов иначе стала бы отдельным файлом и без сети отравила бы повтор import() (sections.build.test.ts).
 * Отказ не залипает: новое нажатие пробует снова, а вернувшаяся сеть снимает «без сети». Ответ по прежнему файлу
 * (ушли к другому слову) ничего не меняет.
 */
export function useWordSound(exam: Exam, audioKey: string | undefined) {
  const [load, setLoad] = useState<Load>('idle');
  const current = useRef(audioKey);
  /** Своё последнее намерение сыграть: уход с экрана отменяет и его, если оно ещё грузится или начинает играть. */
  const mine = useRef<number | undefined>(undefined);
  /** Номер последнего нажатия этой кнопки: состояние меняет только его ответ, а не ответ более раннего нажатия. */
  const request = useRef(0);
  // Ключ на экране пишется после отрисовки, а не во время неё: ref при отрисовке не пишется (react.dev, useRef).
  // useLayoutEffect, а не useEffect: ключ меняется вместе с экраном, и поздний ответ прежнего слова уже не совпадёт с ним.
  // Ушли с экрана — undefined: поздний ответ ничего не меняет.
  useLayoutEffect(() => {
    current.current = audioKey;
    return () => { current.current = undefined; };
  }, [audioKey]);
  const playing = useSyncExternalStore(
    useCallback((notify: () => void) => wordPlayer.subscribe(() => notify()), []),
    () => audioKey !== undefined && wordPlayer.current() === audioKey,
  );
  // Другой файл (другое слово на той же карточке) или ушли с экрана: прежний звук замолкает, если ещё играет, а поздний
  // ответ загрузки не играет на чужом экране.
  useEffect(() => {
    setLoad('idle');
    return () => {
      const pending = mine.current !== undefined && wordPlayer.isLatest(mine.current);
      if (pending || audioKey !== undefined && wordPlayer.current() === audioKey) wordPlayer.stop();
    };
  }, [audioKey]);
  useEffect(() => {
    const online = () => setLoad((was) => was === 'offline' ? 'idle' : was);
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);
  const play = async (slow = false): Promise<PlayResult> => {
    const key = audioKey;
    if (!key) return 'failed';
    // В жесте, до первого await: Safari даёт играть без жеста только элементу, который уже играл в жесте, а файл
    // ещё читается из хранилища или сети.
    wordPlayer.unlock();
    const revision = wordPlayer.begin();
    mine.current = revision;
    const ours = ++request.current;
    const latest = () => current.current === key && request.current === ours;
    setLoad('loading');
    const data = await wordRepository.audio(exam, key);
    if (typeof data === 'string') {
      if (latest()) setLoad(data);
      return 'failed';
    }
    const result = await wordPlayer.play(key, data, slow, revision);
    // Файл есть, а браузер не сыграл его (не тот формат, запрет) — это видно, а не тихо (AGENTS.md: не удалось действие
    // человека — показать). Отменённое (выбрали другой звук) — не ошибка. Ответ более раннего нажатия состояние не
    // трогает: иначе он стёр бы показанный отказ последнего.
    if (latest()) setLoad(result === 'played' || result === 'cancelled' ? 'idle' : 'failed');
    return result;
  };
  return { loading: load === 'loading', failure: load === 'offline' || load === 'failed' ? load : undefined, playing, play };
}
