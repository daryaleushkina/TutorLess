import { isApiError } from '@greprep/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n/i18n';
import { SESSION_KEY, useSession } from '../session/session';
import { useOnline } from '../useOnline';
import type { StoredTraining } from './model';
import { TrainingOfflineError, trainingRepository } from './repository';
import { TrainingRules } from './rules';
import { useStillHere } from '../useStillHere';
import { useHeldError } from '../heldError';

const STATS_KEYS = new Set(['home', 'progress', 'progress-calendar', 'history']);

/** Обновления своей и соседней вкладки читаются заново: кэш никогда не служит подтверждением отправки. */
export function useTrainingUpdates(): void {
  const client = useQueryClient();
  useEffect(() => trainingRepository.store.subscribe((change) => {
    if (change.kind === 'reports') return;
    // Статистика главной и «Прогресса» и история меняются, только когда сервер что-то принял: старт или круг очереди
    // тренировок (synced), подтверждённые слова, смена человека в другой вкладке. Записи на устройстве и каждое отдельное
    // подтверждение её не трогают (обзор 10.12.2026: было 11 GET /api/home на 10 POST). Идущий запрос обрывается и
    // повторяется: его снимок мог быть до принятых ответов (внешнее ревью) — а событие одно на круг, лишних обрывов нет.
    // Своё «owner» (вход на этом устройстве, «Выйти и сохранить», стирание) её тоже не трогает: данные сервера от записи
    // владельца на устройстве не меняются, а ключи статистики — с id аккаунта, у другого человека свои запросы. Иначе вход
    // перезапрашивал статистику, только что спрошенную, — лишний GET и мигание экрана отказа (#110, решение Даши 14.12.2026).
    if (change.kind === 'synced' || change.kind === 'owner' && change.remote || change.kind === 'words' && change.confirmed) {
      void client.invalidateQueries({ predicate: (query) => STATS_KEYS.has(String(query.queryKey[0])) });
    }
    if (change.kind === 'synced') return;
    if (change.kind === 'owner') {
      if (change.remote) void client.invalidateQueries({ queryKey: SESSION_KEY });
      void client.invalidateQueries({ queryKey: ['training'] });
      return;
    }
    // Занятия словами перечитывает learn/hooks.ts; статистику выше — общую — уже пометили.
    if (change.kind === 'words') return;
    void client.invalidateQueries({ predicate: (query) => {
      if (query.queryKey[0] !== 'training') return false;
      const id = query.queryKey[2];
      if (id === 'active') {
        const active = client.getQueryData<StoredTraining | null>(query.queryKey);
        return change.activeChanged || Boolean(active && change.ids.includes(active.session.id));
      }
      return typeof id === 'string' && change.ids.includes(id);
    } });
  }), [client]);
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState !== 'visible') return;
      trainingRepository.requestSync();
      void client.invalidateQueries({ queryKey: ['training'] });
    };
    window.addEventListener('online', trainingRepository.requestSync);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', trainingRepository.requestSync);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [client]);
}

export function useActiveTraining() {
  const { session } = useSession();
  const storage = useTrainingStorage();
  const query = useQuery({ queryKey: ['training', session.status === 'signedIn' ? session.user.id : null, 'active'],
    queryFn: async () => await trainingRepository.active() ?? null, enabled: session.status === 'signedIn' && storage === 'ready', networkMode: 'always' });
  return { ...query, data: storage === 'ready' ? query.data : null };
}

/**
 * Нет на устройстве — берётся с сервера: продолжение и разбор открываются и из истории «Прогресса». finished —
 * экрану нужна законченная (разбор): незаконченную копию сверяем с сервером, её могли закончить на другом
 * устройстве. Ключ разный, чтобы чтение без сверки не подменило собой результат со сверкой.
 */
export function useStoredTraining(id: string, enabled = true, finished = false) {
  const { session } = useSession();
  const storage = useTrainingStorage();
  // Отказ держится до ответа перезапроса (#110): возврат на вкладку перезапрашивает тренировки — экран не мигает.
  const query = useHeldError(useQuery({ queryKey: ['training', session.status === 'signedIn' ? session.user.id : null, id, ...(finished ? ['finished'] : [])],
    queryFn: async () => {
      const local = await trainingRepository.get(id);
      if (local) return finished && !local.finish ? await trainingRepository.refresh(id) ?? local : local;
      return await trainingRepository.load(id) ?? null;
    },
    // load и refresh бросают без сети и при сбое сервера: экран показывает повтор. Без сети запрос повторится сам,
    // когда она вернётся (при networkMode 'always' TanStack Query сам этого не делает), а не трижды подряд сейчас.
    enabled: enabled && session.status === 'signedIn' && storage === 'ready', networkMode: 'always', retry: false, refetchOnReconnect: true }));
  const offline = query.error instanceof TrainingOfflineError;
  return { ...query, data: storage === 'ready' ? query.data : null, offline, failed: query.isError && !offline };
}

export function useTrainingStorage() { return useSyncExternalStore(trainingRepository.subscribe, trainingRepository.storageStatus); }

/**
 * «Повторить ошибки» итога R15 и тренировки из истории G8 — одна логика: новая «Практика» по темам ошибок
 * (TrainingRules.repeatRequest). request — undefined, когда повторять нечего. note — почему не начать: нет сети
 * (кнопка тогда выключена) или отказ старта; экран показывает его рядом с кнопкой.
 */
export function useRepeatMistakes(training: StoredTraining) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const stillHere = useStillHere();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const starting = useRef(false);
  const request = TrainingRules.repeatRequest(training);
  const start = async () => {
    if (!request || starting.current || !online) return;
    starting.current = true; setBusy(true); setProblem(undefined);
    const here = stillHere();
    try {
      const trainingId = await trainingRepository.start(request);
      if (here()) await navigate({ to: '/training/$trainingId', params: { trainingId } });
    } catch (error) {
      setProblem(isApiError(error) && error.kind === 'network' ? t.training.builder_start_offline
        : isApiError(error) && error.code === 'no_questions' ? t.training.builder_no_questions : t.training.builder_start_failed);
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    starting.current = false; setBusy(false);
  };
  const note = problem ?? (!online && request ? t.training.builder_start_offline : undefined);
  return { request, busy, note, disabled: busy || !online, start };
}
