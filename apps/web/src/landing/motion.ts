// Движение лендинга — вариант v3 «Отклейка» (выбор Даши 09.12.2026 из пяти живых вариантов на макете
// design/landing-v2/b-stickers.html). Наклейки героя раздаются из колоды, задача решается на глазах, слово экзамена
// в заголовке отклеивают за уголок и клеят следующее, карточки сцены функций переворачиваются, как наклейки.
// Кнопка в герое останавливает всё бесконечное движение страницы (WCAG 2.2.2, как пауза у каруселей Apple).
// Снаружи нужен только startMotion(root). Без него страница стоит в итоговом кадре: вопрос проверен, разбор открыт,
// наклейки на местах, слово — GRE.
import './motion.css';
import { peelFrame, peelLength, type PeelBox } from './peel';
import { SCENE_CHANGE, SCENE_DESKTOP_QUERY, type SceneChange } from './scene';

/* ---------- Хореография v3 — все числа движения здесь ----------
   Токены --motion-* описывают короткое движение приложения (нажатие, раскрытие). У лендинга сцена дольше (DESIGN.md,
   «Лендинг громче приложения»), поэтому раздача, отклейка и переворот — своими значениями, подобранными на живых
   вариантах. Кривая раздачи и улёта снятой наклейки — --motion-easing-out из токенов. */
const DEAL_MS = 900;
const DEAL_STAGGER_MS = 75;
const HERO_DEAL_DELAY_MS = 120;
/** Колода чуть ниже центра сцены. */
const DECK_DROP_PX = 28;
/** Новое слово каждые 3,4 с: отклейка занимает около секунды, слово стоит ещё две с лишним. */
const WORD_SWAP_MS = 3400;
/** Наклейка-слово наклонена так же, как в landing.css (.swap-w); изнанка повторяет наклон. */
const WORD_TILT_DEG = -2;
/** Ширина белого канта вырубки в долях кегля — как box-shadow у .swap-w. */
const WORD_RIM_EM = 0.05;
/** Первое слово ложится на место, когда стопка героя уже раздаётся. */
const INTRO_LAY_DELAY_MS = 420;
export const PEEL = {
  /** Уголок поддевают: сгиб проходит 17 % хода. */
  cornerMs: 300,
  cornerShare: 0.17,
  /** Наклейку тянут через себя — сгиб уходит чуть за противоположный угол, лицевой стороны не остаётся. */
  pullMs: 620,
  overshoot: 1.03,
  /** Новая наклейка ложится, когда старая сорвана на 72 % протягивания: пустого места почти не бывает. */
  layAt: 0.72,
  /** Снятая наклейка улетает вверх-влево. */
  flyMs: 260,
  /** Новая ложится с загнутым на 30 % хода углом: проявляется за 360 мс, через 160 мс угол разглаживается за 560 мс. */
  layLift: 0.3,
  layMs: 360,
  layFadeMs: 200,
  smoothDelayMs: 160,
  smoothMs: 560,
} as const;
/** Переворот карточек сцены: ось чуть наклонена — наклейку переворачивают рукой, а не на станке. */
const FLIP_AXIS = '0.22, 1, 0';
const FLIP_PERSPECTIVE_PX = 1100;
const FLIP_IN_MS = 820;
const FLIP_IN_STAGGER_MS = 120;
const FLIP_OUT_MS = 320;
const FLIP_OUT_STAGGER_MS = 45;
const FLIP_BACK_FADE_MS = 140;
/** Кривая переворота: быстрый замах и мягкая посадка с перелётом на 9°. */
const FLIP_IN_EASE = 'cubic-bezier(0.33, 0.9, 0.4, 1)';
const FLIP_OUT_EASE = 'cubic-bezier(0.55, 0, 0.45, 1)';
const SCENE_FLIP_DELAY_MS = 60;
/** Стопка ленты на телефоне переворачивается, когда видна на четверть. */
const STACK_THRESHOLD = 0.25;

