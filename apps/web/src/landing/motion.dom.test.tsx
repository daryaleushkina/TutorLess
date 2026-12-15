// Движение лендинга (v3 «Отклейка») в настоящем Chromium: страница из шаблона с текстами и стилями, как в сборке.
// Видимость секций задаёт подменный IntersectionObserver, время отклейки и задачи — ненастоящие таймеры и кадры;
// переворот карточек и улёт снятой наклейки — настоящие анимации браузера, их ждём опросом.
import { page } from 'vitest/browser';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import body from './body.html?raw';
import { extractInlineStyles } from './inlineStyles';
import './landing.css';
import { LAY_AT_MS, MOTION_STORAGE_KEY, PEEL, startMotion } from './motion';
import { SCENE_CHANGE, type SceneChange } from './scene';
import { fillTemplate } from './template';
import { landingTexts } from './texts';

const SWAP_MS = 3400;

/** Подменный IntersectionObserver: тест сам решает, что на экране. */
class FakeIO implements IntersectionObserver {
  static all: FakeIO[] = [];
  readonly root = null;
  readonly rootMargin = '0px';
  readonly scrollMargin = '0px';
  readonly thresholds: ReadonlyArray<number> = [0];
  targets: Element[] = [];
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIO.all.push(this);
  }
  observe(el: Element): void {
    this.targets.push(el);
  }
  unobserve(): void {}
  disconnect(): void {
    this.targets = [];
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  fire(el: Element, on: boolean): void {
    const rect = new DOMRectReadOnly();
    this.callback([{ boundingClientRect: rect, intersectionRatio: on ? 1 : 0, intersectionRect: rect, isIntersecting: on, rootBounds: null, target: el, time: 0 }], this);
  }
}

function see(el: Element, on = true): void {
  for (const io of FakeIO.all) if (io.targets.includes(el)) io.fire(el, on);
}

const q = <T extends HTMLElement>(selector: string) => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`нет ${selector}`);
  return el;
};
const words = () => Array.from(document.querySelectorAll<HTMLElement>('.swap-w'));
const onWord = () => words().find((w) => w.classList.contains('on'))?.dataset.x;
const question = () => q('[data-hero-question]');
const explain = () => q('[data-hero-explain]');
const toggle = () => q<HTMLButtonElement>('.motion-toggle');
const stack = (i: number) => q(`#stk-${i}`);
/** Наклейка героя, видная на этой ширине (на телефоне часть наклеек — только для компьютера). */
const heroCard = () => {
  const el = Array.from(document.querySelectorAll<HTMLElement>('.hero-stage .st')).find((st) => st.offsetParent !== null);
  if (!el) throw new Error('в герое нет видимых наклеек');
  return el;
};

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** «Уменьшить движение» системы: подменяем только этот запрос, остальные — настоящие. */
function reduceMotion(): void {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => (query.includes('prefers-reduced-motion') ? real('all') : real(query)));
}

let stop: () => void = () => undefined;

// Разметка — как в сборке: атрибуты style стали классами, их правила — здесь отдельным <style> (в тестах CSP нет).
const built = extractInlineStyles(body);
const builtStyles = document.createElement('style');
beforeAll(() => {
  builtStyles.textContent = built.css;
  document.head.append(builtStyles);
});
afterAll(() => builtStyles.remove());

beforeEach(async () => {
  await page.viewport(390, 844);
  FakeIO.all = [];
  vi.stubGlobal('IntersectionObserver', FakeIO);
  document.documentElement.lang = 'ru';
  document.body.innerHTML = fillTemplate(built.html, landingTexts.ru);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  stop();
  stop = () => undefined;
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'hidden');
  document.body.replaceChildren();
  document.body.className = '';
});

function start(): void {
  stop = startMotion(document.body);
}

