// Страница лендинга в настоящем Chromium: шаблон с текстами, стили и скрипт страницы (main.ts) — как в сборке.
// Сквозные проверки (адрес по куке, переходы, axe, снимки) — e2e/site/landing.spec.ts.
import { page } from 'vitest/browser';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import body from './body.html?raw';
import { initCarousel } from './carousel';
import { bindLocaleSwitch, LOCALE_STORAGE_KEY, localeCookie, pageStorage } from './prefs';
import { initScene, SCENE_CHANGE, type SceneChange } from './scene';
import { fillTemplate } from './template';
import { landingTexts } from './texts';

const html = document.documentElement;

/** Переход по ссылке увёл бы страницу теста: обработчики ссылок срабатывают, а сам переход отменяем. */
function stayOnPage(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
}

beforeAll(async () => {
  html.lang = 'ru';
  html.dataset.theme = 'light';
  document.body.innerHTML = fillTemplate(body, landingTexts.ru);
  addEventListener('click', stayOnPage);
  await import('./main');
});

afterAll(() => {
  removeEventListener('click', stayOnPage);
  document.body.replaceChildren();
});

const q = <T extends Element>(selector: string) => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`нет ${selector}`);
  return el;
};

describe('тема', () => {
  it('кнопка меняет тему и запоминает её для приложения', () => {
    // Тему перед каждым тестом ставит общая настройка (test/setup.ts) — от неё и считаем.
    const before = html.dataset.theme;
    const after = before === 'dark' ? 'light' : 'dark';
    q<HTMLButtonElement>('.theme').click();
    expect(html.dataset.theme).toBe(after);
    expect(localStorage.getItem('greprep.theme')).toBe(after);
    q<HTMLButtonElement>('.theme').click();
    expect(html.dataset.theme).toBe(before);
    expect(localStorage.getItem('greprep.theme')).toBe(before);
  });
});

describe('язык', () => {
  /** Шапка отдельно от страницы: обработчики main.ts перезагрузили бы страницу теста, здесь — подмена. */
  function header(locale: 'ru' | 'en') {
    const scope = document.createElement('div');
    scope.innerHTML = fillTemplate(body, landingTexts[locale]);
    const env = { setCookie: vi.fn<(cookie: string) => void>(), reload: vi.fn<() => void>() };
    bindLocaleSwitch(scope, locale, pageStorage(() => localStorage), env);
    const button = (l: string) => {
      const el = scope.querySelector<HTMLButtonElement>(`.lang button[data-locale="${l}"]`);
      if (!el) throw new Error(`нет кнопки ${l}`);
      return el;
    };
    return { scope, env, button };
  }

  it('кнопка другого языка запоминает выбор для сервера и приложения и просит страницу заново', () => {
    const { env, button } = header('ru');
    expect(button('ru').getAttribute('aria-pressed')).toBe('true');
    expect(button('en').getAttribute('aria-pressed')).toBe('false');
    button('en').click();
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(env.setCookie).toHaveBeenCalledWith(localeCookie('en'));
    expect(localeCookie('en')).toBe('greprep.locale=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure');
    expect(env.reload).toHaveBeenCalledOnce();
  });

  it('кнопка текущего языка ничего не делает', () => {
    const { env, button } = header('en');
    button('en').click();
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(env.setCookie).not.toHaveBeenCalled();
    expect(env.reload).not.toHaveBeenCalled();
  });

  it('«Войти» и «Начать» уносят в приложение язык страницы', () => {
    const { scope } = header('en');
    const links = scope.querySelectorAll<HTMLAnchorElement>('a[data-keep-locale]');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('/signin');
      localStorage.removeItem(LOCALE_STORAGE_KEY);
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    }
  });

  it('без хранилища выбор просто не запоминается', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = pageStorage(() => { throw new DOMException('denied', 'SecurityError'); });
    expect(() => storage.setItem('k', 'v')).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('кнопки страницы привязаны: текущий язык не перезагружает страницу', () => {
    const current = q<HTMLButtonElement>('.lang button[data-locale="ru"]');
    current.click();
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });
});