export type SolveStep = 'pick' | 'press' | 'checked' | 'reveal' | 'highlight' | 'reset' | 'again';

/**
 * Задача в герое: выбор неверного ответа → нажатие «Проверить» → разбор → маркер по ключевой фразе → пауза на
 * чтение → сброс и заново. Первый круг ждёт, пока наклейки разложатся.
 */
export function solveSchedule(first: boolean): ReadonlyArray<{ at: number; step: SolveStep }> {
  const start = first ? 1500 : 600;
  return [
    { at: start, step: 'pick' },
    { at: start + 900, step: 'press' },
    { at: start + 1080, step: 'checked' },
    { at: start + 1400, step: 'reveal' },
    { at: start + 1600, step: 'highlight' },
    { at: start + 8600, step: 'reset' },
    { at: start + 9200, step: 'again' },
  ];
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Сдвиг наклейки к колоде: центр сцены, чуть ниже середины; k — доля пути. */
export function deckOffset(stage: Box, sticker: Box, k: number): { dx: number; dy: number } {
  const cx = stage.left + stage.width / 2;
  const cy = stage.top + stage.height / 2;
  return {
    dx: (cx - (sticker.left + sticker.width / 2)) * k,
    dy: (cy - (sticker.top + sticker.height / 2)) * k + DECK_DROP_PX,
  };
}

/** Раздача: из колоды с лёгким поворотом (чётные и нечётные — в разные стороны) на своё место и свой наклон. */
export function dealKeyframes(offset: { dx: number; dy: number }, index: number, rotation: number): Keyframe[] {
  return [
    { transform: `translate(${offset.dx}px, ${offset.dy}px) rotate(${index % 2 ? -5 : 4}deg) scale(0.88)`, opacity: 0 },
    { opacity: 1, offset: 0.3 },
    { transform: `rotate(${rotation}deg)`, opacity: 1 },
  ];
}

export function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Ход сгиба снимаемой наклейки через t мс от начала: уголок, затем протягивание до конца. length — полный ход. */
export function peelAt(t: number, length: number): number {
  if (t <= PEEL.cornerMs) return length * PEEL.cornerShare * easeOutCubic(Math.max(0, t) / PEEL.cornerMs);
  const pull = Math.min(1, (t - PEEL.cornerMs) / PEEL.pullMs);
  return length * (PEEL.cornerShare + (PEEL.overshoot - PEEL.cornerShare) * easeInOutCubic(pull));
}

/** Через сколько мс от начала отклейки кладут новую наклейку. */
export const LAY_AT_MS = PEEL.cornerMs + PEEL.pullMs * PEEL.layAt;

/** Ход сгиба новой наклейки: угол поднят на lift и разглаживается к нулю за PEEL.smoothMs. */
export function smoothAt(t: number, lift: number): number {
  return lift * (1 - easeOutCubic(Math.min(1, Math.max(0, t) / PEEL.smoothMs)));
}

/** Снятая наклейка улетает вверх-влево с доворотом и гаснет. */
export function flyKeyframes(): Keyframe[] {
  return [
    { opacity: 1, translate: '0 0', rotate: '0deg' },
    { opacity: 0, translate: '-0.35em -0.55em', rotate: '-14deg' },
  ];
}

/** Новая наклейка прижимается к месту: чуть крупнее и выше — на место. */
export function layKeyframes(): Keyframe[] {
  return [
    { opacity: 0, scale: '1.07', translate: '0.05em -0.12em' },
    { opacity: 1, scale: '1', translate: '0 0' },
  ];
}

function flipTransform(rotation: number, angle: number, scale?: number): string {
  const base = `perspective(${FLIP_PERSPECTIVE_PX}px) rotate(${rotation}deg) rotate3d(${FLIP_AXIS}, ${angle}deg)`;
  return scale === undefined ? base : `${base} scale(${scale})`;
}

/** Переворот лицом вверх: от изнанки (−180°) с перелётом на 9° к своему наклону. */
export function flipInKeyframes(rotation: number): Keyframe[] {
  return [
    { transform: flipTransform(rotation, -180, 1.05) },
    { transform: flipTransform(rotation, 9, 1), offset: 0.7 },
    { transform: flipTransform(rotation, 0, 1) },
  ];
}

/** Переворот лицом вниз: со своего наклона на изнанку. */
export function flipOutKeyframes(rotation: number): Keyframe[] {
  return [{ transform: flipTransform(rotation, 0) }, { transform: flipTransform(rotation, 180) }];
}

export function nextIndex(index: number, count: number): number {
  return (index + 1) % count;
}

/** Число из CSS-переменной («-6deg» → -6); нет или мусор — запасное значение. */
export function cssNumber(value: string, fallback: number): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

/* ---------- Пауза: выбор человека запоминается ---------- */

/** Ключ выбора «движение остановлено»; без хранилища выбор живёт до перезагрузки. */
export const MOTION_STORAGE_KEY = 'greprep.landingMotion';
export type MotionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Хранилище страницы или null: Safari с запретом данных сайта бросает уже при обращении к localStorage. */
export function motionStorage(get: () => MotionStorage): MotionStorage | null {
  try {
    return get();
  } catch (error) {
    console.warn('Лендинг: хранилище недоступно, пауза не запомнится', error);
    return null;
  }
}

export function readPaused(storage: MotionStorage | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(MOTION_STORAGE_KEY) === 'paused';
  } catch (error) {
    console.warn('Лендинг: не удалось прочитать выбор паузы', error);
    return false;
  }
}

