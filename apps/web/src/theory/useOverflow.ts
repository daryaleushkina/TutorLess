import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Шире ли содержимое рамки (таблица на узком экране; схема ужимается до колонки и не листается). Только переполненная рамка становится областью с
 * подписью и местом в табуляции — как рамка рисунка в DataFigure. ResizeObserver следит и за шириной, и за
 * «Крупнее» (размер текста меняет ширину таблицы без изменения рамки — поэтому смотрим и на содержимое).
 */
export function useOverflow<T extends HTMLElement>() {
  const frame = useRef<T>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return [frame, overflow] as const;
}
