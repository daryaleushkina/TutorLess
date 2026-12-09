// Масштаб схемы во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране» до
// ×4, увеличенная схема двигается, но не уходит с экрана. Чистые функции — их считает и окно, и тест.
// Координаты — в пикселях сцены (окна просмотра) от её левого верхнего угла; картинка занимает сцену целиком при
// scale = 1 и сдвигается преобразованием translate(x, y) scale(scale) с началом в левом верхнем углу.

export interface Zoom { scale: number; x: number; y: number }

export const MIN_SCALE = 1;
export const MAX_SCALE = 4;
/** Двойное нажатие: «вся схема» ↔ этот масштаб — замена щипку одним пальцем (WCAG 2.5.1). */
export const TAP_SCALE = 2.5;
/** Шаг клавиш «+» и «−». */
export const KEY_FACTOR = 1.25;

export const FIT: Zoom = { scale: 1, x: 0, y: 0 };

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Масштаб в пределах и сдвиг, при котором край картинки не отходит от края сцены. */
export function clampZoom(zoom: Zoom, width: number, height: number): Zoom {
  const scale = within(zoom.scale, MIN_SCALE, MAX_SCALE);
  return { scale, x: within(zoom.x, width - width * scale, 0), y: within(zoom.y, height - height * scale, 0) };
}

/** Масштаб в factor раз вокруг точки сцены: точка под пальцем или курсором остаётся на месте. */
export function zoomAt(zoom: Zoom, factor: number, px: number, py: number, width: number, height: number): Zoom {
  const scale = within(zoom.scale * factor, MIN_SCALE, MAX_SCALE);
  const k = scale / zoom.scale;
  return clampZoom({ scale, x: px - (px - zoom.x) * k, y: py - (py - zoom.y) * k }, width, height);
}

/** Сдвиг увеличенной схемы пальцем, мышью или стрелками. */
export function panBy(zoom: Zoom, dx: number, dy: number, width: number, height: number): Zoom {
  return clampZoom({ ...zoom, x: zoom.x + dx, y: zoom.y + dy }, width, height);
}

/** Двойное нажатие: увеличенную — обратно целиком, целую — до TAP_SCALE вокруг точки нажатия. */
export function toggleZoom(zoom: Zoom, px: number, py: number, width: number, height: number): Zoom {
  return zoom.scale > MIN_SCALE ? FIT : zoomAt(zoom, TAP_SCALE / zoom.scale, px, py, width, height);
}

/**
 * Щипок: палец переехал из prev в next, второй стоит в other. Масштаб меняется во столько раз, во сколько изменилось
 * расстояние между пальцами, а точка картинки под прежней серединой переезжает под новую — одним преобразованием, и
 * ограничивается только итог: если ограничить сдвиг до масштаба, у целой схемы картинка уплывала бы из-под пальцев.
 */
export function pinch(zoom: Zoom, prev: Point, next: Point, other: Point, width: number, height: number): Zoom {
  const before = Math.hypot(prev.x - other.x, prev.y - other.y);
  const after = Math.hypot(next.x - other.x, next.y - other.y);
  const mid0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
  const mid1 = { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 };
  const scale = within(zoom.scale * (before > 0 ? after / before : 1), MIN_SCALE, MAX_SCALE);
  const k = scale / zoom.scale;
  return clampZoom({ scale, x: mid1.x - (mid0.x - zoom.x) * k, y: mid1.y - (mid0.y - zoom.y) * k }, width, height);
}

export interface Point { x: number; y: number }

/**
 * Колесо: щипок трекпада браузер присылает колесом с ctrlKey и мелкими шагами, колесо мыши — крупными; строки
 * (deltaMode 1, Firefox) — как 16 пикселей. Вверх — крупнее.
 */
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-pixels * (ctrlKey ? 0.01 : 0.002));
}
