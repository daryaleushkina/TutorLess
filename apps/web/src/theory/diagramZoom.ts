// Масштаб схемы во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране» до
// ×4, увеличенная схема двигается, но не уходит с экрана. Чистые функции — их считает и окно, и тест.
// Координаты — в пикселях сцены (окна просмотра) от её левого верхнего угла; слой с картинкой занимает сцену целиком
// при scale = 1 и сдвигается преобразованием translate(x, y) scale(scale) с началом в левом верхнем углу. Сам рисунок
// вписан в слой с полями и сохранением пропорций (content), поэтому пределы сдвига считаются по рисунку, а не по слою:
// иначе широкую схему на высоком телефоне можно было увести так, что на экране оставались одни поля.

export interface Zoom { scale: number; x: number; y: number }
export interface Box { x: number; y: number; width: number; height: number }
/** Сцена: её размер и прямоугольник рисунка в ней при «вся схема». */
export interface Stage { width: number; height: number; content: Box }

/** Прямоугольник рисунка viewBox, вписанного в сцену с полями pad с сохранением пропорций (как preserveAspectRatio meet). */
export function fitBox(width: number, height: number, viewWidth: number, viewHeight: number, pad: number): Box {
  const k = Math.max(0, Math.min((width - 2 * pad) / viewWidth, (height - 2 * pad) / viewHeight));
  const w = viewWidth * k, h = viewHeight * k;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

export const MIN_SCALE = 1;
export const MAX_SCALE = 4;
/** Двойное нажатие: «вся схема» ↔ этот масштаб — замена щипку одним пальцем (WCAG 2.5.1). */
export const TAP_SCALE = 2.5;
/** Шаг клавиш «+» и «−». */
export const KEY_FACTOR = 1.25;

export const FIT: Zoom = { scale: 1, x: 0, y: 0 };

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * Сдвиг по одной оси: рисунок уже сцены — стоит по её середине; шире — его края не отходят от краёв сцены.
 * start и size — положение и размер рисунка при scale = 1, view — размер сцены.
 */
function axis(offset: number, scale: number, start: number, size: number, view: number): number {
  // «+ 0» — без минус нуля: −0 у края сцены ничем не отличается, но ломает сравнение состояний.
  if (size * scale <= view) return view / 2 - (start + size / 2) * scale + 0;
  return within(offset, view - (start + size) * scale, -start * scale) + 0;
}

/** Масштаб в пределах и сдвиг, при котором рисунок не уходит с экрана. */
export function clampZoom(zoom: Zoom, stage: Stage): Zoom {
  const scale = within(zoom.scale, MIN_SCALE, MAX_SCALE);
  const { content } = stage;
  return { scale, x: axis(zoom.x, scale, content.x, content.width, stage.width), y: axis(zoom.y, scale, content.y, content.height, stage.height) };
}

/** Масштаб в factor раз вокруг точки сцены: точка под пальцем или курсором остаётся на месте. */
export function zoomAt(zoom: Zoom, factor: number, px: number, py: number, stage: Stage): Zoom {
  const scale = within(zoom.scale * factor, MIN_SCALE, MAX_SCALE);
  const k = scale / zoom.scale;
  return clampZoom({ scale, x: px - (px - zoom.x) * k, y: py - (py - zoom.y) * k }, stage);
}

/** Сдвиг увеличенной схемы пальцем, мышью или стрелками. */
export function panBy(zoom: Zoom, dx: number, dy: number, stage: Stage): Zoom {
  return clampZoom({ ...zoom, x: zoom.x + dx, y: zoom.y + dy }, stage);
}

/** Двойное нажатие: увеличенную — обратно целиком, целую — до TAP_SCALE вокруг точки нажатия. */
export function toggleZoom(zoom: Zoom, px: number, py: number, stage: Stage): Zoom {
  return zoom.scale > MIN_SCALE ? FIT : zoomAt(zoom, TAP_SCALE / zoom.scale, px, py, stage);
}

/**
 * Щипок: палец переехал из prev в next, второй стоит в other. Масштаб меняется во столько раз, во сколько изменилось
 * расстояние между пальцами, а точка картинки под прежней серединой переезжает под новую — одним преобразованием, и
 * ограничивается только итог: если ограничить сдвиг до масштаба, у целой схемы картинка уплывала бы из-под пальцев.
 */
export function pinch(zoom: Zoom, prev: Point, next: Point, other: Point, stage: Stage): Zoom {
  const before = Math.hypot(prev.x - other.x, prev.y - other.y);
  const after = Math.hypot(next.x - other.x, next.y - other.y);
  const mid0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
  const mid1 = { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 };
  const scale = within(zoom.scale * (before > 0 ? after / before : 1), MIN_SCALE, MAX_SCALE);
  const k = scale / zoom.scale;
  return clampZoom({ scale, x: mid1.x - (mid0.x - zoom.x) * k, y: mid1.y - (mid0.y - zoom.y) * k }, stage);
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
