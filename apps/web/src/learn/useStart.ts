import { isApiError, type Exam } from '@greprep/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useI18n } from '../i18n/i18n';
import { useOnline } from '../useOnline';
import { wordRepository } from './repository';

/**
 * Начать занятие: старт W9, карта W21 и «Ещё занятие» итога W17 (решение Даши 07.12.2026: сразу новое занятие). note —
 * почему не начать: нет сети (кнопка выключена), нет слов (409 no_words) или отказ; экран показывает его у кнопки.
 * Занятие заменяет экран в истории: «назад» из него ведёт к «Словам», а не на старт.
 */
export function useStartWordSession(exam: Exam, failed?: string) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const starting = useRef(false);
  const start = async () => {
    if (starting.current || !online) return;
    starting.current = true; setBusy(true); setProblem(undefined);
    try {
      const sessionId = await wordRepository.start(exam);
      await navigate({ to: '/learn/session/$sessionId', params: { sessionId }, replace: true });
    } catch (error) {
      setProblem(isApiError(error) && error.kind === 'network' ? t.learn.startOffline
        : isApiError(error) && error.code === 'no_words' ? t.learn.noWords : failed ?? t.learn.startFailed);
    } finally { starting.current = false; setBusy(false); }
  };
  return { busy, note: problem ?? (!online ? t.learn.startOffline : undefined), disabled: busy || !online, start };
}
