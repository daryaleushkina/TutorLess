// Тексты эссе с оценкой (X8–X10) на языке интерфейса: карточка и «Мои эссе» на вкладке «Экзамен», выбор темы, письмо,
// оценка, правка абзаца и оценка эссе пробника. Задание и текст эссе — по-английски, как на экзамене.
// Не пишем «балл GRE», «официальный» и не называем оценщика (модель, ИИ, ETS): оценка — «тренировочная, не балл ETS»
// (задание 2026-12-10-essay-native-brief, «Тексты»).
import type { EssayTipKind } from '@greprep/api-client';
import { en, ru, type Plural } from './plural';

/** Название задания — как на экзамене, в обоих языках интерфейса. */
export const ESSAY_TASK = 'Analyze an Issue';

const nb = '\u00a0';
/** «Осталась 1», «осталось 17»: глагол согласуется с числом. */
const leftRu = (n: number, capital: boolean) => `${capital ? 'О' : 'о'}стал${n % 10 === 1 && n % 100 !== 11 ? 'ась' : 'ось'} ${n}`;

export interface EssayDict {
  card: string; minutes: string; quotaOf: (remaining: number, limit: number) => string; quotaLeft: string;
  mine: string; mock: string; draft: string; noScore: string; about: string;
  timer: string; timerHint: string; random: string; own: string; ownClaim: string; ownInstructions: string; pool: string; ownStart: string;
  noTopics: string; topicsLoading: string; topicsOffline: string; topicsFailed: string; startFailed: string; startOffline: string;
  close: string; field: string; words: Plural; timeLeft: (minutes: number) => string; timeUp: string;
  /** Удаление эссе тренировки (#78, решение Даши 14.12.2026): окно подтверждения, у пустого черновика — без окна. */
  remove: { label: string; title: string; text: string; textScored: string; confirm: string; cancel: string; evaluating: string; offline: string; failed: string };
  submit: string; willRemain: (remaining: number, limit: number, date: string) => string;
  offline: string; saveFailed: string; localFailed: string; waitLong: string; evaluating: string; readOnly: string; scoring: string; scoringText: string;
  /** Текст разошёлся на двух устройствах (решение Даши 10.12.2026): плашка и выбор версии. */
  conflict: { title: string; text: (there: number, here: number) => string; preview: string; theirs: string; mine: string };
  loading: string; loadOffline: string; loadFailed: string; missing: string;
  /** Найденная служебная пометка (ревью s2b п. 3): что убрать из текста; у пробника — что не учтено в оценке. */
  /** ignored — строка вокруг фрагмента: сам фрагмент экран выводит на языке эссе (lang="en"). */
  metaTextOf: (fragment: string) => string; ignored: { before: string; after: string };
  errors: { tooShort: string; metaText: string; limit: (date: string | undefined) => string; unavailable: string; failed: string; busy: string; readOnly: string; offline: string; other: string };
  scoreTitle: (words: number, mock: boolean) => string; tipsTitle: (n: number) => string; kinds: Record<EssayTipKind, string>;
  paragraph: (n: number) => string; more: Plural; bandTitle: string; closer: string;
  bandLabel: (low: string, high: string, nearest: string) => string; practice: string;
  overTime: (minutes: number | undefined) => string; quota: (remaining: number, limit: number, date: string) => string;
  yourText: string; legend: string; tipMark: (n: number) => string; done: string; rewrite: string; closeScore: string; rewrites: string;
  backToTips: string; editTitle: string; tipOf: (tip: number, paragraph: number) => string; howto: string;
  selected: (paragraph: number) => string; editing: (paragraph: number, tip: number | undefined) => string; editParagraph: (paragraph: number) => string;
  paragraphWords: Plural; check: string; checking: string; cost: (remaining: number, limit: number) => string;
  resultTitle: (paragraph: number) => string; applied: Record<'yes' | 'partly' | 'no', string>; noRescore: string; was: string; became: string; another: string;
  evaluate: (remaining: number | undefined, limit: number) => string; openScore: string; bandLine: (range: string, nearest: string) => string;
}