describe('герой', () => {
  // Слой наклейки (--z) задаёт класс из сборки, а не атрибут style: раздача читает его из вычисленного стиля (обзор D3).
  it('наклейки раздаются по слоям, а не по порядку разметки', () => {
    start();
    vi.advanceTimersByTime(20);
    const dealt = [...document.querySelectorAll<HTMLElement>('.hero-stage .st')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({
        layer: Number(getComputedStyle(el).getPropertyValue('--z')),
        delay: Number(el.getAnimations()[0]?.effect?.getTiming().delay),
      }));
    expect(dealt.length).toBeGreaterThan(1);
    expect(new Set(dealt.map((d) => d.layer)).size).toBe(dealt.length);
    const byDelay = [...dealt].sort((a, b) => a.delay - b.delay).map((d) => d.layer);
    expect(byDelay).toEqual([...byDelay].sort((a, b) => a - b));
    // В разметке героя слои идут не по порядку — иначе тест не отличил бы слой от порядка.
    expect(dealt.map((d) => d.layer)).not.toEqual(byDelay);
  });

  it('наклейки раздаются, задача решается на глазах и повторяется', () => {
    start();
    expect(document.body.classList.contains('motion-ready')).toBe(true);
    // До раздачи задача стоит в начале, разбор спрятан.
    expect(question().dataset.s).toBe('idle');
    vi.advanceTimersByTime(20);
    expect(q('.hero-stage').classList.contains('dealt')).toBe(true);
    expect(heroCard().getAnimations().length).toBeGreaterThan(0);

    see(q('.hero-stage'));
    vi.advanceTimersByTime(1500);
    expect(question().dataset.s).toBe('pick');
    vi.advanceTimersByTime(900);
    expect(question().dataset.s).toBe('press');
    vi.advanceTimersByTime(180);
    expect(question().dataset.s).toBe('checked');
    vi.advanceTimersByTime(320);
    expect(explain().classList.contains('wait')).toBe(false);
    expect(explain().classList.contains('nohl')).toBe(true);
    vi.advanceTimersByTime(200);
    expect(explain().classList.contains('nohl')).toBe(false);
    vi.advanceTimersByTime(7000);
    expect(question().dataset.s).toBe('idle');
    // Повтор — быстрее первого круга.
    vi.advanceTimersByTime(600 + 600);
    expect(question().dataset.s).toBe('pick');
  });

  it('вне экрана задача останавливается и при возврате начинается заново', () => {
    start();
    const stage = q('.hero-stage');
    see(stage);
    see(stage); // повторный показ ничего не перезапускает
    vi.advanceTimersByTime(2600);
    expect(question().dataset.s).toBe('checked');
    see(stage, false);
    expect(question().dataset.s).toBe('idle');
    vi.advanceTimersByTime(12000);
    expect(question().dataset.s).toBe('idle');
    see(stage);
    vi.advanceTimersByTime(600);
    expect(question().dataset.s).toBe('pick');
  });

  it('секции на экране получают .live — парение и свечение идут только там', () => {
    start();
    const hero = q('.hero');
    see(hero);
    expect(hero.classList.contains('live')).toBe(true);
    see(hero, false);
    expect(hero.classList.contains('live')).toBe(false);
  });
});