describe('сцена на компьютере', () => {
  it('прокрутка сцены переключает возможность и сообщает о смене', async () => {
    await page.viewport(1440, 900);
    const scene = q<HTMLElement>('.scene');
    const changes: SceneChange[] = [];
    scene.addEventListener(SCENE_CHANGE, (event) => changes.push(event.detail));
    const off = initScene(scene, matchMedia('(min-width: 1024px)'), true);
    const pin = q<HTMLElement>('.scene-pin');
    const range = scene.offsetHeight - pin.offsetHeight;
    expect(range).toBeGreaterThan(0);
    const top = scene.getBoundingClientRect().top + scrollY - (parseFloat(getComputedStyle(pin).top) || 0);
    scrollTo({ top: top + range * 0.5 });
    await expect.poll(() => changes.at(-1)?.to).toBe(2);
    const feats = document.querySelectorAll('.scene .feat');
    expect(feats[2]?.classList.contains('on')).toBe(true);
    expect(feats[0]?.classList.contains('on')).toBe(false);
    expect(feats[2]?.querySelector('.feat-btn')?.getAttribute('aria-expanded')).toBe('true');

    const spy = vi.spyOn(window, 'scrollTo');
    q<HTMLButtonElement>('.scene .feat:last-child .feat-btn').click();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
    off();
    scrollTo({ top: 0 });
  });

  it('на телефоне сцена — лента: прокрутка ничего не переключает', async () => {
    await page.viewport(390, 844);
    const scene = q<HTMLElement>('.scene');
    const changes: SceneChange[] = [];
    scene.addEventListener(SCENE_CHANGE, (event) => changes.push(event.detail));
    const off = initScene(scene, matchMedia('(min-width: 1024px)'), false);
    scrollTo({ top: scene.getBoundingClientRect().top + scrollY + 400 });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(changes).toEqual([]);
    off();
    scrollTo({ top: 0 });
  });

  it('без возможностей сцена ничего не делает', () => {
    const empty = document.createElement('section');
    expect(() => initScene(empty, matchMedia('(min-width: 1024px)'), false)()).not.toThrow();
  });
});

describe('карусель экзаменов', () => {
  it('стрелки листают ленту и выключаются у краёв', async () => {
    await page.viewport(1440, 900);
    const section = q<HTMLElement>('.exams-sec');
    const track = q<HTMLElement>('.exams-sec .track');
    const off = initCarousel(section, true);
    const back = q<HTMLButtonElement>('.exams-sec .arrow[data-dir="-1"]');
    const next = q<HTMLButtonElement>('.exams-sec .arrow[data-dir="1"]');
    expect(back.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    next.click();
    await expect.poll(() => track.scrollLeft).toBeGreaterThan(0);
    await expect.poll(() => back.disabled).toBe(false);
    track.scrollLeft = track.scrollWidth;
    await expect.poll(() => next.disabled).toBe(true);
    back.click();
    await expect.poll(() => next.disabled).toBe(false);
    off();
  });

  it('стрелки пересчитываются, когда лента выросла после загрузки (шрифт, карточки)', async () => {
    await page.viewport(1440, 900);
    const section = q<HTMLElement>('.exams-sec');
    const track = q<HTMLElement>('.exams-sec .track');
    const next = q<HTMLButtonElement>('.exams-sec .arrow[data-dir="1"]');
    const cards = [...track.children] as HTMLElement[];
    // Лента ещё узкая: всё помещается, листать некуда.
    for (const card of cards.slice(1)) card.style.display = 'none';
    const off = initCarousel(section, true);
    await expect.poll(() => next.disabled).toBe(true);
    for (const card of cards.slice(1)) card.style.display = '';
    await expect.poll(() => next.disabled).toBe(false);
    off();
  });

  it('без ленты карусель ничего не делает', () => {
    expect(() => initCarousel(document.createElement('section'), false)()).not.toThrow();
  });
});

describe('содержимое', () => {
  it('один заголовок первого уровня, «скоро» у неготовых экзаменов и магазинов', () => {
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    const disabled = document.querySelectorAll('[aria-disabled="true"]');
    expect(disabled).toHaveLength(3);
    const telegram = q<HTMLAnchorElement>('a[href="https://t.me/tutorlessbot"]');
    expect(telegram.getAttribute('aria-disabled')).toBeNull();
  });
});