export function writePaused(storage: MotionStorage | null, paused: boolean): void {
  if (!storage) return;
  try {
    if (paused) storage.setItem(MOTION_STORAGE_KEY, 'paused');
    else storage.removeItem(MOTION_STORAGE_KEY);
  } catch (error) {
    // Хранилище — удобство: в приватном режиме запись бросает, и пауза живёт до перезагрузки.
    console.warn('Лендинг: не удалось запомнить выбор паузы', error);
  }
}

/* ---------- Отклейка слова: применение кадров peel.ts к разметке ---------- */

/** Слой изнанки рядом со словом (в той же ячейке сетки .swap) и снятые один раз размеры — в кадре раскладку не читаем. */
class Peeler {
  readonly flap: HTMLElement;
  private readonly back: HTMLElement;
  private box: PeelBox = { width: 0, height: 0, rim: 0 };

  constructor(private readonly word: HTMLElement) {
    this.flap = document.createElement('span');
    this.flap.className = 'flap';
    this.flap.hidden = true;
    this.back = document.createElement('span');
    this.back.className = 'flap-in';
    this.flap.append(this.back);
    word.after(this.flap);
  }

  measure(): number {
    this.box = { width: this.word.offsetWidth, height: this.word.offsetHeight, rim: parseFloat(getComputedStyle(this.word).fontSize) * WORD_RIM_EM };
    return peelLength(this.box);
  }

  set(s: number): void {
    const frame = peelFrame(this.box, s, WORD_TILT_DEG);
    this.word.style.clipPath = frame.front;
    this.word.style.backgroundImage = frame.fold;
    this.flap.hidden = frame.flap === null;
    if (!frame.flap) return;
    Object.assign(this.flap.style, { width: frame.flap.width, height: frame.flap.height, transform: frame.flap.transform });
    Object.assign(this.back.style, { inset: frame.flap.inset, clipPath: frame.flap.clip, backgroundImage: frame.flap.back });
  }

  remove(): void {
    this.set(0);
    this.flap.remove();
  }
}

