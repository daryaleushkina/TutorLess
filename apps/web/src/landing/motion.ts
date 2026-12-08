// Движение лендинга — как в макете design/landing-v2/b-stickers.html: наклейки раздаются из колоды, задача в герое
// решается на глазах, слово в заголовке перебирает экзамены, стопки сцены сменяют друг друга. Модуль заменяется
// целиком (вместе с motion.css), когда Даша выберет вариант анимации: снаружи нужен только startMotion(root).
// Без него страница стоит в итоговом кадре: вопрос проверен, разбор открыт, наклейки на местах.
import './motion.css';
import { SCENE_CHANGE, SCENE_DESKTOP_QUERY } from './scene';

/*
 * Хореография макета. Длительности длиннее --motion-duration-reveal в токенах не описаны: у приложения движение
 * короткое, а раздача и разбор на лендинге — сцена (DESIGN.md, «Лендинг громче приложения»).
 */
const DEAL_MS = 900;
const DEAL_STAGGER_MS = 75;
const LEAVE_MS = 220;
const LEAVE_STAGGER_MS = 30;
const HERO_DEAL_DELAY_MS = 120;
const SCENE_DEAL_DELAY_MS = 60;
const SWITCH_DEAL_DELAY_MS = 90;
const WORD_SWAP_MS = 2400;
/** Насколько далеко колода: 1 — из самого центра сцены, меньше — наклейки летят с полпути. */
const SWITCH_DECK_K = 0.55;
const MOBILE_DECK_K = 0.6;
/** Колода чуть ниже центра сцены. */
const DECK_DROP_PX = 28;
/** Стопка ленты раздаётся, когда видна на четверть. */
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

/** Уход: наклейка приподнимается, доворачивается и гаснет. */
export function leaveKeyframes(index: number, rotation: number): Keyframe[] {
  return [
    { transform: `rotate(${rotation}deg)`, opacity: 1 },
    { transform: `translate(0, -18px) rotate(${rotation + (index % 2 ? 3 : -3)}deg) scale(0.96)`, opacity: 0 },
  ];
}

export function nextIndex(index: number, count: number): number {
  return (index + 1) % count;
}

