// Тексты лендинга (design/landing-v2/b-stickers.html, решения Даши — agent-tasks/specs/2026-12-08-landing.md).
// Значения — доверенный HTML (&nbsp;, <br>, <em>): подставляются в шаблон body.html на сборке как есть.
// Русские — из разметки макета, английские — из его атрибутов data-en. Задания на наклейках (perfunctory, lucid,
// Quantity A…) по-английски в обеих версиях и лежат прямо в body.html.

export type LandingLocale = 'ru' | 'en';

/**
 * Ссылки раздела «Скачать». null — приложения ещё нет: плитка с пометкой «скоро» и не нажимается
 * (решение Даши 08.12.2026). Вышло приложение — вписать сюда адрес, пометка и запрет уйдут сами.
 */
const downloads: Record<'appStore' | 'googlePlay' | 'mac', string | null> = {
  appStore: null,
  googlePlay: null,
  mac: null,
};

/** Атрибуты плитки: ссылка или ссылка-заглушка, которую читалка экрана называет недоступной. */
export function tileAttrs(href: string | null): string {
  return href ? `href="${href}"` : 'role="link" aria-disabled="true"';
}

/** Наклейка «скоро» на плитке, пока у приложения нет адреса. */
export function soonMark(href: string | null, word: string): string {
  return href ? '' : `<span class="soon">${word}</span>`;
}

