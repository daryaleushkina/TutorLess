// Сцена на месте: на компьютере список возможностей слева и одна стопка справа, прокрутка внутри закреплённой
// сцены решает, какая возможность на экране; на телефоне — лента, где видно всё. Как стопки сменяют друг друга
// (раздача, уход) — забота motion.ts: сцена только переключает .on и сообщает о смене событием.

/** Событие смены возможности: motion.ts уводит старую стопку и раздаёт новую. */
export const SCENE_CHANGE = 'landing:scene-change';

export interface SceneChange {
  from: number;
  to: number;
}

declare global {
  interface HTMLElementEventMap {
    [SCENE_CHANGE]: CustomEvent<SceneChange>;
  }
}

/** Сцена листается только с этой ширины; уже — лента (тот же порог, что в landing.css). */
export const SCENE_DESKTOP_QUERY = '(min-width: 1024px)';

/** Доля пройденной сцены: 0 — сцена только прилипла под шапкой, 1 — последняя возможность дочитана. */
export function sceneProgress(sceneTop: number, headerHeight: number, range: number): number {
  if (range <= 0) return 0;
  return Math.min(1, Math.max(0, (headerHeight - sceneTop) / range));
}

/** Какая возможность на экране и сколько её отрезка пройдено (полоска под заголовком). */
export function sceneStep(progress: number, count: number): { index: number; within: number } {
  const index = Math.min(count - 1, Math.floor(progress * count));
  return { index, within: Math.min(1, progress * count - index) };
}

/** Куда прокрутить документ, чтобы на экране была возможность index: чуть дальше начала её отрезка. */
export function featureScrollTop(sceneTopInDocument: number, headerHeight: number, range: number, index: number, count: number): number {
  return sceneTopInDocument - headerHeight + (range * (index + 0.08)) / count;
}

interface Feature {
  feat: HTMLElement;
  button: HTMLButtonElement;
  stack: HTMLElement;
  bar: HTMLElement;
}

function features(scene: HTMLElement): Feature[] {
  return Array.from(scene.querySelectorAll<HTMLElement>('.feat'), (feat) => {
    const button = feat.querySelector<HTMLButtonElement>('.feat-btn');
    const stack = feat.querySelector<HTMLElement>('.stack');
    const bar = feat.querySelector<HTMLElement>('.prog i');
    if (!button || !stack || !bar) throw new Error('лендинг: у возможности сцены нет кнопки, стопки или полоски');
    return { feat, button, stack, bar };
  });
}

/** Включает сцену; возвращает отписку (для тестов и замены страницы). */
export function initScene(scene: HTMLElement, desktop: MediaQueryList, reduceMotion: boolean): () => void {
  const pin = scene.querySelector<HTMLElement>('.scene-pin');
  const items = features(scene);
  if (!pin || items.length === 0) return () => {};
  let current = Math.max(0, items.findIndex((it) => it.feat.classList.contains('on')));
  let lastWithin = -1;
  let frame = 0;

  const headerHeight = () => parseFloat(getComputedStyle(pin).top) || 0;
  const range = () => scene.offsetHeight - pin.offsetHeight;

  function show(index: number): void {
    if (index === current) return;
    const from = current;
    const [old, next] = [items[from], items[index]];
    if (!old || !next) return;
    old.feat.classList.remove('on');
    old.button.setAttribute('aria-expanded', 'false');
    old.stack.classList.remove('on');
    current = index;
    next.feat.classList.add('on');
    next.button.setAttribute('aria-expanded', 'true');
    next.stack.classList.add('on');
    scene.dispatchEvent(new CustomEvent(SCENE_CHANGE, { bubbles: true, detail: { from, to: index } }));
  }

  function update(): void {
    frame = 0;
    if (!desktop.matches) return;
    const total = range();
    if (total <= 0) return;
    const { index, within } = sceneStep(sceneProgress(scene.getBoundingClientRect().top, headerHeight(), total), items.length);
    show(index);
    // Полоска — через переменную: стиль меняется, только когда сдвиг заметен.
    if (Math.abs(within - lastWithin) > 0.002) {
      lastWithin = within;
      items[index]?.bar.style.setProperty('--p', within.toFixed(3));
    }
  }

  const onScroll = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);

  const clicks = items.map((it, index) => {
    const onClick = () => {
      const top = featureScrollTop(scene.getBoundingClientRect().top + scrollY, headerHeight(), range(), index, items.length);
      scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
    };
    it.button.addEventListener('click', onClick);
    return () => it.button.removeEventListener('click', onClick);
  });

  update();
  return () => {
    removeEventListener('scroll', onScroll);
    removeEventListener('resize', onScroll);
    if (frame) cancelAnimationFrame(frame);
    for (const off of clicks) off();
  };
}
