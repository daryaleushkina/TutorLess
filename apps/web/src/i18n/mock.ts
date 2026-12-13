// Тексты пробника на языке интерфейса: вкладка «Экзамен» (X1), итог (X7) и разбор ошибок. Экраны самой попытки
// (X2–X6) — по-английски, как на экзамене, их тексты — в mock/examText.ts. Названия частей и мер — как на экзамене.
// Слова «бета» нет нигде (решение Даши 10.10.2026).

/** Дисклеймер ETS у экрана балла — дословно (docs/SCORING.md, §8). */
export const MOCK_DISCLAIMER = 'GRE® is a registered trademark of ETS. This product is not endorsed or approved by ETS.';
export const POWERPREP_URL = 'https://www.ets.org/gre/test-takers/general-test/prepare/powerprep.html';

const ruRules = new Intl.PluralRules('ru');
const ruWords = (n: number) => ({ one: 'слово', few: 'слова', many: 'слов', other: 'слова' } as Record<string, string>)[ruRules.select(n)]!;
const enOrdinal = new Intl.PluralRules('en', { type: 'ordinal' });
const ordinal = (n: number) => `${n}${({ one: 'st', two: 'nd', few: 'rd', other: 'th' } as Record<string, string>)[enOrdinal.select(n)]!}`;
/** Окно перцентилей ETS — «07.2022–06.2025»: месяц и год краёв даты договора (YYYY-MM-DD). */
const monthYear = (date: string) => `${date.slice(5, 7)}.${date.slice(0, 4)}`;

export interface MockDict {
  /** RU — «Пробный экзамен N» по порядку форм, EN — название формы с сервера. */
  formTitle: (n: number, serverTitle: string) => string;
  formMeta: (duration: string) => string;
  duration: (seconds: number) => string;
  startFull: string; startOne: string;
  continueTitle: string; continueNext: (part: string) => string; continueAction: string;
  replaceTitle: string; replaceText: string; replaceConfirm: string; replaceCancel: string;
  attemptScope: Record<'essay' | 'verbal' | 'quant', string>;
  estimate: string; noEstimate: string;
  /** Пробник в «Прогрессе» и «Всей истории» (#65): карточка последней оценки и блок попыток. */
  progressTitle: string; historyTitle: string;
  powerprep: string; loading: string; offlineText: string; failedTitle: string;
  likely: (n: number) => string;
  percentile: (low: number, high: number, windowStart: string, windowEnd: string) => string;
  correctOf: (correct: number, total: number) => string;
  withheld: Record<'both_sections_needed' | 'no_answers', string>;
  careless: string; showAnyway: string; repeat: string; note: string;
  essay: (words: number) => string;
  reviewMistakes: (n: number) => string; done: string; close: string;
  resultLoading: string; resultOfflineText: string; resultFailedTitle: string; sending: string;
  missingTitle: string; missingText: string; storageTitle: string; storageText: string;
  reviewLabel: (part: string, n: number) => string; nextMistake: string; toResult: string;
}