describe('слово экзамена — наклейка, которую отклеивают', () => {
  it('первое слово ложится загнутым углом и разглаживается', () => {
    start();
    const gre = words()[0];
    expect(gre?.style.clipPath).toMatch(/^polygon\(/);
    vi.advanceTimersByTime(420 + PEEL.smoothDelayMs + PEEL.smoothMs + 40);
    expect(gre?.style.clipPath).toBe('');
    expect(q('.swap .flap').hidden).toBe(true);
  });

  it('уголок поднимают, слово сменяется, балл пробника — за ним; снятая наклейка улетает', async () => {
    start();
    see(q('.swap'));
    see(q('.swap')); // повторный показ не заводит второй таймер
    vi.advanceTimersByTime(1500);
    const [gre, toefl] = words();
    vi.advanceTimersByTime(SWAP_MS - 1500 + 200);
    // Уголок поднят: лицо обрезано, изнанка видна.
    expect(gre?.style.clipPath).toMatch(/^polygon\(/);
    expect(gre?.style.backgroundImage).toContain('linear-gradient');
    const flaps = document.querySelectorAll<HTMLElement>('.swap .flap');
    expect(Array.from(flaps).some((f) => !f.hidden)).toBe(true);
    expect(onWord()).toBe('gre');
    vi.advanceTimersByTime(LAY_AT_MS);
    expect(toefl?.classList.contains('on')).toBe(true);
    expect(q('[data-hero-score]').dataset.x).toBe('toefl');
    expect(q('.sv.on').dataset.x).toBe('toefl');
    vi.advanceTimersByTime(PEEL.cornerMs + PEEL.pullMs);
    // Улёт — настоящая анимация браузера: ждём, пока старое слово уйдёт.
    await expect.poll(() => gre?.classList.contains('off')).toBe(true);
    expect(gre?.classList.contains('on')).toBe(false);
    expect(gre?.style.clipPath).toBe('');
    vi.advanceTimersByTime(PEEL.smoothDelayMs + PEEL.smoothMs + 40);
    expect(toefl?.style.clipPath).toBe('');
  });

  it('пока снятая наклейка улетает, следующая смена ждёт', () => {
    start();
    see(q('.swap'));
    vi.advanceTimersByTime(SWAP_MS + PEEL.cornerMs + PEEL.pullMs + 40);
    // Улёт идёт по настоящему времени, а ненастоящее уже дошло до следующей смены: она пропускается.
    vi.advanceTimersByTime(SWAP_MS - PEEL.cornerMs - PEEL.pullMs);
    expect(words().filter((w) => w.classList.contains('on')).map((w) => w.dataset.x)).toEqual(['gre', 'toefl']);
  });

  it('вне экрана и на скрытой вкладке слово не меняется', () => {
    start();
    const swap = q('.swap');
    see(swap);
    see(swap, false);
    see(swap, false);
    vi.advanceTimersByTime(SWAP_MS * 3);
    expect(onWord()).toBe('gre');
    expect(words()[0]?.style.clipPath).toBe('');

    see(swap);
    setHidden(true);
    vi.advanceTimersByTime(SWAP_MS * 3);
    expect(onWord()).toBe('gre');
    setHidden(false);
    vi.advanceTimersByTime(SWAP_MS + 200);
    expect(words()[0]?.style.clipPath).toMatch(/^polygon\(/);
  });

  it('скрытая вкладка останавливает и задачу', () => {
    start();
    see(q('.hero-stage'));
    vi.advanceTimersByTime(1600);
    expect(question().dataset.s).toBe('pick');
    setHidden(true);
    expect(question().dataset.s).toBe('idle');
    vi.advanceTimersByTime(10000);
    expect(question().dataset.s).toBe('idle');
  });
});

describe('кнопка паузы', () => {
  it('останавливает и продолжает всё бесконечное движение; имя — действие; выбор запоминается', async () => {
    start();
    see(q('.hero-stage'));
    see(q('.swap'));
    vi.advanceTimersByTime(1600);
    await expect.element(page.getByRole('button', { name: 'Остановить анимацию' })).toBeVisible();
    expect(toggle().hasAttribute('aria-pressed')).toBe(false);

    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(true);
    expect(localStorage.getItem(MOTION_STORAGE_KEY)).toBe('paused');
    await expect.element(page.getByRole('button', { name: 'Продолжить анимацию' })).toBeVisible();
    // На паузе стоит итоговый кадр: задача решена, разбор открыт.
    expect(question().dataset.s).toBe('checked');
    expect(explain().classList.contains('wait')).toBe(false);
    // Парение наклеек замирает (CSS по .motion-paused).
    expect(getComputedStyle(q('.hero .fl')).animationPlayState).toBe('paused');
    vi.advanceTimersByTime(SWAP_MS * 3);
    expect(onWord()).toBe('gre');
    expect(question().dataset.s).toBe('checked');
    // Вне экрана на паузе — тот же итоговый кадр.
    see(q('.hero-stage'), false);
    expect(question().dataset.s).toBe('checked');
    see(q('.hero-stage'));

    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(false);
    expect(localStorage.getItem(MOTION_STORAGE_KEY)).toBeNull();
    expect(question().dataset.s).toBe('idle');
    vi.advanceTimersByTime(SWAP_MS + 200);
    expect(words()[0]?.style.clipPath).toMatch(/^polygon\(/);
  });

  it('пауза, нажатая, когда герой вне экрана, тоже ставит итоговый кадр', () => {
    start();
    // Герой ещё не показывался (низкое окно, телефон): задача стоит в начале.
    expect(question().dataset.s).toBe('idle');
    toggle().click();
    expect(question().dataset.s).toBe('checked');
    expect(explain().classList.contains('wait')).toBe(false);
    see(q('.hero-stage'));
    expect(question().dataset.s).toBe('checked');
  });

  it('пауза, выбранная раньше, действует с загрузки: без раздачи, отклейки и переворота', async () => {
    localStorage.setItem(MOTION_STORAGE_KEY, 'paused');
    start();
    expect(document.body.classList.contains('motion-paused')).toBe(true);
    await expect.element(page.getByRole('button', { name: 'Продолжить анимацию' })).toBeVisible();
    expect(question().dataset.s).toBe('checked');
    vi.advanceTimersByTime(20);
    expect(q('.hero-stage').classList.contains('dealt')).toBe(true);
    expect(heroCard().getAnimations()).toHaveLength(0);
    expect(words()[0]?.style.clipPath).toBe('');
    see(q('.hero-stage'));
    see(q('.swap'));
    vi.advanceTimersByTime(SWAP_MS * 2);
    expect(onWord()).toBe('gre');
    see(stack(0));
    expect(stack(0).classList.contains('dealt')).toBe(true);
    expect(stack(0).querySelector('.st')?.classList.contains('flipping')).toBe(false);
  });

  it('без хранилища пауза работает до перезагрузки', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new DOMException('denied', 'SecurityError'); },
      setItem: () => { throw new DOMException('denied', 'SecurityError'); },
      removeItem: () => { throw new DOMException('denied', 'SecurityError'); },
    });
    start();
    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(true);
    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});

describe('«уменьшить движение»', () => {
  it('неподвижный итоговый кадр: задача решена, слово не меняется, кнопки нет, стопки на местах', () => {
    reduceMotion();
    start();
    expect(toggle().hidden).toBe(true);
    expect(question().dataset.s).toBe('checked');
    vi.advanceTimersByTime(20);
    expect(q('.hero-stage').classList.contains('dealt')).toBe(true);
    for (const s of document.querySelectorAll('.scene .stack')) expect(s.classList.contains('dealt')).toBe(true);
    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(false);
    setHidden(false);
    vi.advanceTimersByTime(SWAP_MS * 3);
    expect(onWord()).toBe('gre');
    // CSS-правила «уменьшить движение» тест не включает (подменён только запрос в JS) — считаем анимации скрипта.
    expect(document.getAnimations().filter((a) => !(a instanceof CSSAnimation))).toHaveLength(0);
  });
});

describe('сцена функций', () => {
  function change(detail: SceneChange): void {
    const stacks = document.querySelectorAll('.scene .stack');
    stacks[detail.from]?.classList.remove('on');
    stacks[detail.to]?.classList.add('on');
    q('.scene').dispatchEvent(new CustomEvent(SCENE_CHANGE, { bubbles: true, detail }));
  }

  it('на компьютере текущая стопка переворачивается лицом вверх, при смене старая — лицом вниз', async () => {
    await page.viewport(1440, 900);
    start();
    see(stack(1)); // не текущая — ждёт своей смены
    expect(stack(1).classList.contains('dealt')).toBe(false);
    see(stack(0));
    see(stack(0)); // повторный показ ничего не делает
    see(stack(0), false);
    const first = stack(0).querySelector<HTMLElement>('.st');
    expect(stack(0).classList.contains('dealt')).toBe(true);
    expect(first?.classList.contains('flipping')).toBe(true);
    expect(first?.getAnimations().length).toBeGreaterThan(0);
    await expect.poll(() => first?.classList.contains('flipping'), { timeout: 3000 }).toBe(false);

    change({ from: 0, to: 1 });
    expect(stack(0).classList.contains('out')).toBe(true);
    expect(first?.classList.contains('flipping')).toBe(true);
    expect(stack(1).classList.contains('dealt')).toBe(true);
    await expect.poll(() => stack(0).classList.contains('out'), { timeout: 3000 }).toBe(false);
    expect(first?.classList.contains('flipping')).toBe(false);
  });

  it('стопка, вернувшаяся текущей во время переворота, остаётся разложенной', async () => {
    await page.viewport(1440, 900);
    start();
    see(stack(0));
    change({ from: 0, to: 1 });
    change({ from: 1, to: 0 });
    await expect.poll(() => stack(0).classList.contains('out') || stack(1).classList.contains('out'), { timeout: 3000 }).toBe(false);
    expect(stack(0).classList.contains('on')).toBe(true);
    // Пока стопка снова переворачивается лицом вверх, подложка за ней остаётся: класс не снят прерванным переворотом.
    const cards = Array.from(stack(0).querySelectorAll('.st'));
    await expect.poll(() => cards.every((c) => !c.classList.contains('flipping')), { timeout: 3000 }).toBe(true);
    expect(cards.every((c) => c.getAnimations().every((a) => a.playState !== 'running' || a instanceof CSSAnimation))).toBe(true);
  });

  it('смена с неразложенной стопки и с несуществующей ничего не ломает', async () => {
    await page.viewport(1440, 900);
    start();
    change({ from: 3, to: 4 });
    expect(stack(3).classList.contains('out')).toBe(false);
    expect(stack(4).classList.contains('dealt')).toBe(true);
    q('.scene').dispatchEvent(new CustomEvent(SCENE_CHANGE, { bubbles: true, detail: { from: 99, to: 98 } }));
  });

  it('на телефоне каждая стопка ленты переворачивается при входе на экран', () => {
    start();
    see(stack(2));
    expect(stack(2).classList.contains('dealt')).toBe(true);
    expect(stack(2).querySelector('.st')?.classList.contains('flipping')).toBe(true);
    expect(stack(3).classList.contains('dealt')).toBe(false);
  });

  it('переход через порог ширины ставит все стопки на места', async () => {
    start();
    await page.viewport(1440, 900);
    await expect.poll(() => Array.from(document.querySelectorAll('.scene .stack')).every((s) => s.classList.contains('dealt'))).toBe(true);
  });
});

describe('запуск и остановка', () => {
  it('страница без героя и сцены не ломается', () => {
    const empty = document.createElement('div');
    const off = startMotion(empty);
    setHidden(false);
    expect(empty.classList.contains('motion-ready')).toBe(true);
    off();
    expect(empty.classList.contains('motion-ready')).toBe(false);
  });

  it('остановка снимает классы, слои изнанки, наблюдателей и слушателей', () => {
    start();
    see(q('.swap'));
    vi.advanceTimersByTime(SWAP_MS + 200);
    expect(document.querySelectorAll('.swap .flap').length).toBeGreaterThan(0);
    stop();
    stop = () => undefined;
    expect(document.body.classList.contains('motion-ready')).toBe(false);
    expect(document.querySelectorAll('.swap .flap')).toHaveLength(0);
    expect(FakeIO.all.every((io) => io.targets.length === 0)).toBe(true);
    toggle().click();
    expect(document.body.classList.contains('motion-paused')).toBe(false);
    vi.advanceTimersByTime(SWAP_MS * 2);
    expect(onWord()).toBe('gre');
  });
});
