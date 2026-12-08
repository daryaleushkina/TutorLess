// Скрипт лендинга: тема, язык, сцена, карусель и движение. Без React — страница отдаётся готовым HTML (pages.ts),
// здесь только поведение. Логика — в модулях рядом чистыми функциями; этот файл лишь связывает их со страницей.
import '@greprep/tokens/generated/web/tokens.css';
// Onest — тот же, что у приложения: пакет @fontsource-variable/onest под именем токена --font-family-text.
import '../styles/fonts.css';
import './landing.css';
import { initCarousel } from './carousel';
import { startMotion } from './motion';
import { bindLocaleSwitch, bindThemeToggle, currentTheme, forwardExamLabel, pageStorage, parseLocale } from './prefs';
import { initScene, SCENE_DESKTOP_QUERY } from './scene';

const html = document.documentElement;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const storage = pageStorage(() => localStorage);

const themeButton = document.querySelector<HTMLElement>('.theme');
if (themeButton) bindThemeToggle(themeButton, html, storage, () => systemDark.matches);
bindLocaleSwitch(document, parseLocale(html.lang) ?? 'ru', storage, {
  setCookie: (cookie) => { document.cookie = cookie; },
  reload: () => location.reload(),
  theme: () => currentTheme(html.dataset.theme, systemDark.matches),
});
forwardExamLabel(document, location.search);

// Движение подписывается на смену стопок до того, как сцена впервые посчитает прокрутку.
startMotion(document.body);
const scene = document.querySelector<HTMLElement>('.scene');
if (scene) initScene(scene, matchMedia(SCENE_DESKTOP_QUERY), reduceMotion);
const exams = document.querySelector<HTMLElement>('.exams-sec');
if (exams) initCarousel(exams, reduceMotion);
