import { describe, expect, it } from 'vitest';
import { arrowsDisabled, carouselStep } from './carousel';

describe('arrowsDisabled', () => {
  // Лента 1700 в окне 1440: листать можно на 260.
  it('в начале ленты недоступна «Назад»', () => {
    expect(arrowsDisabled(0, 1700, 1440)).toEqual({ back: true, next: false });
  });

  it('в середине доступны обе', () => {
    expect(arrowsDisabled(120, 1700, 1440)).toEqual({ back: false, next: false });
  });

  it('в конце недоступна «Дальше»', () => {
    expect(arrowsDisabled(260, 1700, 1440)).toEqual({ back: false, next: true });
  });

  it('дробная прокрутка в паре пикселей от края считается краем', () => {
    expect(arrowsDisabled(1.5, 1700, 1440).back).toBe(true);
    expect(arrowsDisabled(258.4, 1700, 1440).next).toBe(true);
  });

  it('лента уже окна — листать некуда, обе недоступны', () => {
    expect(arrowsDisabled(0, 900, 1440)).toEqual({ back: true, next: true });
  });
});

describe('carouselStep', () => {
  it('карточка плюс промежуток', () => {
    expect(carouselStep(360, 24)).toBe(384);
  });
});