const ru = {
  title: 'Tutorless — экзамен без репетитора',
  description: 'Подготовка к GRE без репетитора: вопросы как на экзамене и разбор каждой ошибки на вашем языке.',

  // Шапка. Переключатель языка — кнопки; выбранная помечена aria-pressed.
  pageLang: 'ru',
  homeHref: '/',
  brandLabel: 'Tutorless, на главную',
  langLabel: 'Язык',
  ruCurrent: 'true',
  enCurrent: 'false',
  themeToLight: 'Светлая тема',
  themeToDark: 'Тёмная тема',
  signIn: 'Войти',
  download: 'Скачать',

  // Герой. Кнопка — без «7 дней бесплатно» и строки цены (решение Даши 08.12.2026).
  heroTitle: 'GRE, TOEFL, SAT и&nbsp;GMAT без репетитора',
  heroTail: 'без репетитора',
  heroLede: 'Вопросы как на&nbsp;настоящем экзамене и&nbsp;разбор каждой ошибки на&nbsp;вашем языке.',
  examsLabel: 'Экзамены',
  start: 'Начать',
  // Кнопка паузы движения в герое (WCAG 2.2.2): имя — действие, которое она сделает.
  motionPause: 'Остановить анимацию',
  motionPlay: 'Продолжить анимацию',
  heroStageLabel: 'Вопрос GRE Verbal с разбором ошибки, примерный балл пробного экзамена и слово с транскрипцией',
  lucidShort: 'ясный',
  practiceShort: 'Пробник',
  toeflBand: '5,5',
  ourEstimate: 'наша оценка',
  questionCount: '3 из 10',
  check: 'Проверить',
  next: 'Дальше',
  wrong: 'Неверно',
  heroExplain: 'Нужно слово с&nbsp;оттенком <mark>«для галочки»</mark>: <b>perfunctory</b>.',

  // Сцена: пять возможностей продукта.
  insideTitle: 'Что есть в&nbsp;Tutorless',
  mistakesTitle: 'Разбор каждой ошибки',
  mistakesText: 'Объясняем на&nbsp;вашем языке, почему ответ неверный и&nbsp;где была ловушка.',
  mistakesLabel: 'Вопрос с неверным ответом и разбор: почему верно perfunctory',
  mistakesExplain: '«Dismissed in&nbsp;a&nbsp;single sentence»&nbsp;— возражения разобрали <mark>наспех</mark>.',
  mistakesTrap: '<b class="ink">Meticulous</b> звучит как похвала, но&nbsp;тщательно возражения не&nbsp;отбрасывают.',
  reviewTopic: 'Повторить тему',
  reviewTopicName: 'Контраст после although',

  wordsTitle: 'Слова в&nbsp;шесть шагов',
  wordsText: 'Услышать, узнать, собрать, написать, перевести и&nbsp;сказать вслух.',
  wordsLabel: 'Карточка слова lucid: транскрипция, перевод, пример и шаги',
  wordsCount: 'Слова · 8 из&nbsp;12',
  lucidMeaning: 'ясный, понятный',
  stepHear: 'Услышать',
  stepSpot: 'Узнать',
  stepBuild: 'Собрать',
  stepWrite: 'Написать',
  stepTranslate: 'Перевести',
  stepSay: 'Сказать',
  heard: 'Услышано',
  buildWord: 'Собрать слово',

  mockTitle: 'Пробный экзамен',
  mockText: 'Секции и&nbsp;таймер как в&nbsp;день экзамена, в&nbsp;конце&nbsp;— примерный балл.',
  mockLabel: 'Пробный экзамен GRE с таймером и примерный балл',
  mockName: 'Пробный экзамен · GRE',
  mockProgress: 'Quant 2 · вопрос 9 из&nbsp;15',
  mockEssay: 'Эссе',
  mockMark: 'Отметить',
  mockSkip: 'Пропустить',
  mockResult: 'Результат',
  mockNote: 'Эссе 4,0 · примерно. Наша оценка, не&nbsp;официальная',

  essayTitle: 'Эссе и&nbsp;речь с&nbsp;оценкой',
  essayText: 'Примерный балл и&nbsp;правки прямо в&nbsp;вашем ответе.',
  essayLabel: 'Эссе с правкой в тексте, примерный балл 4,5 из 6 и совет по произношению',
  essayNote: '<b>Связка.</b> «Also» в&nbsp;начале фразы звучит разговорно, в&nbsp;эссе лучше «Moreover».',
  essayScore: '4,5',
  essayOutOf: 'из&nbsp;6 · примерно',
  stressTip: 'sta<u class="stress">ti</u>stics: ударение на&nbsp;второй слог',

  weakTitle: 'Слабые места',
  weakText: 'Точность по&nbsp;каждой теме и&nbsp;тренировка на&nbsp;своих ошибках.',
  weakLabel: 'Точность по темам и кнопка повторить мои ошибки',
  accuracy: 'Точность по&nbsp;темам',
  problemSolving: 'Задачи',
  monthStats: 'Октябрь · 9&nbsp;дней · 6&nbsp;ч 40&nbsp;мин',
  reviewMistakes: 'Повторить мои ошибки',
  mistakesCount: '12&nbsp;заданий',
  weakSpot: 'Слабое место',
  weakSpotName: 'Inference в&nbsp;Reading',

  // Карусель экзаменов. Готов только GRE; у остальных наклейка «скоро» (решение Даши 08.12.2026).
  examsTitle: 'Какой экзамен сдаёте?',
  examsSub: 'Все разделы и&nbsp;пробник с&nbsp;баллом по&nbsp;шкале экзамена.',
  back: 'Назад',
  vocabulary: 'Слова',
  overall: 'общий балл',
  satProgress: 'Math · вопрос 12 из&nbsp;22',
  soon: 'скоро',

  // «Скачать».
  getTitle: 'Скачать Tutorless',
  iphoneIpad: 'iPhone и&nbsp;iPad',
  macFile: 'Файл .dmg',
  miniApp: 'Мини-апп',
  appStoreAttrs: tileAttrs(downloads.appStore),
  appStoreSoon: soonMark(downloads.appStore, 'скоро'),
  googlePlayAttrs: tileAttrs(downloads.googlePlay),
  googlePlaySoon: soonMark(downloads.googlePlay, 'скоро'),
  macAttrs: tileAttrs(downloads.mac),
  macSoon: soonMark(downloads.mac, 'скоро'),
};

export type LandingTexts = Record<keyof typeof ru, string>;