export const mockRu: MockDict = {
  formTitle: (n) => `Пробный экзамен ${n}`,
  formMeta: (duration) => `Пять частей, как в настоящем GRE · ${duration}`,
  duration: (seconds) => { const minutes = Math.max(1, Math.round(seconds / 60)); const hours = Math.floor(minutes / 60);
    return hours ? `${hours} ч ${minutes % 60} мин` : `${minutes} мин`; },
  startFull: 'Начать весь', startOne: 'Одна секция',
  continueTitle: 'Пробник не закончен', continueNext: (part) => `Вы остановились на части ${part}.`, continueAction: 'Продолжить',
  replaceTitle: 'Начать пробник заново?', replaceText: 'Незаконченная попытка закончится: пройденные части останутся в истории, остальные — без оценки.',
  replaceConfirm: 'Начать заново', replaceCancel: 'Отмена',
  attemptScope: { essay: 'эссе', verbal: 'Verbal', quant: 'Quant' },
  estimate: 'наша оценка', noEstimate: 'без оценки',
  progressTitle: 'Пробный экзамен', historyTitle: 'Пробные экзамены',
  powerprep: 'Официальный пробник POWERPREP', loading: 'Загружаем пробники',
  offlineText: 'Пробники загрузятся, когда сеть вернётся.', failedTitle: 'Не получилось загрузить пробники',
  likely: (n) => `скорее всего ${n}`,
  percentile: (low, high, start, end) => {
    const edge = (n: number) => n === 0 ? '< 1' : String(n);
    return `≈ ${low === high ? edge(low) : `${edge(low)}–${edge(high)}`}-й перцентиль по данным ETS (сдававшие ${monthYear(start)}–${monthYear(end)})`;
  },
  correctOf: (correct, total) => `${correct} из ${total} верно`,
  withheld: { both_sections_needed: 'Для оценки нужны обе секции', no_answers: 'Нет ответов — оценки нет' },
  careless: 'Ответы слишком быстрые или одинаковые подряд — такая оценка мало что скажет.', showAnyway: 'Всё равно показать',
  repeat: 'Вопросы уже знакомы — оценка завышена',
  note: 'Наша оценка, не официальная. Официальный балл даёт только ETS.',
  essay: (words) => `${words}\u00a0${ruWords(words)}`,
  reviewMistakes: (n) => `Разобрать ошибки · ${n}`, done: 'Готово', close: 'Закрыть итог',
  resultLoading: 'Считаем итог', resultOfflineText: 'Итог появится, когда сеть вернётся: ответы сохранены на устройстве.',
  resultFailedTitle: 'Не получилось загрузить итог', sending: 'Отправляем ответы…',
  missingTitle: 'Пробник не найден', missingText: 'Его нет ни на устройстве, ни на сервере. Начните новый на вкладке «Экзамен».',
  storageTitle: 'Пробники недоступны на этом устройстве', storageText: 'Браузер не дал сохранить ответы. Освободите место или разрешите данные сайта и откройте приложение снова.',
  reviewLabel: (part, n) => `${part} · вопрос ${n}`, nextMistake: 'Следующая ошибка', toResult: 'К итогу',
};

export const mockEn: MockDict = {
  formTitle: (_n, serverTitle) => serverTitle,
  formMeta: (duration) => `Five sections, like the real GRE · ${duration}`,
  duration: (seconds) => { const minutes = Math.max(1, Math.round(seconds / 60)); const hours = Math.floor(minutes / 60);
    return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`; },
  startFull: 'Start full test', startOne: 'One section',
  continueTitle: 'Practice test in progress', continueNext: (part) => `You stopped at ${part}.`, continueAction: 'Continue',
  replaceTitle: 'Start the practice test again?', replaceText: 'Your unfinished attempt will end: finished sections stay in your history, the rest won’t be scored.',
  replaceConfirm: 'Start again', replaceCancel: 'Cancel',
  attemptScope: { essay: 'essay', verbal: 'Verbal', quant: 'Quant' },
  estimate: 'our estimate', noEstimate: 'no estimate',
  progressTitle: 'Practice test', historyTitle: 'Practice tests',
  powerprep: 'Official POWERPREP practice test', loading: 'Loading practice tests',
  offlineText: 'Practice tests will load once you’re back online.', failedTitle: 'Couldn’t load practice tests',
  likely: (n) => `most likely ${n}`,
  percentile: (low, high, start, end) => {
    const edge = (n: number) => n === 0 ? '< 1st' : ordinal(n);
    return `≈ ${low === high ? edge(low) : `${edge(low)}–${edge(high)}`} percentile by ETS data (test takers ${monthYear(start)}–${monthYear(end)})`;
  },
  correctOf: (correct, total) => `${correct} of ${total} correct`,
  withheld: { both_sections_needed: 'Both sections are needed for a score', no_answers: 'No answers — no score' },
  careless: 'Answers were too fast or the same many times in a row, so this estimate says little.', showAnyway: 'Show anyway',
  repeat: 'You’ve seen these questions before — the estimate is inflated',
  note: 'Our estimate, not an official score. Only ETS gives official scores.',
  essay: (words) => `${words}\u00a0${words === 1 ? 'word' : 'words'}`,
  reviewMistakes: (n) => `Review mistakes · ${n}`, done: 'Done', close: 'Close results',
  resultLoading: 'Calculating your results', resultOfflineText: 'Results will appear once you’re back online: your answers are saved on this device.',
  resultFailedTitle: 'Couldn’t load results', sending: 'Sending your answers…',
  missingTitle: 'Practice test not found', missingText: 'It isn’t on this device or on the server. Start a new one on the Exam tab.',
  storageTitle: 'Practice tests are unavailable on this device', storageText: 'The browser didn’t let us save your answers. Free up space or allow site data, then reopen the app.',
  reviewLabel: (part, n) => `${part} · question ${n}`, nextMistake: 'Next mistake', toResult: 'To results',
};