/** Запускает движение страницы; возвращает остановку (таймеры, кадры, наблюдатели, слушатели). */
export function startMotion(root: HTMLElement): () => void {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const desktop = matchMedia(SCENE_DESKTOP_QUERY);
  const ease = getComputedStyle(root).getPropertyValue('--motion-easing-out').trim() || 'ease-out';
  const storage = motionStorage(() => localStorage);
  const cleanups: Array<() => void> = [];
  const timers = new Set<number>();
  const frames = new Set<number>();
  const state = { paused: !reduce && readPaused(storage), heroIn: false, swapIn: false };
  /** Без движения: системное «уменьшить движение» или пауза — раздача и переворот сразу ставят итоговый кадр. */
  const still = () => reduce || state.paused;
  root.classList.add('motion-ready');
  root.classList.toggle('motion-paused', state.paused);
  cleanups.push(() => {
    root.classList.remove('motion-ready', 'motion-paused');
    for (const t of timers) clearTimeout(t);
    for (const f of frames) cancelAnimationFrame(f);
  });

  function later(ms: number, fn: () => void): void {
    const id = window.setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  }

  /** Кадровая анимация на ms миллисекунд: step получает прошедшее время. Для отклейки — её кадр считает peel.ts. */
  function tween(ms: number, step: (t: number) => void, done?: () => void): void {
    let start = -1;
    let id = 0;
    const tick = (now: number) => {
      frames.delete(id);
      if (start < 0) start = now;
      const t = Math.min(ms, now - start);
      step(t);
      if (t < ms) {
        id = requestAnimationFrame(tick);
        frames.add(id);
      } else done?.();
    };
    id = requestAnimationFrame(tick);
    frames.add(id);
  }

  function watch(el: Element, onIn: () => void, onOut: (() => void) | null, threshold = 0): void {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) onIn();
          else onOut?.();
        }
      },
      { threshold },
    );
    io.observe(el);
    cleanups.push(() => io.disconnect());
  }

  const shown = (el: HTMLElement) => el.offsetParent !== null;
  const rotation = (el: HTMLElement) => cssNumber(getComputedStyle(el).getPropertyValue('--r'), 0);
  // Слой — из вычисленного стиля: его задаёт класс сборки (inlineStyles.ts), а не атрибут style.
  const layer = (el: HTMLElement) => cssNumber(getComputedStyle(el).getPropertyValue('--z'), 1);
  const stickers = (stage: HTMLElement) =>
    Array.from(stage.querySelectorAll<HTMLElement>('.st'))
      .filter(shown)
      .sort((a, b) => layer(a) - layer(b));
  const cancelOwn = (el: HTMLElement) => {
    for (const a of el.getAnimations()) a.cancel();
  };

  /** Раздача героя — как в макете: из колоды на места. */
  function deal(stage: HTMLElement, delay: number): void {
    stage.classList.add('dealt');
    if (still()) return;
    const box = stage.getBoundingClientRect();
    stickers(stage).forEach((el, i) => {
      cancelOwn(el);
      el.animate(dealKeyframes(deckOffset(box, el.getBoundingClientRect(), 1), i, rotation(el)), {
        duration: DEAL_MS,
        delay: delay + i * DEAL_STAGGER_MS,
        easing: ease,
        fill: 'backwards',
      });
    });
  }

  /*
   * Переворот карточек сцены. Прозрачность на самой карточке включила бы «сплющивание» 3D (opacity < 1 отменяет
   * preserve-3d), и вместо подложки было бы видно зеркальное лицо. Поэтому проявляется и гаснет только подложка
   * (::after), а лицо, повёрнутое спиной, прячет backface-visibility.
   */
  /** Чей переворот сейчас у карточки: класс .flipping снимает только он, а не прерванный предыдущий. */
  const turning = new WeakMap<HTMLElement, Animation>();
  const settle = (el: HTMLElement, turn: Animation) => {
    if (turning.get(el) !== turn) return;
    turning.delete(el);
    el.classList.remove('flipping');
  };

  function flipIn(stage: HTMLElement, delay = 0): void {
    stage.classList.add('dealt');
    if (still()) return;
    stickers(stage).forEach((el, i) => {
      cancelOwn(el);
      el.classList.add('flipping');
      const at = delay + i * FLIP_IN_STAGGER_MS;
      const turn = el.animate(flipInKeyframes(rotation(el)), { duration: FLIP_IN_MS, delay: at, easing: FLIP_IN_EASE, fill: 'backwards' });
      turning.set(el, turn);
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FLIP_BACK_FADE_MS, delay: at, fill: 'backwards', pseudoElement: '::after' });
      const flat = () => settle(el, turn);
      turn.addEventListener('finish', flat);
      turn.addEventListener('cancel', flat);
    });
  }

  function flipOut(stage: HTMLElement, done: () => void): void {
    const list = stickers(stage);
    // Не разложенную стопку переворачивать незачем: её наклейки и так скрыты.
    if (still() || list.length === 0 || !stage.classList.contains('dealt')) {
      done();
      return;
    }
    const runs = list.map((el, i) => {
      cancelOwn(el);
      el.classList.add('flipping');
      const at = i * FLIP_OUT_STAGGER_MS;
      el.animate([{ opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: FLIP_OUT_MS, delay: at, fill: 'forwards', pseudoElement: '::after' });
      const turn = el.animate(flipOutKeyframes(rotation(el)), { duration: FLIP_OUT_MS, delay: at, easing: FLIP_OUT_EASE, fill: 'forwards' });
      turning.set(el, turn);
      return { el, turn };
    });
    // Класс снимаем у всех разом в конце: снятый раньше, он показал бы перевёрнутое лицо зеркально. allSettled —
    // переворот, прерванный новой раздачей той же стопки, тоже завершает смену; класс у такой карточки остаётся
    // за новым переворотом.
    void Promise.allSettled(runs.map((r) => r.turn.finished)).then(() => {
      for (const { el, turn } of runs) settle(el, turn);
      done();
    });
  }

  /* ---------- Видимость: парение и свечение идут, только пока секция на экране (.live) ---------- */
  for (const section of root.querySelectorAll<HTMLElement>('.hero, .scene')) {
    watch(section, () => section.classList.add('live'), () => section.classList.remove('live'));
  }

  /* ---------- Герой: раздача и задача, которая решается на глазах ---------- */
  const heroStage = root.querySelector<HTMLElement>('.hero-stage');
  const question = root.querySelector<HTMLElement>('[data-hero-question]');
  const explain = root.querySelector<HTMLElement>('[data-hero-explain]');
  let solve: ((on: boolean) => void) | null = null;
  if (heroStage) {
    const raf = requestAnimationFrame(() => deal(heroStage, HERO_DEAL_DELAY_MS));
    cleanups.push(() => cancelAnimationFrame(raf));
  }
  if (heroStage && question && explain && !reduce) {
    let plan: number[] = [];
    let running = false;
    let first = true;
    const stop = () => {
      for (const t of plan) clearTimeout(t);
      plan = [];
    };
    const idle = () => {
      explain.classList.add('wait');
      question.dataset.s = 'idle';
    };
    /** Итоговый кадр, как без движения: вопрос проверен, разбор открыт. */
    const final = () => {
      explain.classList.remove('wait', 'nohl');
      question.dataset.s = 'checked';
    };
    const run = (step: SolveStep) => {
      switch (step) {
        case 'pick':
        case 'press':
        case 'checked':
          question.dataset.s = step;
          break;
        case 'reveal':
          explain.classList.remove('wait');
          explain.classList.add('nohl');
          break;
        case 'highlight':
          explain.classList.remove('nohl');
          break;
        case 'reset':
          idle();
          break;
        case 'again':
          schedule(false);
          break;
      }
    };
    function schedule(isFirst: boolean): void {
      stop();
      plan = solveSchedule(isFirst).map(({ at, step }) => window.setTimeout(() => run(step), at));
    }
    solve = (on) => {
      if (on === running) {
        // Пауза, нажатая, пока герой вне экрана: задача стоит в начале — ставим итоговый кадр сразу.
        if (!on && state.paused) final();
        return;
      }
      running = on;
      if (on) {
        idle();
        schedule(first);
        first = false;
      } else {
        stop();
        // На паузе стоит осмысленный кадр — решённая задача; вне экрана — начало, чтобы при возврате решать заново.
        if (state.paused) final();
        else idle();
      }
    };
    // Итоговый кадр из разметки сменяется началом задачи до раздачи: наклейки ещё скрыты, мигания нет.
    if (!state.paused) idle();
    cleanups.push(stop);
    watch(heroStage, () => { state.heroIn = true; sync(); }, () => { state.heroIn = false; sync(); });
  }

  /* ---------- Слово в заголовке: отклеивают и клеят следующее; балл пробника — за ним ---------- */
  const swap = root.querySelector<HTMLElement>('.swap');
  const words = Array.from(root.querySelectorAll<HTMLElement>('.swap-w'));
  const score = root.querySelector<HTMLElement>('[data-hero-score]');
  const scores = score ? Array.from(score.querySelectorAll<HTMLElement>('.sv')) : [];
  let swapping: ((on: boolean) => void) | null = null;
  if (swap && words.length > 1 && !reduce) {
    const peelers = new Map<HTMLElement, Peeler>();
    const peeler = (w: HTMLElement) => {
      let p = peelers.get(w);
      if (!p) {
        p = new Peeler(w);
        peelers.set(w, p);
      }
      return p;
    };
    cleanups.push(() => {
      for (const p of peelers.values()) p.remove();
    });
    let index = Math.max(0, words.findIndex((w) => w.classList.contains('on')));
    let busy = false;
    let interval = 0;
    const showScore = (exam: string | undefined) => {
      if (score && exam) score.dataset.x = exam;
      for (const v of scores) v.classList.toggle('on', v.dataset.x === exam);
    };
    /** Новая наклейка ложится с загнутым углом и разглаживается. */
    const lay = (w: HTMLElement, delay: number) => {
      w.classList.remove('off');
      w.classList.add('on');
      const p = peeler(w);
      const lift = p.measure() * PEEL.layLift;
      p.set(lift);
      w.animate(layKeyframes(), { duration: PEEL.layMs, delay, easing: ease, fill: 'backwards' });
      p.flap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PEEL.layFadeMs, delay, fill: 'backwards' });
      later(delay + PEEL.smoothDelayMs, () => tween(PEEL.smoothMs, (t) => p.set(smoothAt(t, lift))));
    };
    const swapNext = () => {
      if (busy) return;
      const current = words[index];
      index = nextIndex(index, words.length);
      const next = words[index];
      if (!current || !next) return;
      busy = true;
      const p = peeler(current);
      const length = p.measure();
      let laid = false;
      // Уголок поддевают, наклейку тянут через себя; на трёх четвертях протягивания кладут новую.
      tween(
        PEEL.cornerMs + PEEL.pullMs,
        (t) => {
          p.set(peelAt(t, length));
          if (!laid && t >= LAY_AT_MS) {
            laid = true;
            lay(next, 0);
            showScore(next.dataset.x);
          }
        },
        () => {
          const fly = p.flap.animate(flyKeyframes(), { duration: PEEL.flyMs, easing: ease });
          const gone = () => {
            current.classList.remove('on');
            current.classList.add('off');
            p.set(0);
            busy = false;
          };
          fly.addEventListener('finish', gone);
          fly.addEventListener('cancel', gone);
        },
      );
    };
    swapping = (on) => {
      if (on && !interval) interval = window.setInterval(swapNext, WORD_SWAP_MS);
      else if (!on && interval) {
        clearInterval(interval);
        interval = 0;
      }
    };
    cleanups.push(() => clearInterval(interval));
    // Первое слово тоже наклейка: ложится, когда стопка героя уже раздаётся.
    const first = words[index];
    if (first && !state.paused) lay(first, INTRO_LAY_DELAY_MS);
    watch(swap, () => { state.swapIn = true; sync(); }, () => { state.swapIn = false; sync(); });
  }

  /** Бесконечное движение героя идёт, только пока оно на экране, вкладка открыта и пауза не нажата. */
  function sync(): void {
    const live = !document.hidden && !state.paused;
    solve?.(state.heroIn && live);
    swapping?.(state.swapIn && live);
    root.classList.toggle('motion-paused', state.paused);
  }
  if (!reduce) {
    document.addEventListener('visibilitychange', sync);
    cleanups.push(() => document.removeEventListener('visibilitychange', sync));
  }

  /* ---------- Кнопка паузы ---------- */
  // Имя кнопки меняется вместе с действием («Остановить анимацию» ↔ «Продолжить анимацию»), поэтому aria-pressed нет:
  // по APG у кнопки-переключателя с aria-pressed имя постоянное, а меняющееся имя и есть состояние (так сделан
  // переключатель прокрутки в примере карусели APG). Имена — два скрытых текста, видимый выбирает CSS по .motion-paused.
  const toggle = root.querySelector<HTMLButtonElement>('.motion-toggle');
  if (toggle) {
    // При «уменьшить движение» останавливать нечего — кнопки нет.
    toggle.hidden = reduce;
    const onToggle = () => {
      state.paused = !state.paused;
      writePaused(storage, state.paused);
      sync();
    };
    if (!reduce) {
      toggle.addEventListener('click', onToggle);
      cleanups.push(() => toggle.removeEventListener('click', onToggle));
    }
  }

  /* ---------- Сцена: стопки переворачиваются лицом вверх при показе и сменяют друг друга ---------- */
  const stacks = Array.from(root.querySelectorAll<HTMLElement>('.scene .stack'));
  if (reduce) {
    for (const s of stacks) s.classList.add('dealt');
  } else {
    let sceneSeen = false;
    // Компьютер: текущая стопка, когда сцена показалась. Телефон: каждая стопка ленты — при входе на экран.
    for (const stack of stacks) {
      watch(
        stack,
        () => {
          if (stack.classList.contains('dealt')) return;
          if (!desktop.matches) flipIn(stack);
          else if (!sceneSeen && stack.classList.contains('on')) {
            sceneSeen = true;
            flipIn(stack, SCENE_FLIP_DELAY_MS);
          }
        },
        null,
        STACK_THRESHOLD,
      );
    }
    const onChange = (event: CustomEvent<SceneChange>) => {
      const old = stacks[event.detail.from];
      const next = stacks[event.detail.to];
      if (old) {
        old.classList.add('out');
        flipOut(old, () => {
          old.classList.remove('out');
          // Стопка могла снова стать текущей, пока переворачивалась, — её раздачу не трогаем.
          if (old.classList.contains('on')) return;
          for (const el of old.querySelectorAll<HTMLElement>('.st')) cancelOwn(el);
        });
      }
      if (next) flipIn(next, SCENE_FLIP_DELAY_MS);
    };
    root.addEventListener(SCENE_CHANGE, onChange);
    // Ширина перешла порог: переворачивать по-другому поздно, наклейки просто встают на места.
    const onResize = () => {
      for (const s of stacks) s.classList.add('dealt');
    };
    desktop.addEventListener('change', onResize);
    cleanups.push(
      () => root.removeEventListener(SCENE_CHANGE, onChange),
      () => desktop.removeEventListener('change', onResize),
    );
  }

  return () => {
    for (const fn of cleanups.splice(0)) fn();
  };
}
