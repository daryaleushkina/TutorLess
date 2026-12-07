import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

/**
 * Откуда открыли теорию: экран тренировки (адрес, вопрос сессии или итог), прокрутка и раскрытый разбор прошлого
 * вопроса. Экраны тренировки при открытии листают наверх и ставят фокус на заголовок; вернувшись из теории («Назад»,
 * кнопка Telegram или «Назад» браузера), человек попадает обратно к разбору и строке темы, а не в начало вопроса.
 *
 * Точка живёт в памяти страницы до возврата: экран забирает её при открытии, а уход из теории куда-то ещё
 * («Потренировать», главная) её стирает. После перезагрузки экран открывается как обычно.
 */
export interface TheoryReturn {
  /** Адрес экрана, откуда открыли теорию (без поиска: язык и фильтр не влияют на место). */
  path: string;
  topic: string;
  top: number;
  /** Вопрос сессии: адрес у всех вопросов сессии один. */
  position?: number;
  summary?: boolean;
  /** Разбор прошлого вопроса раскрыт кнопкой «Показать разбор». */
  explanation?: boolean;
  /** Ссылка была в панели «Вопрос» вопроса с отрывком: вернуться на эту вкладку, а не на «Текст». */
  passage: boolean;
}

let saved: TheoryReturn | undefined;

/**
 * Что листается вокруг ссылки: у вопроса с отрывком — своя панель «Вопрос» (`data-viewport-scroll`, у `main` тогда
 * прокрутки нет), иначе — `main`.
 */
const scroller = (link: Element | null) => link?.closest<HTMLElement>('[data-viewport-scroll]') ?? document.querySelector('main');

/** Запомнить место перед переходом в теорию (нажатие на строку темы или тему в «Что повторить»). */
export function useRememberTheoryReturn() {
  const router = useRouter();
  return (link: Element, point: Omit<TheoryReturn, 'path' | 'top' | 'passage'>) => {
    const box = scroller(link);
    saved = { ...point, path: router.latestLocation.pathname, top: box?.scrollTop ?? 0, passage: box?.matches('[data-viewport-scroll]') ?? false };
  };
}

/**
 * Точка возврата этого экрана: читается один раз при открытии и остаётся у экрана, а из памяти страницы стирается —
 * следующее открытие того же экрана снова сверху.
 */
export function useTheoryReturn(): TheoryReturn | undefined {
  const router = useRouter();
  const [point] = useState(() => saved?.path === router.latestLocation.pathname ? saved : undefined);
  useEffect(() => { if (point && saved === point) saved = undefined; }, [point]);
  return point;
}

/** Теорию закрыли не возвратом туда, откуда открыли, — точка больше не нужна. Повторный монтаж того же экрана — не уход. */
export function useLeaveTheory() {
  const router = useRouter();
  useEffect(() => {
    const here = router.latestLocation.pathname;
    return () => {
      const next = router.latestLocation.pathname;
      if (next !== here && next !== saved?.path) saved = undefined;
    };
  }, [router]);
}

/**
 * Вернуть прокрутку и фокус на ссылку, которой открыли теорию. Высота могла измениться (язык разбора сменили в теории,
 * «Крупнее», поворот) — тогда ссылка ещё доводится до края видимого.
 */
export function restoreTheoryReturn(point: TheoryReturn) {
  const link = document.querySelector<HTMLElement>(`[data-theory-topic="${CSS.escape(point.topic)}"]`);
  scroller(link)?.scrollTo({ top: point.top });
  link?.scrollIntoView({ block: 'nearest' });
  link?.focus({ preventScroll: true });
}
