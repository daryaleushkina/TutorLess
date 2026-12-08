import { describe, expect, it } from 'vitest';
import { featureScrollTop, sceneProgress, sceneStep } from './scene';

describe('sceneProgress', () => {
  it('0, пока сцена ниже шапки, и 1 после конца отрезка', () => {
    expect(sceneProgress(500, 64, 1000)).toBe(0);
    expect(sceneProgress(64, 64, 1000)).toBe(0);
    expect(sceneProgress(64 - 1000, 64, 1000)).toBe(1);
    expect(sceneProgress(-5000, 64, 1000)).toBe(1);
  });

  it('середина отрезка — половина', () => {
    expect(sceneProgress(64 - 500, 64, 1000)).toBe(0.5);
  });

  it('сцена не длиннее экрана (нечего листать) — 0, без деления на ноль', () => {
    expect(sceneProgress(-100, 64, 0)).toBe(0);
    expect(sceneProgress(-100, 64, -20)).toBe(0);
  });
});

describe('sceneStep', () => {
  it('делит прокрутку на равные отрезки по числу возможностей', () => {
    expect(sceneStep(0, 5)).toEqual({ index: 0, within: 0 });
    expect(sceneStep(0.1, 5)).toEqual({ index: 0, within: 0.5 });
    expect(sceneStep(0.2, 5)).toEqual({ index: 1, within: 0 });
    expect(sceneStep(0.7, 5).index).toBe(3);
  });

  it('конец сцены — последняя возможность, отрезок пройден целиком', () => {
    expect(sceneStep(1, 5)).toEqual({ index: 4, within: 1 });
  });
});

describe('featureScrollTop', () => {
  it('ведёт чуть дальше начала отрезка нужной возможности', () => {
    // Сцена в документе с 1000, шапка 64, листать 2000 на 5 возможностей: отрезок 400.
    expect(featureScrollTop(1000, 64, 2000, 0, 5)).toBeCloseTo(936 + 32);
    expect(featureScrollTop(1000, 64, 2000, 3, 5)).toBeCloseTo(936 + 1232);
  });

  it('выбранная возможность и есть та, что окажется на экране', () => {
    for (let i = 0; i < 5; i++) {
      const top = featureScrollTop(1000, 64, 2000, i, 5);
      // Сцена окажется на 1000 - top от верха окна.
      expect(sceneStep(sceneProgress(1000 - top, 64, 2000), 5).index).toBe(i);
    }
  });
});
