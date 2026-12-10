import { isApiError, type Exam } from '@greprep/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useI18n } from '../i18n/i18n';
import { useShell } from '../shellContext';
import { useOnline } from '../useOnline';
import { wordPlayer } from './audio';
import { readPref } from './prefs';
import { wordRepository } from './repository';
import { speechSupported } from './speech';
import { useStillHere } from '../useStillHere';

/**
 * Начать занятие: старт W9, карта W21 и «Ещё занятие» итога W17 (решение Даши 07.12.2026: сразу новое занятие). note —
 * почему не начать: нет сети (кнопка выключена), нет слов (409 no_words) или отказ; экран показывает его у кнопки.
 * Занятие заменяет экран в истории: «назад» из него ведёт к «Словам», а не на старт. Звук и микрофон — по переключателям
 * W9 этого устройства; микрофон — только там, где браузер распознаёт речь (speech.ts).
 */
export function useStartWordSession(exam: Exam, failed?: string) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const stillHere = useStillHere();
  const online = useOnline();
  const { shell } = useShell();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const starting = useRef(false);
  const start = async () => {
    if (starting.current || !online) return;
    starting.current = true; setBusy(true); setProblem(undefined);
    const sound = !readPref('noSound');
    // Нажатие «Начать» — жест: плеер разблокируется сейчас, и слово первого знакомства прозвучит само (iOS).
    if (sound) wordPlayer.unlock();
    const microphone = !readPref('noMicrophone') && speechSupported(shell);
    const here = stillHere();
    try {
      const sessionId = await wordRepository.start(exam, { sound, microphone });
      if (here()) await navigate({ to: '/learn/session/$sessionId', params: { sessionId }, replace: true });
    } catch (error) {
      setProblem(isApiError(error) && error.kind === 'network' ? t.learn.startOffline
        : isApiError(error) && error.code === 'no_words' ? t.learn.noWords : failed ?? t.learn.startFailed);
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    starting.current = false; setBusy(false);
  };
  return { busy, note: problem ?? (!online ? t.learn.startOffline : undefined), disabled: busy || !online, start };
}