/** Число из CSS-переменной («-6deg» → -6); нет или мусор — запасное значение. */
export function cssNumber(value: string, fallback: number): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Запускает движение страницы; возвращает остановку (таймеры, наблюдатели, слушатели). */
export function startMotion(root: HTMLElement): () => void {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const desktop = matchMedia(SCENE_DESKTOP_QUERY);
  const ease = getComputedStyle(root).getPropertyValue('--motion-easing-out').trim() || 'ease-out';
  const cleanups: Array<() => void> = [];
  root.classList.add('motion-ready');
  cleanups.push(() => root.classList.remove('motion-ready'));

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
  const layer = (el: HTMLElement) => cssNumber(el.style.getPropertyValue('--z'), 1);
  const stickers = (stage: HTMLElement) => Array.from(stage.querySelectorAll<HTMLElement>('.st')).filter(shown);

  function deal(stage: HTMLElement, k = 1, delay = 0): void {
    stage.classList.add('dealt');
    if (reduce) return;
    const box = stage.getBoundingClientRect();
    stickers(stage)
      .sort((a, b) => layer(a) - layer(b))
      .forEach((el, i) => {
        for (const a of el.getAnimations()) a.cancel();
        const offset = deckOffset(box, el.getBoundingClientRect(), k);
        el.animate(dealKeyframes(offset, i, rotation(el)), {
          duration: DEAL_MS,
          delay: delay + i * DEAL_STAGGER_MS,
          easing: ease,
          fill: 'backwards',
        });
      });
  }

  function leave(stage: HTMLElement, done: () => void): void {
    const list = stickers(stage);
    // Не разложенную стопку уводить нечего: её наклейки и так скрыты.
    if (reduce || list.length === 0 || !stage.classList.contains('dealt')) {
      done();
      return;
    }
    const runs = list.map((el, i) => {
      for (const a of el.getAnimations()) a.cancel();
      return el.animate(leaveKeyframes(i, rotation(el)), { duration: LEAVE_MS, delay: i * LEAVE_STAGGER_MS, easing: ease, fill: 'forwards' });
    });
    // allSettled: уход, прерванный новой раздачей той же стопки, тоже завершает смену.
    void Promise.allSettled(runs.map((a) => a.finished)).then(done);
  }

  /* ---------- Видимость: движение идёт только на экране ---------- */
  for (const section of root.querySelectorAll<HTMLElement>('.hero, .scene')) {
    watch(section, () => section.classList.add('live'), () => section.classList.remove('live'));
  }

  /* ---------- Герой: наклейки раздаются, задача решается на глазах ---------- */
  const heroStage = root.querySelector<HTMLElement>('.hero-stage');
  const question = root.querySelector<HTMLElement>('[data-hero-question]');
  const explain = root.querySelector<HTMLElement>('[data-hero-explain]');
  if (heroStage && question && explain) {
    if (reduce) {
      heroStage.classList.add('dealt');
    } else {
      let timers: number[] = [];
      const stop = () => {
        for (const t of timers) clearTimeout(t);
        timers = [];
      };
      const idle = () => {
        explain.classList.add('wait');
        question.dataset.s = 'idle';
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
            solve(false);
            break;
        }
      };
      function solve(first: boolean): void {
        stop();
        timers = solveSchedule(first).map(({ at, step }) => window.setTimeout(() => run(step), at));
      }
      // Итоговый кадр из разметки сменяется началом задачи до раздачи: наклейки ещё скрыты, мигания нет.
      idle();
      const raf = requestAnimationFrame(() => deal(heroStage, 1, HERO_DEAL_DELAY_MS));
      cleanups.push(() => cancelAnimationFrame(raf), stop);
      let running = false;
      let first = true;
      watch(
        heroStage,
        () => {
          if (running) return;
          running = true;
          solve(first);
          first = false;
        },
        () => {
          running = false;
          stop();
          idle();
        },
      );
    }
  }

  /* ---------- Слово в заголовке перебирает экзамены, балл пробника — за ним ---------- */
  const swap = root.querySelector<HTMLElement>('.swap');
  const words = Array.from(root.querySelectorAll<HTMLElement>('.swap-w'));
  const score = root.querySelector<HTMLElement>('[data-hero-score]');
  const scores = score ? Array.from(score.querySelectorAll<HTMLElement>('.sv')) : [];
  if (swap && words.length > 1) {
    let index = Math.max(0, words.findIndex((w) => w.classList.contains('on')));
    let interval = 0;
    const swapNext = () => {
      const current = words[index];
      index = nextIndex(index, words.length);
      const next = words[index];
      if (!current || !next) return;
      current.classList.remove('on');
      current.classList.add('off');
      // Новое слово встаёт вниз без перехода и только потом всплывает.
      next.style.transition = 'none';
      next.classList.remove('off');
      void next.offsetWidth;
      next.style.transition = '';
      next.classList.add('on');
      const exam = next.dataset.x;
      if (score && exam) score.dataset.x = exam;
      for (const v of scores) v.classList.toggle('on', v.dataset.x === exam);
    };
    watch(
      swap,
      () => {
        if (!interval) interval = window.setInterval(() => !document.hidden && swapNext(), WORD_SWAP_MS);
      },
      () => {
        clearInterval(interval);
        interval = 0;
      },
    );
    cleanups.push(() => clearInterval(interval));
  }

  /* ---------- Сцена: стопки раздаются при показе и сменяют друг друга ---------- */
  const stacks = Array.from(root.querySelectorAll<HTMLElement>('.scene .stack'));
  if (reduce) {
    for (const s of stacks) s.classList.add('dealt');
  } else {
    let sceneSeen = false;
    // Компьютер: раскладка текущей стопки, когда сцена показалась. Телефон: каждая стопка ленты — при входе на экран.
    for (const stack of stacks) {
      watch(
        stack,
        () => {
          if (stack.classList.contains('dealt')) return;
          if (!desktop.matches) deal(stack, MOBILE_DECK_K);
          else if (!sceneSeen && stack.classList.contains('on')) {
            sceneSeen = true;
            deal(stack, 1, SCENE_DEAL_DELAY_MS);
          }
        },
        null,
        STACK_THRESHOLD,
      );
    }
    const onChange = (event: CustomEvent<{ from: number; to: number }>) => {
      const old = stacks[event.detail.from];
      const next = stacks[event.detail.to];
      if (old) {
        old.classList.add('out');
        leave(old, () => {
          old.classList.remove('out');
          // Стопка могла снова стать текущей, пока уходила, — её раздачу не трогаем.
          if (old.classList.contains('on')) return;
          for (const el of old.querySelectorAll<HTMLElement>('.st')) for (const a of el.getAnimations()) a.cancel();
        });
      }
      if (next) deal(next, SWITCH_DECK_K, SWITCH_DEAL_DELAY_MS);
    };
    root.addEventListener(SCENE_CHANGE, onChange);
    // Ширина перешла порог: раздавать по-другому поздно, наклейки просто встают на места.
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
