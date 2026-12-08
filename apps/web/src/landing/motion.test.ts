import { describe, expect, it } from 'vitest';
import { cssNumber, dealKeyframes, deckOffset, leaveKeyframes, nextIndex, solveSchedule } from './motion';

describe('solveSchedule', () => {
  it('шаги идут по порядку и по возрастанию времени', () => {
    for (const first of [true, false]) {
      const plan = solveSchedule(first);
      expect(plan.map((s) => s.step)).toEqual(['pick', 'press', 'checked', 'reveal', 'highlight', 'reset', 'again']);
      for (let i = 1; i < plan.length; i++) expect(plan[i]?.at).toBeGreaterThan(plan[i - 1]?.at ?? Infinity);
    }
  });

  it('первый круг ждёт раздачи наклеек, повтор начинается быстрее', () => {
    expect(solveSchedule(true)[0]?.at).toBe(1500);
    expect(solveSchedule(false)[0]?.at).toBe(600);
  });

  it('разбор открыт достаточно долго, чтобы его прочитать', () => {
    const plan = solveSchedule(false);
    const reveal = plan.find((s) => s.step === 'reveal')?.at ?? 0;
    const reset = plan.find((s) => s.step === 'reset')?.at ?? 0;
    expect(reset - reveal).toBeGreaterThanOrEqual(7000);
  });
});

describe('deckOffset', () => {
  const stage = { left: 0, top: 0, width: 600, height: 400 };

  it('наклейка в центре сцены летит только снизу (колода чуть ниже центра)', () => {
    expect(deckOffset(stage, { left: 250, top: 150, width: 100, height: 100 }, 1)).toEqual({ dx: 0, dy: 28 });
  });

  it('сдвиг к центру, k — доля пути', () => {
    const sticker = { left: 0, top: 0, width: 100, height: 100 };
    expect(deckOffset(stage, sticker, 1)).toEqual({ dx: 250, dy: 178 });
    expect(deckOffset(stage, sticker, 0.5)).toEqual({ dx: 125, dy: 103 });
  });
});

describe('dealKeyframes', () => {
  it('из колоды невидимой — на свой наклон', () => {
    const frames = dealKeyframes({ dx: 10, dy: 20 }, 0, -6);
    expect(frames[0]).toEqual({ transform: 'translate(10px, 20px) rotate(4deg) scale(0.88)', opacity: 0 });
    expect(frames.at(-1)).toEqual({ transform: 'rotate(-6deg)', opacity: 1 });
  });

  it('соседние наклейки повёрнуты в колоде в разные стороны', () => {
    expect(dealKeyframes({ dx: 0, dy: 0 }, 1, 0)[0]?.transform).toContain('rotate(-5deg)');
    expect(dealKeyframes({ dx: 0, dy: 0 }, 2, 0)[0]?.transform).toContain('rotate(4deg)');
  });
});

describe('leaveKeyframes', () => {
  it('со своего наклона — вверх, с доворотом, в прозрачность', () => {
    expect(leaveKeyframes(0, 2)).toEqual([
      { transform: 'rotate(2deg)', opacity: 1 },
      { transform: 'translate(0, -18px) rotate(-1deg) scale(0.96)', opacity: 0 },
    ]);
    expect(leaveKeyframes(1, 2)[1]?.transform).toContain('rotate(5deg)');
  });
});

describe('nextIndex', () => {
  it('идёт по кругу', () => {
    expect(nextIndex(0, 4)).toBe(1);
    expect(nextIndex(3, 4)).toBe(0);
  });
});

describe('cssNumber', () => {
  it.each([
    ['-6deg', 0, -6],
    [' 2.5deg', 0, 2.5],
    ['4', 1, 4],
    ['', 1, 1],
    ['auto', 0, 0],
  ] as const)('%j → %d', (value, fallback, want) => {
    expect(cssNumber(value, fallback)).toBe(want);
  });
});