const en: LandingTexts = {
  title: 'Tutorless — your exam, no tutor',
  description: 'Prepare for the GRE without a tutor: exam-style questions and every mistake explained in your language.',

  pageLang: 'en',
  homeHref: '/',
  brandLabel: 'Tutorless, home',
  langLabel: 'Language',
  ruCurrent: 'false',
  enCurrent: 'true',
  themeToLight: 'Light theme',
  themeToDark: 'Dark theme',
  signIn: 'Sign in',
  download: 'Download',

  heroTitle: 'GRE, TOEFL, SAT and GMAT prep without a&nbsp;tutor',
  heroTail: 'without a tutor',
  heroLede: 'Questions just like the real exam, with every mistake explained in&nbsp;your language.',
  examsLabel: 'Exams',
  start: 'Get started',
  motionPause: 'Pause animation',
  motionPlay: 'Play animation',
  heroStageLabel: 'A GRE Verbal question with the mistake explained, a practice test score and a word with its pronunciation',
  lucidShort: 'clear',
  practiceShort: 'Practice test',
  toeflBand: '5.5',
  ourEstimate: 'our estimate',
  questionCount: '3 of 10',
  check: 'Check',
  next: 'Next',
  wrong: 'Wrong',
  heroExplain: 'You need a word that means <mark>“just going through the motions”</mark>: <b>perfunctory</b>.',

  insideTitle: 'What’s inside Tutorless',
  mistakesTitle: 'Every mistake, explained',
  mistakesText: 'Why your answer was wrong and where the trap was, in&nbsp;your language.',
  mistakesLabel: 'A wrong answer and the explanation of why perfunctory is right',
  mistakesExplain: '“Dismissed in&nbsp;a&nbsp;single sentence” means the objections got handled <mark>in a rush</mark>.',
  mistakesTrap: '<b class="ink">Meticulous</b> sounds like praise, but nobody brushes off objections meticulously.',
  reviewTopic: 'Review this topic',
  reviewTopicName: 'Contrast after although',

  wordsTitle: 'Words in six steps',
  wordsText: 'Hear it, spot it, build it, write it, translate it, then say it out loud.',
  wordsLabel: 'The word lucid with pronunciation, meaning, an example and the six steps',
  wordsCount: 'Words · 8 of 12',
  lucidMeaning: 'clear and easy to understand',
  stepHear: 'Hear',
  stepSpot: 'Spot',
  stepBuild: 'Build',
  stepWrite: 'Write',
  stepTranslate: 'Translate',
  stepSay: 'Say',
  heard: 'Heard',
  buildWord: 'Build the word',

  mockTitle: 'Practice tests',
  mockText: 'Timed sections just like test day, with an estimated score at the end.',
  mockLabel: 'A timed GRE practice test and its estimated score',
  mockName: 'Practice test · GRE',
  mockProgress: 'Quant 2 · question 9 of 15',
  mockEssay: 'Essay',
  mockMark: 'Mark',
  mockSkip: 'Skip',
  mockResult: 'Result',
  mockNote: 'Essay 4.0, approx. Our estimate, not an official score',

  essayTitle: 'Essays and speaking, scored',
  essayText: 'An estimated score, plus edits right inside your answer.',
  essayLabel: 'An essay with an edit in the text, an estimated 4.5 out of 6 and a pronunciation tip',
  essayNote: '<b>Linking word.</b> “Also” at the start of a sentence sounds casual. In an essay, “Moreover” reads better.',
  essayScore: '4.5',
  essayOutOf: 'out of 6, approx.',
  stressTip: 'sta<u class="stress">ti</u>stics: stress the second syllable',

  weakTitle: 'Weak spots',
  weakText: 'Your accuracy on every topic, and drills built from your own mistakes.',
  weakLabel: 'Accuracy by topic and a button to review my mistakes',
  accuracy: 'Accuracy by topic',
  problemSolving: 'Problem Solving',
  monthStats: 'October · 9 days · 6 h 40 min',
  reviewMistakes: 'Review my mistakes',
  mistakesCount: '12 questions',
  weakSpot: 'Weak spot',
  weakSpotName: 'Inference in Reading',

  examsTitle: 'Which exam are you taking?',
  examsSub: 'Every section, plus practice tests scored on the real scale.',
  back: 'Back',
  vocabulary: 'Vocabulary',
  overall: 'overall',
  satProgress: 'Math · question 12 of 22',
  soon: 'soon',

  getTitle: 'Get Tutorless',
  iphoneIpad: 'iPhone and iPad',
  macFile: '.dmg download',
  miniApp: 'Mini app',
  appStoreAttrs: tileAttrs(downloads.appStore),
  appStoreSoon: soonMark(downloads.appStore, 'soon'),
  googlePlayAttrs: tileAttrs(downloads.googlePlay),
  googlePlaySoon: soonMark(downloads.googlePlay, 'soon'),
  macAttrs: tileAttrs(downloads.mac),
  macSoon: soonMark(downloads.mac, 'soon'),
};

export const landingTexts: Record<LandingLocale, LandingTexts> = { ru, en };
