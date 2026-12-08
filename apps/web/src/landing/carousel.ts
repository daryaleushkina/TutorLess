// Карусель экзаменов: на телефоне листается пальцем, на компьютере ещё и стрелками.

/** Запас в пикселях: дробная прокрутка на экранах с масштабом не доходит до края ровно. */
const EDGE_SLACK = 2;

/** Какие стрелки недоступны: назад — у начала ленты, вперёд — у конца. */
export function arrowsDisabled(scrollLeft: number, scrollWidth: number, clientWidth: number): { back: boolean; next: boolean } {
  return {
    back: scrollLeft <= EDGE_SLACK,
    next: scrollLeft >= scrollWidth - clientWidth - EDGE_SLACK,
  };
}

/** Шаг стрелки — одна карточка с промежутком. */
export function carouselStep(cardWidth: number, gap: number): number {
  return cardWidth + gap;
}

export function initCarousel(section: HTMLElement, reduceMotion: boolean): () => void {
  const track = section.querySelector<HTMLElement>('.track');
  const card = track?.querySelector<HTMLElement>('.xc');
  const back = section.querySelector<HTMLButtonElement>('.arrow[data-dir="-1"]');
  const next = section.querySelector<HTMLButtonElement>('.arrow[data-dir="1"]');
  if (!track || !card || !back || !next) return () => {};

  const sync = () => {
    const state = arrowsDisabled(track.scrollLeft, track.scrollWidth, track.clientWidth);
    back.disabled = state.back;
    next.disabled = state.next;
  };
  const go = (direction: number) => () => {
    const step = carouselStep(card.getBoundingClientRect().width, parseFloat(getComputedStyle(track).columnGap) || 0);
    track.scrollBy({ left: step * direction, behavior: reduceMotion ? 'auto' : 'smooth' });
  };
  const onBack = go(-1);
  const onNext = go(1);
  back.addEventListener('click', onBack);
  next.addEventListener('click', onNext);
  track.addEventListener('scroll', sync, { passive: true });
  addEventListener('resize', sync);
  // Ширина ленты меняется и без прокрутки: догрузился шрифт, разложились карточки. Без этого стрелка «вперёд»
  // оставалась бы выключенной с первого кадра, пока человек сам не прокрутит ленту.
  const grown = new ResizeObserver(sync);
  grown.observe(track);
  for (const item of track.children) grown.observe(item);
  sync();
  return () => {
    back.removeEventListener('click', onBack);
    next.removeEventListener('click', onNext);
    track.removeEventListener('scroll', sync);
    removeEventListener('resize', sync);
    grown.disconnect();
  };
}
