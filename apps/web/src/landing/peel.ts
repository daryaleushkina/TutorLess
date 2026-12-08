// Геометрия отклейки наклейки-слова в заголовке (вариант v3 «Отклейка»). Только расчёт, без DOM: motion.ts
// снимает размеры наклейки и применяет готовые строки стилей.
//
// Как устроено: лицевую сторону обрезает clip-path по линии сгиба, а загнутый угол — отдельный слой «изнанка»: та же
// рамка, отражённая через линию сгиба (matrix), с градиентом подложки — у сгиба блик и тень, поэтому угол читается
// завитком, а не плоским треугольником. Сгиб идёт от правого нижнего угла к левому верхнему.

/** Точка в координатах наклейки: начало — левый верхний угол рамки, y вниз. */
export type Point = readonly [number, number];

/** Направление отклейки — единичный вектор от правого нижнего угла внутрь, к левому верхнему (чуть положе диагонали). */
export const PEEL_DIR: Point = (() => {
  const x = -1;
  const y = -0.72;
  const l = Math.hypot(x, y);
  return [x / l, y / l];
})();

/** Угол CSS-градиента вдоль PEEL_DIR: 0deg — вверх, 90deg — вправо. */
export const PEEL_ANGLE = (Math.atan2(PEEL_DIR[0], -PEEL_DIR[1]) * 180) / Math.PI;

/** Размеры наклейки: рамка без канта и ширина белого канта вырубки (он рисуется тенью наружу). */
export interface PeelBox {
  width: number;
  height: number;
  rim: number;
}

/** Угол, от которого идёт сгиб: правый нижний угол вместе с кантом. */
export function peelCorner(box: PeelBox): Point {
  return [box.width + box.rim, box.height + box.rim];
}

/** Полный ход сгиба — от угла с кантом до противоположного угла. */
export function peelLength(box: PeelBox): number {
  return (box.width + 2 * box.rim) * -PEEL_DIR[0] + (box.height + 2 * box.rim) * -PEEL_DIR[1];
}

/** Расстояние точки от угла вдоль направления отклейки. */
function along(p: Point, corner: Point): number {
  return (p[0] - corner[0]) * PEEL_DIR[0] + (p[1] - corner[1]) * PEEL_DIR[1];
}

/**
 * Прямоугольник [x0, y0]–[x1, y1], обрезанный линией сгиба на расстоянии s от угла: keep — часть, что осталась
 * приклеенной (дальше линии), иначе — поднятый угол. Отсечение одной полуплоскостью (Сазерленд — Ходжмен).
 */
export function clipRect(x0: number, y0: number, x1: number, y1: number, corner: Point, s: number, keep: boolean): Point[] {
  const p0: Point = [x0, y0];
  const p1: Point = [x1, y0];
  const p2: Point = [x1, y1];
  const p3: Point = [x0, y1];
  const edges: ReadonlyArray<readonly [Point, Point]> = [[p0, p1], [p1, p2], [p2, p3], [p3, p0]];
  const out: Point[] = [];
  const side = (p: Point) => (keep ? 1 : -1) * (along(p, corner) - s);
  for (const [a, b] of edges) {
    const da = side(a);
    const db = side(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const k = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
    }
  }
  return out;
}

/** clip-path из точек со сдвигом shift; меньше трёх точек — пустая фигура (ничего не видно). */
export function polygon(points: readonly Point[], shift = 0): string {
  if (points.length < 3) return 'polygon(0 0, 0 0, 0 0)';
  return `polygon(${points.map(([x, y]) => `${(x + shift).toFixed(1)}px ${(y + shift).toFixed(1)}px`).join(', ')})`;
}

/** CSS matrix(a, b, c, d, e, f): (x, y) → (a·x + c·y + e, b·x + d·y + f). */
export type Matrix = readonly [number, number, number, number, number, number];

/** Отражение через линию сгиба p' = p − 2((p − C)·D − s)D. */
export function foldMatrix(corner: Point, s: number): Matrix {
  const [dx, dy] = PEEL_DIR;
  const k = 2 * (corner[0] * dx + corner[1] * dy + s);
  return [1 - 2 * dx * dx, -2 * dx * dy, -2 * dx * dy, 1 - 2 * dy * dy, k * dx, k * dy];
}

/** Применение matrix(a, b, c, d, e, f) к точке — для проверки отражения. */
export function applyMatrix(m: Matrix, p: Point): Point {
  const [a, b, c, d, e, f] = m;
  return [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f];
}

/** Стили одного кадра отклейки. flap: null — наклейка лежит ровно, изнанки не видно. */
export interface PeelFrame {
  /** clip-path лицевой стороны; пустая строка — без обрезки. */
  front: string;
  /** Тень от загнутого угла на лицевой стороне — полоса сразу за линией сгиба. */
  fold: string;
  flap: { width: string; height: string; inset: string; transform: string; clip: string; back: string } | null;
}

/** Меньше этого хода (px) угол ещё лежит: рисовать сгиб в полпикселя незачем. */
export const PEEL_FLAT = 0.3;
/** Запас обрезки лицевой стороны: кант и тень по нетронутым краям остаются целыми. */
const FRONT_MARGIN = 60;

/**
 * Кадр отклейки на ходе s (px от угла вдоль PEEL_DIR). tilt — наклон самой наклейки (deg), изнанка повторяет его,
 * поворачиваясь вокруг того же центра рамки.
 */
export function peelFrame(box: PeelBox, s: number, tilt: number): PeelFrame {
  if (s <= PEEL_FLAT) return { front: '', fold: '', flap: null };
  const { width: w, height: h, rim: r } = box;
  const corner = peelCorner(box);
  const angle = PEEL_ANGLE.toFixed(1);
  // Градиент на лицевой стороне считает расстояние от угла самой рамки, а сгиб — от угла с кантом.
  const s0 = s + r * (PEEL_DIR[0] + PEEL_DIR[1]);
  const shade = Math.min(30, h * 0.36);
  const fold = `linear-gradient(${angle}deg, transparent ${s0.toFixed(1)}px, rgb(28 20 36 / 0.24) ${(s0 + 1).toFixed(1)}px, transparent ${(s0 + shade).toFixed(1)}px)`;
  const m = foldMatrix(corner, s);
  const [cx, cy] = [w / 2, h / 2];
  const matrix = m.map((v, i) => v.toFixed(i < 4 ? 5 : 2)).join(',');
  return {
    front: polygon(clipRect(-FRONT_MARGIN, -FRONT_MARGIN, w + FRONT_MARGIN, h + FRONT_MARGIN, corner, s, true)),
    fold,
    flap: {
      width: `${w}px`,
      height: `${h}px`,
      inset: `${-r}px`,
      transform: `translate(${cx}px,${cy}px) rotate(${tilt}deg) translate(${-cx}px,${-cy}px) matrix(${matrix})`,
      // Слой изнанки начинается на r левее и выше рамки — его координаты сдвинуты на r.
      clip: polygon(clipRect(-r, -r, w + r, h + r, corner, s, false), r),
      back: `linear-gradient(${angle}deg, var(--back-1) 0px, var(--back-2) ${(s * 0.55).toFixed(1)}px, var(--back-3) ${(s * 0.86).toFixed(1)}px, var(--back-4) ${s.toFixed(1)}px)`,
    },
  };
}
