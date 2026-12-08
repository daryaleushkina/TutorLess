import { describe, expect, it } from 'vitest';
import { applyMatrix, clipRect, foldMatrix, PEEL_ANGLE, PEEL_DIR, PEEL_FLAT, peelCorner, peelFrame, peelLength, polygon, type Point } from './peel';

/** Площадь многоугольника по формуле шнурков. */
function area(points: readonly Point[]): number {
  let sum = 0;
  points.forEach(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length] ?? [x, y];
    sum += x * ny - nx * y;
  });
  return Math.abs(sum) / 2;
}

const box = { width: 300, height: 100, rim: 5 };

describe('направление отклейки', () => {
  it('единичный вектор от правого нижнего угла к левому верхнему', () => {
    expect(Math.hypot(...PEEL_DIR)).toBeCloseTo(1);
    expect(PEEL_DIR[0]).toBeLessThan(0);
    expect(PEEL_DIR[1]).toBeLessThan(0);
  });

  it('угол градиента смотрит туда же: CSS-угол θ → вектор (sin θ, −cos θ)', () => {
    const rad = (PEEL_ANGLE * Math.PI) / 180;
    expect(Math.sin(rad)).toBeCloseTo(PEEL_DIR[0]);
    expect(-Math.cos(rad)).toBeCloseTo(PEEL_DIR[1]);
  });

  it('сгиб начинается в углу с кантом и проходит всю наклейку с кантом', () => {
    expect(peelCorner(box)).toEqual([305, 105]);
    // Противоположный угол (−r, −r) лежит ровно на полном ходе от угла.
    const far: Point = [-box.rim, -box.rim];
    const corner = peelCorner(box);
    const dist = (far[0] - corner[0]) * PEEL_DIR[0] + (far[1] - corner[1]) * PEEL_DIR[1];
    expect(dist).toBeCloseTo(peelLength(box));
  });
});

describe('clipRect', () => {
  const corner = peelCorner(box);
  const rect = (keep: boolean, s: number) => clipRect(-5, -5, 305, 105, corner, s, keep);
  const full = 310 * 110;

  it('до сгиба наклейка целая, а поднятый угол — точка без площади', () => {
    expect(area(rect(true, 0))).toBeCloseTo(full);
    expect(area(rect(false, 0))).toBe(0);
  });

  it('лицо и поднятый угол вместе — вся наклейка', () => {
    for (const s of [10, 80, 200, peelLength(box) * 0.9]) {
      expect(area(rect(true, s)) + area(rect(false, s))).toBeCloseTo(full);
    }
  });

  it('за полным ходом лица не остаётся', () => {
    expect(rect(true, peelLength(box) * 1.03)).toEqual([]);
    expect(area(rect(false, peelLength(box) * 1.03))).toBeCloseTo(full);
  });

  it('у маленького сгиба поднят только треугольник угла', () => {
    expect(rect(false, 20)).toHaveLength(3);
  });
});

describe('polygon', () => {
  it('точки в пикселях со сдвигом', () => {
    expect(polygon([[0, 0], [10.04, 0], [0, 5]], 2)).toBe('polygon(2.0px 2.0px, 12.0px 2.0px, 2.0px 7.0px)');
  });

  it('меньше трёх точек — пустая фигура', () => {
    expect(polygon([])).toBe('polygon(0 0, 0 0, 0 0)');
    expect(polygon([[1, 1], [2, 2]])).toBe('polygon(0 0, 0 0, 0 0)');
  });
});

describe('foldMatrix — отражение через линию сгиба', () => {
  const corner = peelCorner(box);
  const s = 60;
  const m = foldMatrix(corner, s);
  const along = (p: Point) => (p[0] - corner[0]) * PEEL_DIR[0] + (p[1] - corner[1]) * PEEL_DIR[1];

  it('точки на линии сгиба остаются на месте', () => {
    const onLine: Point = [corner[0] + PEEL_DIR[0] * s, corner[1] + PEEL_DIR[1] * s];
    const [x, y] = applyMatrix(m, onLine);
    expect(x).toBeCloseTo(onLine[0]);
    expect(y).toBeCloseTo(onLine[1]);
  });

  it('угол уходит внутрь на столько же за линию', () => {
    expect(along(applyMatrix(m, corner))).toBeCloseTo(2 * s);
  });

  it('отражение дважды — тождество', () => {
    const p: Point = [42, 17];
    const [x, y] = applyMatrix(m, applyMatrix(m, p));
    expect(x).toBeCloseTo(p[0]);
    expect(y).toBeCloseTo(p[1]);
  });
});

describe('peelFrame', () => {
  it('пока угол лежит, стилей нет', () => {
    expect(peelFrame(box, 0, -2)).toEqual({ front: '', fold: '', flap: null });
    expect(peelFrame(box, PEEL_FLAT, -2).flap).toBeNull();
  });

  it('поднятый угол: лицо обрезано, изнанка отражена и наклонена, как наклейка', () => {
    const f = peelFrame(box, 60, -2);
    expect(f.front).toMatch(/^polygon\(/);
    expect(f.fold).toContain(`${PEEL_ANGLE.toFixed(1)}deg`);
    expect(f.flap).not.toBeNull();
    expect(f.flap?.width).toBe('300px');
    expect(f.flap?.height).toBe('100px');
    expect(f.flap?.inset).toBe('-5px');
    expect(f.flap?.transform).toMatch(/^translate\(150px,50px\) rotate\(-2deg\) translate\(-150px,-50px\) matrix\(/);
    expect(f.flap?.clip).toMatch(/^polygon\(/);
    expect(f.flap?.back).toContain('var(--back-1) 0px');
    expect(f.flap?.back).toContain('var(--back-4) 60.0px');
  });

  it('тень сгиба на лице ограничена: у низкой наклейки — короче', () => {
    const low = peelFrame({ width: 300, height: 20, rim: 1 }, 60, 0);
    expect(low.fold).toContain('transparent 65.8px');
  });
});