const wordsEn = en(`#${nb}word`, `#${nb}words`);
const wordsRu = ru({ one: '#\u00a0слово', few: '#\u00a0слова', many: '#\u00a0слов', other: '#\u00a0слова' });
const minutesRu = ru({ one: '#\u00a0минуту', few: '#\u00a0минуты', many: '#\u00a0минут', other: '#\u00a0минуты' });

export const essayRu: EssayDict = {
  card: 'Эссе', minutes: `30${nb}минут`, quotaOf: (remaining, limit) => `${remaining}${nb}из${nb}${limit}`, quotaLeft: 'оценок осталось',
  mine: 'Мои эссе', mock: 'Пробник', draft: 'черновик', noScore: 'без оценки', about: 'примерно',
  timer: `Таймер 30${nb}минут`, timerHint: 'Как на экзамене. Когда время выйдет, можно дописать\u00a0— в оценке будет пометка.',
  random: 'Случайная тема', own: 'Вставить свою тему', ownClaim: 'Утверждение', ownInstructions: 'Инструкция\u00a0— по желанию',
  pool: 'Пул тем ETS', ownStart: 'Писать на эту тему',
  noTopics: 'Темы скоро появятся', topicsLoading: 'Загружаем темы', topicsOffline: 'Темы загрузятся, когда сеть вернётся.',
  topicsFailed: 'Не получилось загрузить темы',
  startFailed: 'Не получилось начать эссе. Попробуйте ещё раз.', startOffline: 'Нет сети\u00a0— начать эссе можно, когда она вернётся.',
  remove: {
    label: 'Удалить эссе', title: 'Удалить эссе?', text: 'Текст эссе удалится насовсем.',
    textScored: 'Эссе, его оценка и советы удалятся насовсем. Потраченная оценка не вернётся.', confirm: 'Удалить', cancel: 'Отмена',
    evaluating: 'Эссе сейчас оценивается\u00a0— удалить его можно после оценки', offline: 'Нет сети\u00a0— удалить эссе можно, когда сеть вернётся',
    failed: 'Не получилось удалить. Попробуйте ещё раз.',
  },
  close: 'Закрыть эссе', field: 'Текст эссе', words: wordsRu, timeLeft: (minutes) => `Осталось ${minutes}${nb}мин`, timeUp: 'Время вышло',
  submit: 'Отправить на оценку',
  willRemain: (remaining, limit, date) => `Останется ${remaining}${nb}из${nb}${limit} оценок до${nb}${date}`,
  offline: 'Нет сети\u00a0— текст сохранён на устройстве и уйдёт на сервер сам.',
  saveFailed: 'Не получилось сохранить на сервере\u00a0— текст остался на устройстве. Попробуем снова, когда вы продолжите.',
  localFailed: 'Не получилось сохранить текст на\u00a0устройстве. Не закрывайте экран, пока он не уйдёт на\u00a0сервер.',
  conflict: {
    title: 'Эссе изменено на другом устройстве',
    text: (there, here) => `Там${nb}— ${wordsRu(there)}, здесь${nb}— ${wordsRu(here)}. Какой текст оставить? Другой не сохранится.`,
    preview: 'Та версия:', theirs: 'Взять ту версию', mine: 'Оставить мою',
  },
  waitLong: 'Оценка идёт дольше обычного. Загляните позже\u00a0— она появится в «Моих эссе».', evaluating: 'оценивается',
  readOnly: 'Эссе пробника\u00a0— только для чтения.',
  scoring: 'Читаем эссе…', scoringText: `Обычно это 10–30${nb}секунд. Экран можно закрыть: оценка появится в «Моих эссе».`,
  loading: 'Загружаем эссе', loadOffline: 'Эссе загрузится, когда сеть вернётся.', loadFailed: 'Не получилось загрузить эссе',
  missing: 'Эссе не найдено',
  metaTextOf: (fragment) => `Уберите из текста пометку об оценке: «${fragment}»${nb}— при проверке её не учитываем`,
  ignored: { before: 'Фраза «', after: `» не учтена${nb}— это пометка об оценке, а не часть эссе` },
  errors: {
    tooShort: `Для оценки нужно хотя бы 50${nb}слов`,
    metaText: 'Уберите из текста пометки об оценке\u00a0— при проверке их не учитываем',
    limit: (date) => date === undefined ? 'Оценки на этот месяц закончились' : `Оценки на этот месяц закончились\u00a0— новые будут ${date}`,
    unavailable: 'Оценка сейчас недоступна\u00a0— текст сохранён, попробуйте позже',
    failed: 'Не удалось оценить\u00a0— оценка не потрачена, попробуйте ещё раз',
    busy: 'Уже оцениваются два эссе\u00a0— дождитесь их, оценка не потрачена',
    readOnly: 'Эссе пробника не правится',
    offline: 'Нет сети\u00a0— текст сохранён, отправьте его, когда сеть вернётся',
    other: 'Не получилось. Попробуйте ещё раз.',
  },
  scoreTitle: (words, mock) => `${mock ? 'Эссе пробника' : 'Эссе'} · ${wordsRu(words)}`,
  tipsTitle: (n) => ['Советов нет', 'Один совет', 'Два совета', 'Три совета'][n] ?? 'Советы',
  kinds: { argument: 'Аргумент', coherence: 'Связность', language: 'Язык' },
  paragraph: (n) => `абзац${nb}${n}`,
  more: ru({ one: `Ещё #${nb}место\u00a0— найдите сами`, few: `Ещё #${nb}места\u00a0— найдите сами`, many: `Ещё #${nb}мест\u00a0— найдите сами`, other: `Ещё #${nb}места\u00a0— найдите сами` }),
  bandTitle: 'Оценка', closer: `ближе к${nb}`,
  bandLabel: (low, high, nearest) => low === high ? `Оценка примерно ${low} из${nb}6` : `Оценка примерно от${nb}${low} до${nb}${high} из${nb}6, ближе к${nb}${nearest}`,
  practice: 'Тренировочная оценка, не\u00a0балл ETS',
  overTime: (minutes) => minutes === undefined ? `Писали дольше 30${nb}минут` : `Писали ${minutesRu(minutes)}\u00a0— дольше 30`,
  quota: (remaining, limit, date) => `${leftRu(remaining, true)} из${nb}${limit} оценок до${nb}${date}`,
  yourText: 'Ваш текст', legend: 'номер в\u00a0кружке\u00a0— номер совета', tipMark: (n) => `совет ${n}`,
  done: 'Готово', rewrite: 'Переписать абзац', closeScore: 'Закрыть оценку', rewrites: 'Проверенные абзацы',
  backToTips: 'Назад к\u00a0советам', editTitle: 'Переписать абзац', tipOf: (tip, paragraph) => `Совет ${tip} · абзац${nb}${paragraph}`,
  howto: 'Правьте прямо в\u00a0тексте. Другой абзац\u00a0— нажмите на\u00a0него.',
  selected: (paragraph) => `выбран абзац${nb}${paragraph}`,
  editing: (paragraph, tip) => `Абзац${nb}${paragraph}${tip === undefined ? '' : ` · совет ${tip}`} · правите сейчас`,
  editParagraph: (paragraph) => `Править абзац${nb}${paragraph}`,
  paragraphWords: ru({ one: '#\u00a0слово в\u00a0абзаце', few: '#\u00a0слова в\u00a0абзаце', many: '#\u00a0слов в\u00a0абзаце', other: '#\u00a0слова в\u00a0абзаце' }),
  check: 'Проверить абзац', checking: 'Проверяем абзац…',
  cost: (remaining, limit) => `Проверка займёт 1${nb}из${nb}${limit} оценок\u00a0— останется ${remaining}`,
  resultTitle: (paragraph) => `Абзац${nb}${paragraph} · было и${nb}стало`,
  applied: { yes: 'Совет учтён', partly: 'Совет учтён частично', no: 'Совет пока не учтён' },
  noRescore: 'Балл не\u00a0пересчитываем: это проверка совета, а\u00a0не\u00a0новая оценка.',
  was: 'было', became: 'стало', another: 'Другой абзац',
  evaluate: (remaining, limit) => remaining === undefined ? 'Оценить эссе' : `Оценить эссе · ${leftRu(remaining, false)} из${nb}${limit}`,
  openScore: 'Советы и текст эссе',
  bandLine: (range, nearest) => `примерно ${range} · ближе к${nb}${nearest}`,
};

