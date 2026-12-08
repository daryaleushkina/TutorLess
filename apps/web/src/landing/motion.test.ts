import { describe, expect, it, vi } from 'vitest';
import {
  cssNumber,
  dealKeyframes,
  deckOffset,
  easeInOutCubic,
  easeOutCubic,
  flipInKeyframes,
  flipOutKeyframes,
  flyKeyframes,
  LAY_AT_MS,
  layKeyframes,
  MOTION_STORAGE_KEY,
  motionStorage,
  nextIndex,
  PEEL,
  peelAt,
  readPaused,
  smoothAt,
  solveSchedule,
  writePaused,
  type MotionStorage,
} from './motion';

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

describe('раздача героя', () => {
  const stage = { left: 0, top: 0, width: 600, height: 400 };

  it('наклейка в центре сцены летит только снизу (колода чуть ниже центра)', () => {
    expect(deckOffset(stage, { left: 250, top: 150, width: 100, height: 100 }, 1)).toEqual({ dx: 0, dy: 28 });
  });

  it('сдвиг к центру, k — доля пути', () => {
    const sticker = { left: 0, top: 0, width: 100, height: 100 };
    expect(deckOffset(stage, sticker, 1)).toEqual({ dx: 250, dy: 178 });
    expect(deckOffset(stage, sticker, 0.5)).toEqual({ dx: 125, dy: 103 });
  });

  it('из колоды невидимой — на свой наклон; соседние в колоде повёрнуты в разные стороны', () => {
    const frames = dealKeyframes({ dx: 10, dy: 20 }, 0, -6);
    expect(frames[0]).toEqual({ transform: 'translate(10px, 20px) rotate(4deg) scale(0.88)', opacity: 0 });
    expect(frames.at(-1)).toEqual({ transform: 'rotate(-6deg)', opacity: 1 });
    expect(dealKeyframes({ dx: 0, dy: 0 }, 1, 0)[0]?.transform).toContain('rotate(-5deg)');
  });
});

describe('кривые', () => {
  it.each([easeOutCubic, easeInOutCubic])('%o: от 0 до 1 без перелёта', (ease) => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    let prev = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const v = ease(t);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(1);
      prev = v;
    }
  });

  it('ease-in-out симметрична: в середине ровно половина', () => {
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutCubic(0.25) + easeInOutCubic(0.75)).toBeCloseTo(1);
  });
});

describe('расписание отклейки', () => {
  const L = 200;

  it('сначала поддевают уголок, потом тянут до конца — ход только растёт', () => {
    expect(peelAt(0, L)).toBe(0);
    expect(peelAt(PEEL.cornerMs, L)).toBeCloseTo(L * PEEL.cornerShare);
    let prev = -1;
    for (let t = 0; t <= PEEL.cornerMs + PEEL.pullMs; t += 20) {
      const s = peelAt(t, L);
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
  });

  it('в конце сгиб уходит за противоположный угол — лицевой стороны не остаётся', () => {
    expect(peelAt(PEEL.cornerMs + PEEL.pullMs, L)).toBeCloseTo(L * PEEL.overshoot);
    expect(peelAt(PEEL.cornerMs + PEEL.pullMs + 500, L)).toBeCloseTo(L * PEEL.overshoot);
    expect(PEEL.overshoot).toBeGreaterThan(1);
  });

  it('время до начала не уводит ход в минус', () => {
    expect(peelAt(-50, L)).toBe(0);
  });

  it('новую кладут во время протягивания, до конца отклейки', () => {
    expect(LAY_AT_MS).toBeGreaterThan(PEEL.cornerMs);
    expect(LAY_AT_MS).toBeLessThan(PEEL.cornerMs + PEEL.pullMs);
  });

  it('угол новой наклейки разглаживается от подъёма к нулю', () => {
    expect(smoothAt(0, 60)).toBe(60);
    expect(smoothAt(-10, 60)).toBe(60);
    expect(smoothAt(PEEL.smoothMs / 2, 60)).toBeLessThan(60);
    expect(smoothAt(PEEL.smoothMs, 60)).toBe(0);
    expect(smoothAt(PEEL.smoothMs * 2, 60)).toBe(0);
  });

  it('снятая улетает и гаснет, новая проявляется и встаёт на место', () => {
    expect(flyKeyframes()[0]).toMatchObject({ opacity: 1, translate: '0 0' });
    expect(flyKeyframes().at(-1)).toMatchObject({ opacity: 0 });
    expect(layKeyframes()[0]).toMatchObject({ opacity: 0 });
    expect(layKeyframes().at(-1)).toEqual({ opacity: 1, scale: '1', translate: '0 0' });
  });
});

describe('переворот карточек', () => {
  it('лицом вверх: от изнанки через перелёт к своему наклону', () => {
    const frames = flipInKeyframes(-3);
    expect(frames[0]?.transform).toBe('perspective(1100px) rotate(-3deg) rotate3d(0.22, 1, 0, -180deg) scale(1.05)');
    expect(frames[1]).toMatchObject({ offset: 0.7 });
    expect(frames[1]?.transform).toContain('9deg');
    expect(frames.at(-1)?.transform).toBe('perspective(1100px) rotate(-3deg) rotate3d(0.22, 1, 0, 0deg) scale(1)');
  });

  it('лицом вниз: со своего наклона на изнанку', () => {
    expect(flipOutKeyframes(2)).toEqual([
      { transform: 'perspective(1100px) rotate(2deg) rotate3d(0.22, 1, 0, 0deg)' },
      { transform: 'perspective(1100px) rotate(2deg) rotate3d(0.22, 1, 0, 180deg)' },
    ]);
  });
});

describe('nextIndex и cssNumber', () => {
  it('экзамены идут по кругу', () => {
    expect(nextIndex(0, 4)).toBe(1);
    expect(nextIndex(3, 4)).toBe(0);
  });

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

describe('пауза запоминается', () => {
  function memory(): MotionStorage & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  }
  const broken: MotionStorage = {
    getItem: () => { throw new DOMException('denied', 'SecurityError'); },
    setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); },
    removeItem: () => { throw new DOMException('denied', 'SecurityError'); },
  };

  it('пауза пишется словом paused, продолжение стирает выбор', () => {
    const s = memory();
    expect(readPaused(s)).toBe(false);
    writePaused(s, true);
    expect(s.data.get(MOTION_STORAGE_KEY)).toBe('paused');
    expect(readPaused(s)).toBe(true);
    writePaused(s, false);
    expect(s.data.has(MOTION_STORAGE_KEY)).toBe(false);
    expect(readPaused(s)).toBe(false);
  });

  it('чужое значение — не пауза', () => {
    const s = memory();
    s.data.set(MOTION_STORAGE_KEY, 'yes');
    expect(readPaused(s)).toBe(false);
  });

  it('без хранилища и при его ошибках движение идёт, а выбор живёт до перезагрузки', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(readPaused(null)).toBe(false);
    expect(() => writePaused(null, true)).not.toThrow();
    expect(readPaused(broken)).toBe(false);
    expect(() => writePaused(broken, true)).not.toThrow();
    expect(() => writePaused(broken, false)).not.toThrow();
    expect(motionStorage(() => { throw new DOMException('denied', 'SecurityError'); })).toBeNull();
    const s = memory();
    expect(motionStorage(() => s)).toBe(s);
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });
});
