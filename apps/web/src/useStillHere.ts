import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

/**
 * Долгое действие (старт тренировки, занятия, пробника, эссе) переводит на свой экран, только если человек ещё здесь:
 * экран не размонтирован и адрес тот же, что при нажатии. Ушёл на другую вкладку, пока сервер отвечал, — начатое
 * остаётся «Продолжить» на своём месте, а не выдёргивает его обратно (обзор 10.12.2026).
 *
 * Вызов — в начале действия: `const here = stillHere(); await …; if (here()) navigate(…)`.
 */
export function useStillHere(): () => () => boolean {
  const router = useRouter();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return () => {
    const href = router.state.location.href;
    return () => mounted.current && router.state.location.href === href;
  };
}