const minutesEn = en(`#${nb}minute`, `#${nb}minutes`);

export const essayEn: EssayDict = {
  card: 'Essay', minutes: `30${nb}min`, quotaOf: (remaining, limit) => `${remaining}${nb}of${nb}${limit}`, quotaLeft: 'scores left',
  mine: 'My essays', mock: 'Practice test', draft: 'draft', noScore: 'not scored', about: 'about',
  timer: `30-minute timer`, timerHint: 'Like the real test. When time runs out, you can keep writing\u00a0— the score will note it.',
  random: 'Random topic', own: 'Paste your own topic', ownClaim: 'Statement', ownInstructions: 'Instructions\u00a0— optional',
  pool: 'ETS topic pool', ownStart: 'Write on this topic',
  noTopics: 'Topics are coming soon', topicsLoading: 'Loading topics', topicsOffline: 'Topics will load once you’re back online.',
  topicsFailed: 'Couldn’t load topics',
  startFailed: 'Couldn’t start the essay. Please try again.', startOffline: 'No connection\u00a0— you can start once it’s back.',
  remove: {
    label: 'Delete essay', title: 'Delete this essay?', text: 'The essay text will be deleted for good.',
    textScored: 'The essay, its score and tips will be deleted for good. The score you used won’t come back.', confirm: 'Delete', cancel: 'Cancel',
    evaluating: 'This essay is being scored\u00a0— you can delete it once that’s done', offline: 'No connection\u00a0— you can delete the essay once you’re back online',
    failed: 'Couldn’t delete it. Please try again.',
  },
  close: 'Close essay', field: 'Essay text', words: wordsEn, timeLeft: (minutes) => `${minutes}${nb}min left`, timeUp: 'Time’s up',
  submit: 'Get a score',
  willRemain: (remaining, limit, date) => `${remaining}${nb}of${nb}${limit} scores will be left until ${date}`,
  offline: 'No connection\u00a0— your text is saved on this device and will be sent by itself.',
  saveFailed: 'Couldn’t save to the server\u00a0— your text is still on this device. We’ll try again as you keep writing.',
  localFailed: 'Couldn’t save the text on this device. Keep this screen open until it’s sent to the server.',
  conflict: {
    title: 'This essay was changed on another device',
    text: (there, here) => `There: ${wordsEn(there)}, here: ${wordsEn(here)}. Which text should stay? The other one won’t be kept.`,
    preview: 'That version:',
    theirs: 'Use that version', mine: 'Keep mine',
  },
  waitLong: 'Scoring is taking longer than usual. Check back later\u00a0— it will appear in My essays.', evaluating: 'being scored',
  readOnly: 'Practice test essay\u00a0— read only.',
  scoring: 'Reading your essay…', scoringText: `This usually takes 10–30${nb}seconds. You can close this screen: the score will appear in My essays.`,
  loading: 'Loading the essay', loadOffline: 'The essay will load once you’re back online.', loadFailed: 'Couldn’t load the essay',
  missing: 'Essay not found',
  metaTextOf: (fragment) => `Remove the scoring note from your text: “${fragment}”${nb}— we don’t count it when scoring`,
  ignored: { before: '“', after: `” wasn’t counted${nb}— it’s a scoring note, not part of the essay` },
  errors: {
    tooShort: `A score needs at least 50${nb}words`,
    metaText: 'Remove the scoring notes from the text\u00a0— they are not taken into account',
    limit: (date) => date === undefined ? 'You’ve used this month’s scores' : `You’ve used this month’s scores\u00a0— new ones arrive on ${date}`,
    unavailable: 'Scoring isn’t available right now\u00a0— your text is saved, try again later',
    failed: 'Couldn’t score it\u00a0— no score was used, please try again',
    busy: 'Two essays are already being scored\u00a0— wait for them, no score was used',
    readOnly: 'A practice test essay can’t be edited',
    offline: 'No connection\u00a0— your text is saved, send it once you’re back online',
    other: 'Something went wrong. Please try again.',
  },
  scoreTitle: (words, mock) => `${mock ? 'Practice test essay' : 'Essay'} · ${words}${nb}${words === 1 ? 'word' : 'words'}`,
  tipsTitle: (n) => ['No tips this time', 'One tip', 'Two tips', 'Three tips'][n] ?? 'Tips',
  kinds: { argument: 'Argument', coherence: 'Coherence', language: 'Language' },
  paragraph: (n) => `paragraph${nb}${n}`,
  more: en(`#${nb}more\u00a0— find it yourself`, `#${nb}more\u00a0— find them yourself`),
  bandTitle: 'Score', closer: `closer to${nb}`,
  bandLabel: (low, high, nearest) => low === high ? `Score about ${low} out of 6` : `Score about ${low} to ${high} out of 6, closer to ${nearest}`,
  practice: 'A practice estimate, not an ETS score',
  overTime: (minutes) => minutes === undefined ? 'Written in more than 30 minutes' : `Written in ${minutesEn(minutes)}\u00a0— over 30`,
  quota: (remaining, limit, date) => `${remaining} of ${limit} scores left until ${date}`,
  yourText: 'Your text', legend: 'circled number\u00a0= tip number', tipMark: (n) => `tip ${n}`,
  done: 'Done', rewrite: 'Rewrite a paragraph', closeScore: 'Close the score', rewrites: 'Checked paragraphs',
  backToTips: 'Back to tips', editTitle: 'Rewrite a paragraph', tipOf: (tip, paragraph) => `Tip ${tip} · paragraph${nb}${paragraph}`,
  howto: 'Edit right in the text. To pick another paragraph, tap it.',
  selected: (paragraph) => `paragraph${nb}${paragraph} selected`,
  editing: (paragraph, tip) => `Paragraph${nb}${paragraph}${tip === undefined ? '' : ` · tip ${tip}`} · editing now`,
  editParagraph: (paragraph) => `Edit paragraph${nb}${paragraph}`,
  paragraphWords: en(`#${nb}word in this paragraph`, `#${nb}words in this paragraph`),
  check: 'Check the paragraph', checking: 'Checking the paragraph…',
  cost: (remaining, limit) => `The check uses 1${nb}of${nb}${limit} scores\u00a0— ${remaining} will be left`,
  resultTitle: (paragraph) => `Paragraph${nb}${paragraph} · before and after`,
  applied: { yes: 'Tip applied', partly: 'Tip partly applied', no: 'Tip not applied yet' },
  noRescore: 'We don’t rescore the essay: this checks the tip, it isn’t a new score.',
  was: 'before', became: 'after', another: 'Another paragraph',
  evaluate: (remaining, limit) => remaining === undefined ? 'Score the essay' : `Score the essay · ${remaining} of ${limit} left`,
  openScore: 'Tips and essay text',
  bandLine: (range, nearest) => `about ${range} · closer to${nb}${nearest}`,
};
