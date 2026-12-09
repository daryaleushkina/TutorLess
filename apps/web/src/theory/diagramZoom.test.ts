import { describe, expect, test } from 'vitest';
import { clampZoom, FIT, MAX_SCALE, panBy, pinch, toggleZoom, wheelFactor, zoomAt } from './diagramZoom';

// Сцена 400 × 300: при scale = 1 картинка занимает её целиком.
const W = 400, H = 300;

describe('масштаб схемы во весь экран', () => {
  test('точка под курсором остаётся на месте', () => {
    const zoom = zoomAt(FIT, 2, 100, 50, W, H);
    expect(zoom).toEqual({ scale: 2, x: -100, y: -50 });
    // Точка картинки (100, 50) после масштаба: x + scale · 100 = 100.
    expect(zoom.x + zoom.scale * 100).toBe(100);
  });

  test('не меньше «вся схема» и не больше ×4; у целой схемы сдвига нет', () => {
    expect(zoomAt(FIT, 0.5, 200, 150, W, H)).toEqual(FIT);
    expect(zoomAt(FIT, 10, 0, 0, W, H).scale).toBe(MAX_SCALE);
    expect(clampZoom({ scale: 1, x: 30, y: -30 }, W, H)).toEqual(FIT);
  });

  test('увеличенная двигается, но край картинки не отходит от края сцены', () => {
    const zoom = { scale: 2, x: -100, y: -50 };
    expect(panBy(zoom, 40, -20, W, H)).toEqual({ scale: 2, x: -60, y: -70 });
    expect(panBy(zoom, 500, 500, W, H)).toEqual({ scale: 2, x: 0, y: 0 });
    expect(panBy(zoom, -999, -999, W, H)).toEqual({ scale: 2, x: -400, y: -300 });
  });

  test('двойное нажатие: целую — до ×2,5 вокруг точки, увеличенную — обратно целиком', () => {
    const zoomed = toggleZoom(FIT, 200, 150, W, H);
    expect(zoomed.scale).toBe(2.5);
    expect(zoomed.x + 2.5 * 200).toBeCloseTo(200);
    expect(toggleZoom(zoomed, 10, 10, W, H)).toEqual(FIT);
    expect(toggleZoom({ scale: 1.1, x: -5, y: -5 }, 10, 10, W, H)).toEqual(FIT);
  });

  test('щипок: точки картинки под пальцами остаются под пальцами', () => {
    // Было 100 между пальцами, стало 150 — ×1,5. Точка под неподвижным пальцем (250) остаётся под ним, а точка под
    // прежней серединой (200) переезжает под новую (175): ограничивается только итог, а не сдвиг до масштаба.
    const zoom = pinch(FIT, { x: 150, y: 150 }, { x: 100, y: 150 }, { x: 250, y: 150 }, W, H);
    expect(zoom.scale).toBeCloseTo(1.5);
    expect(zoom.x + 1.5 * 250).toBeCloseTo(250);
    expect(zoom.x + 1.5 * 200).toBeCloseTo(175);
    expect(pinch(FIT, { x: 1, y: 1 }, { x: 5, y: 5 }, { x: 1, y: 1 }, W, H).scale).toBe(1);
    // Упёрлись в край — ограничивается итог: картинка не уходит с экрана.
    expect(pinch({ scale: 2, x: 0, y: 0 }, { x: 10, y: 10 }, { x: 60, y: 10 }, { x: 0, y: 10 }, W, H).x).toBe(0);
  });

  test('смена размера сцены: сдвиг снова в пределах новой сцены', () => {
    // На высоте 300 при ×4 сдвиг до −900 допустим; сцена стала 100 — не ниже −300.
    expect(clampZoom({ scale: 4, x: -1200, y: -900 }, 400, 100)).toEqual({ scale: 4, x: -1200, y: -300 });
  });

  test('колесо: вверх — крупнее; щипок трекпада (ctrlKey) чувствительнее; строки Firefox — как пиксели', () => {
    expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelFactor(-10, 0, true)).toBeCloseTo(wheelFactor(-50, 0, false));
    expect(wheelFactor(-3, 1, false)).toBeCloseTo(wheelFactor(-48, 0, false));
    expect(wheelFactor(-1, 2, false)).toBeCloseTo(wheelFactor(-400, 0, false));
  });
});
