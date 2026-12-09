// Тексты «Учить слова» (решения Даши 07.12.2026 и 09.12.2026; макеты design/night-studio/screens/w.js и wl.js). Сроков
// и этапов памяти нет. Часть 2 — звук и голос: «послушать», диктант (W14), «сказать вслух» (W15–W16), переключатели W9.
import { en, ru, type Plural } from './plural';

export interface LearnDict {
  /** W1: «12 слов на сегодня» — число крупно, хвост — этой строкой. */
  todayDue: Plural;
  todayNew: string; todayNewNote: string; todayUnfinished: string;
  start: string; continue: string;
  title: string; back: string;
  /** Лид W9; speak — есть ли «сказать вслух» (в мини-аппе нет). */
  lead: (speak: boolean) => string;
  /** W9: «10 слов» — число крупно, единица — этой строкой. */
  wordsUnit: Plural;
  /** Состав занятия (W9) с числом «на сегодня» из W1: «5 из 12 на сегодня и 5 новых». */
  composition: (fresh: number, familiar: number, due: number) => string;
  how: string; todayLoading: string; todayFailed: string; noWords: string; startOffline: string; startFailed: string;
  howTitle: string; howLead: (speak: boolean) => string; howNote: (speak: boolean) => string;
  /** Шаги W21; последний — «Сказать», без распознавания речи его нет. */
  steps: readonly { title: string; text: string }[];
  startWith: (count: string) => string;
  label: string; close: string; wordOf: (word: number, words: number) => string; offline: string;
  wordRemoved: string; undo: string; erase: string; learnedList: string; closeSummary: string; learnNoCard: string;
  finishedAlready: string; summaryLoading: string; summaryOffline: string;
  missingTitle: string; missingText: string; storageText: string; loading: string; failedTitle: string; offlineText: string;
  newWord: string; known: string; next: string; check: string; dontKnow: string; finish: string;
  tasks: Record<'choose_translation' | 'choose_definition' | 'fill_sentence' | 'choose_synonym' | 'assemble_letters' | 'write_meaning' | 'dictation' | 'translate_to_en' | 'translate_to_ru' | 'assemble_phrase' | 'speak', string>;
  /** Переключатели старта W9. */
  soundSwitch: string; soundSwitchNote: string; micSwitch: string; micSwitchNote: string;
  /** «Послушать»: слово, значение, пример; медленно; звук не достать. */
  listenWord: (lemma: string) => string; listenDefinition: string; listenExample: string; listenSlow: string; listenAgain: string; slow: string;
  soundOffline: string; soundFailed: string; autoplayBlocked: string; dictationPlaceholder: string;
  /** Диктант без звука (нет файла и сети) пишется по значению. */
  dictationNoSound: string;
  /** «Сказать вслух» W15–W16. */
  speakPress: string; speakListening: string; speakAgain: string; speakHeard: string; speakSilence: string;
  speakRecognized: string; speakNote: string; speakCant: string; speakSkip: string; speakSample: string; speakOff: string;
  speakNotStarted: string; speakOffline: string; micSay: string; micStop: string; micAgain: string;
  /** Кавычки по языку интерфейса (DESIGN.md, «Правило ёлочек»). */
  quote: (text: string) => string;
  options: string; gap: string; meaning: string; synonyms: string; antonyms: string;
  right: string; wrong: string; reveal: string; rightDot: string; wrongDot: string; revealColon: string; means: string; answer: string; accepted: string; repeat: string;
  letters: string; collected: (letters: string, left: number) => string;
  word: string; translation: string; hint: string; hintNote: string;
  almost: string; almostExtra: string; almostMissing: string; almostBoth: string;
  youWrote: string; extra: string; missing: string; diff: (target: string, extra: string, missing: string) => string;
  rewrite: string; rewriteMismatch: string;
  phrase: string; phraseTiles: string; removeTile: (tile: string) => string; phraseEmpty: string;
  learnedUnit: Plural; nothingLearned: string; nothingLearnedNote: string;
  duration: (minutes: number) => string; firstTry: (learned: number) => string;
  again: string; alreadyKnown: string; more: string; done: string; moreFailed: string;
  learn: string; learnAdded: string; learnFailed: string; learnOffline: string; markedKnown: string;
}

const minutesRu = ru({ one: '#\u00a0минуту', few: '#\u00a0минуты', many: '#\u00a0минут', other: '#\u00a0минуты' });

export const learnRu: LearnDict = {
  todayDue: ru({ one: 'слово на\u00a0сегодня', few: 'слова на\u00a0сегодня', many: 'слов на\u00a0сегодня', other: 'слова на\u00a0сегодня' }),
  todayNew: 'Новые слова', todayNewNote: 'Повторять сегодня нечего\u00a0— самое время выучить новые.',
  todayUnfinished: 'Занятие не\u00a0закончено',
  start: 'Начать', continue: 'Продолжить',
  title: 'Учить слова', back: 'Назад к\u00a0словам',
  lead: (speak) => speak ? 'Новое слово\u00a0— сначала знакомство, потом узнать, собрать, написать, перевести и\u00a0сказать вслух.'
    : 'Новое слово\u00a0— сначала знакомство, потом узнать, собрать, написать и\u00a0перевести.',
  wordsUnit: ru({ one: 'слово', few: 'слова', many: 'слов', other: 'слова' }),
  composition: (fresh, familiar, due) => [
    familiar && (due > familiar ? `${familiar} из\u00a0${due} на\u00a0сегодня` : `${familiar}\u00a0${ru({ one: 'знакомое', few: 'знакомых', many: 'знакомых', other: 'знакомых' })(familiar)}`),
    fresh && `${fresh}\u00a0${ru({ one: 'новое', few: 'новых', many: 'новых', other: 'новых' })(fresh)}`].filter(Boolean).join(' и\u00a0'),
  how: 'Как проходит занятие', todayLoading: 'Считаем слова…', todayFailed: 'Не получилось загрузить слова на\u00a0сегодня.',
  noWords: 'Слов для занятия пока нет.', startOffline: 'Нет сети\u00a0— начать получится, когда она появится.',
  startFailed: 'Не получилось начать занятие. Попробуйте ещё раз.',
  howTitle: 'Как проходит занятие', howLead: (speak) => `Новое слово проходит ${speak ? 'шесть' : 'пять'} шагов. Ошиблись\u00a0— шаг вернётся в\u00a0конце занятия.`,
  howNote: (speak) => speak ? 'Знакомые слова начинают сразу с\u00a0шага «Узнать». Без звука диктанта не\u00a0будет, без микрофона\u00a0— шага «Сказать».'
    : 'Знакомые слова начинают сразу с\u00a0шага «Узнать». Без звука диктанта не\u00a0будет.',
  steps: [
    { title: 'Познакомиться', text: 'Слово, перевод, значение и\u00a0пример\u00a0— с\u00a0озвучкой, можно медленно' },
    { title: 'Узнать', text: 'Выбрать из\u00a0четырёх: перевод, определение, синоним или слово в\u00a0пропуск' },
    { title: 'Собрать', text: 'Сложить слово из\u00a0букв\u00a0— только для новых слов' },
    { title: 'Написать', text: 'Слово по\u00a0значению или на\u00a0слух. Опечатку в\u00a0одну букву покажем по\u00a0буквам' },
    { title: 'Перевести', text: 'Слово на\u00a0русский или на\u00a0английский, иногда\u00a0— короткую фразу' },
    { title: 'Сказать', text: 'Вслух в\u00a0микрофон\u00a0— проверим, узнаётся\u00a0ли слово. Это не\u00a0оценка' },
  ],
  startWith: (count) => `Начать · ${count}`,
  label: 'Учить слова', close: 'Закрыть занятие',
  wordOf: (word, words) => `Слово ${word} из\u00a0${words}`,
  finishedAlready: 'Занятие уже закончено', summaryLoading: 'Загружаем итог…', summaryOffline: 'Итог появится, когда будет сеть.',
  wordRemoved: 'Слово убрано', undo: 'Вернуть', erase: 'Стереть букву', learnedList: 'Слова в\u00a0копилке', closeSummary: 'Закрыть',
  learnNoCard: 'Этого слова пока нет в\u00a0занятиях\u00a0— у\u00a0него ещё нет карточки.',
  offline: 'Нет сети\u00a0— ответы сохранятся и\u00a0уйдут сами.',
  missingTitle: 'Занятия нет на\u00a0этом устройстве', missingText: 'Начните новое на\u00a0вкладке «Слова».',
  storageText: 'Не получилось сохранить занятие на\u00a0устройстве. Освободите место и\u00a0попробуйте снова.', loading: 'Загружаем занятие…', failedTitle: 'Не получилось загрузить занятие', offlineText: 'Занятие загрузится, когда сеть вернётся.',
  newWord: 'Новое слово', known: 'Уже знаю', next: 'Дальше', check: 'Проверить', dontKnow: 'Не знаю', finish: 'К итогу',
  tasks: {
    choose_translation: 'Выберите перевод', choose_definition: 'Выберите определение', fill_sentence: 'Какое слово подходит?',
    choose_synonym: 'Подберите синоним', assemble_letters: 'Соберите слово', write_meaning: 'Напишите слово по-английски',
    translate_to_en: 'Напишите по-английски', translate_to_ru: 'Переведите на\u00a0русский', assemble_phrase: 'Переведите фразу',
    dictation: 'Напишите, что услышали', speak: 'Скажите вслух',
  },
  soundSwitch: 'Звук', soundSwitchNote: 'Слово звучит само, в\u00a0занятии есть диктант',
  micSwitch: 'Микрофон', micSwitchNote: 'Попросим сказать слово вслух',
  listenWord: (lemma) => `Послушать ${lemma}`, listenDefinition: 'Послушать определение', listenExample: 'Послушать пример',
  listenSlow: 'послушать медленно', listenAgain: 'Послушать слово', slow: '0,5×',
  soundOffline: 'Без сети звука нет', soundFailed: 'Звук не\u00a0загрузился', autoplayBlocked: 'Нажмите, чтобы послушать',
  dictationPlaceholder: 'Слово по-английски',
  dictationNoSound: 'Звук не\u00a0загрузился\u00a0— напишите слово по\u00a0значению.',
  speakPress: 'Нажмите и\u00a0скажите', speakListening: 'Слушаем…', speakAgain: 'Ещё раз', speakHeard: 'Услышано:',
  speakSilence: 'Ничего не\u00a0расслышали\u00a0— скажите погромче и\u00a0ближе к\u00a0микрофону.', speakRecognized: 'Узнали:', speakNote: 'Микрофон иногда слышит не\u00a0то, что сказано,\u00a0— это не\u00a0ошибка.',
  speakCant: 'Не могу говорить сейчас', speakSkip: 'Пропустить', speakSample: 'Образец',
  speakOff: 'Микрофон недоступен\u00a0— шаги «Сказать» в\u00a0этом занятии пропустим.',
  speakNotStarted: 'Разрешите доступ к\u00a0микрофону и\u00a0нажмите ещё раз.', speakOffline: 'Без сети распознавание не\u00a0работает\u00a0— нажмите, когда сеть появится.',
  micSay: 'Сказать слово', micStop: 'Остановить запись', micAgain: 'Сказать ещё раз', quote: (text) => `«${text}»`,
  options: 'Варианты', gap: 'пропуск', meaning: 'Значение', synonyms: 'Синонимы', antonyms: 'Антонимы',
  right: 'Верно', wrong: 'Неверно', reveal: 'Запомните', rightDot: 'Верно.', wrongDot: 'Неверно.', revealColon: 'Запомните:', means: 'значит', answer: 'Правильно:', accepted: 'Принимаем:',
  repeat: 'Шаг вернётся в\u00a0конце занятия.',
  letters: 'Буквы', collected: (letters, left) => letters ? `Собрано: ${letters}, осталось букв: ${left}` : `Осталось букв: ${left}`,
  word: 'Слово', translation: 'Перевод', hint: 'Подсказать букву', hintNote: 'С\u00a0подсказкой шаг вернётся в\u00a0конце занятия.',
  almost: 'Почти.', almostExtra: 'Одна буква лишняя.', almostMissing: 'Одной буквы не\u00a0хватает.', almostBoth: 'Одна буква лишняя, одной не\u00a0хватает.',
  youWrote: 'Вы написали', extra: 'лишняя', missing: 'пропущена',
  diff: (target, extra, missing) => [`Верно: ${target}`, extra && `Лишняя буква ${extra}`, missing && `Пропущена буква ${missing}`].filter(Boolean).join('. '),
  rewrite: 'Перепишите слово', rewriteMismatch: 'Пока не\u00a0совпадает\u00a0— сверьтесь с\u00a0буквами выше.',
  phrase: 'Ваш перевод', phraseTiles: 'Слова', removeTile: (tile) => `Убрать «${tile}»`, phraseEmpty: 'Нажимайте слова по\u00a0порядку',
  learnedUnit: ru({ one: 'слово в\u00a0копилке', few: 'слова в\u00a0копилке', many: 'слов в\u00a0копилке', other: 'слова в\u00a0копилке' }),
  nothingLearned: 'Занятие пройдено', nothingLearnedNote: 'Слова с\u00a0ошибками вернутся в\u00a0следующих занятиях.',
  duration: (minutes) => minutes < 1 ? 'Меньше чем за\u00a0минуту' : `За\u00a0${minutesRu(minutes)}`, firstTry: (learned) => learned === 1 ? 'с\u00a0первого верного ответа' : 'каждое\u00a0— с\u00a0первого верного ответа',
  again: 'Вернутся в\u00a0следующих занятиях', alreadyKnown: 'Уже знали', more: 'Ещё занятие', done: 'Готово',
  moreFailed: 'Не получилось начать новое занятие. Попробуйте ещё раз.',
  learn: 'Учить', learnAdded: 'Добавили\u00a0— слово придёт в\u00a0следующем занятии.', learnFailed: 'Не получилось добавить слово. Попробуйте ещё раз.',
  learnOffline: 'Нет сети\u00a0— добавить слово получится, когда она появится.', markedKnown: 'Вы отметили, что знаете это слово.',
};

export const learnEn: LearnDict = {
  todayDue: en('word for today', 'words for today'),
  todayNew: 'New words', todayNewNote: 'Nothing to review today\u00a0— a good time to learn new ones.',
  todayUnfinished: 'Session not finished',
  start: 'Start', continue: 'Continue',
  title: 'Learn words', back: 'Back to words',
  lead: (speak) => speak ? 'A new word starts with an introduction, then you recognize it, build it, write it, translate it and say it aloud.'
    : 'A new word starts with an introduction, then you recognize it, build it, write it and translate it.',
  wordsUnit: en('word', 'words'),
  composition: (fresh, familiar, due) => [familiar && (due > familiar ? `${familiar} of\u00a0${due} for today` : `${familiar}\u00a0familiar`),
    fresh && `${fresh}\u00a0new`].filter(Boolean).join(' and '),
  how: 'How a session works', todayLoading: 'Counting words…', todayFailed: 'Couldn’t load today’s words.',
  noWords: 'No words for a session yet.', startOffline: 'No connection\u00a0— you can start once it’s back.',
  startFailed: 'Couldn’t start the session. Please try again.',
  howTitle: 'How a session works', howLead: (speak) => `A new word goes through ${speak ? 'six' : 'five'} steps. Make a mistake and the step comes back at the end of the session.`,
  howNote: (speak) => speak ? 'Familiar words start right at “Recognize”. Without sound there’s no dictation; without a microphone, no “Say”.'
    : 'Familiar words start right at “Recognize”. Without sound there’s no dictation.',
  steps: [
    { title: 'Meet', text: 'The word, its translation, meaning and an example\u00a0— with audio, slow if you like' },
    { title: 'Recognize', text: 'Pick one of four: the translation, definition, synonym or the word for a blank' },
    { title: 'Build', text: 'Put the word together from letters\u00a0— new words only' },
    { title: 'Write', text: 'Type the word from its meaning or by ear. We show a one-letter typo letter by letter' },
    { title: 'Translate', text: 'The word into Russian or English, sometimes a short phrase' },
    { title: 'Say', text: 'Out loud into the microphone\u00a0— we check that the word is recognized. It isn’t graded' },
  ],
  startWith: (count) => `Start · ${count}`,
  label: 'Learn words', close: 'Close session',
  wordOf: (word, words) => `Word ${word} of\u00a0${words}`,
  finishedAlready: 'This session is already finished', summaryLoading: 'Loading the summary…', summaryOffline: 'The summary will appear once you’re online.',
  wordRemoved: 'Word removed', undo: 'Undo', erase: 'Erase a letter', learnedList: 'Words banked', closeSummary: 'Close',
  learnNoCard: 'This word isn’t in sessions yet\u00a0— it has no card.',
  offline: 'No connection\u00a0— answers will be saved and sent automatically.',
  missingTitle: 'This session isn’t on this device', missingText: 'Start a new one on the Words tab.',
  storageText: 'Couldn’t save the session on your device. Free up some space and try again.', loading: 'Loading the session…', failedTitle: 'Couldn’t load the session', offlineText: 'The session will load once you’re back online.',
  newWord: 'New word', known: 'I know it', next: 'Next', check: 'Check', dontKnow: 'I don’t know', finish: 'Summary',
  tasks: {
    choose_translation: 'Pick the translation', choose_definition: 'Pick the definition', fill_sentence: 'Which word fits?',
    choose_synonym: 'Pick a synonym', assemble_letters: 'Build the word', write_meaning: 'Type the word in English',
    translate_to_en: 'Type it in English', translate_to_ru: 'Translate into Russian', assemble_phrase: 'Translate the phrase',
    dictation: 'Type what you hear', speak: 'Say it aloud',
  },
  soundSwitch: 'Sound', soundSwitchNote: 'The word plays on its own; the session has dictation',
  micSwitch: 'Microphone', micSwitchNote: 'We’ll ask you to say the word aloud',
  listenWord: (lemma) => `Listen to ${lemma}`, listenDefinition: 'Listen to the definition', listenExample: 'Listen to the example',
  listenSlow: 'listen slowly', listenAgain: 'Listen to the word', slow: '0.5×',
  soundOffline: 'No audio offline', soundFailed: 'The audio didn’t load', autoplayBlocked: 'Tap to listen',
  dictationPlaceholder: 'The word in English',
  dictationNoSound: 'The audio didn’t load\u00a0— type the word from its meaning.',
  speakPress: 'Tap and speak', speakListening: 'Listening…', speakAgain: 'Try again', speakHeard: 'Heard:',
  speakSilence: 'We didn’t catch anything\u00a0— speak a bit louder and closer to the microphone.', speakRecognized: 'Recognized:', speakNote: 'The microphone sometimes mishears\u00a0— that’s not a mistake.',
  speakCant: 'I can’t speak now', speakSkip: 'Skip', speakSample: 'Hear it',
  speakOff: 'The microphone is unavailable\u00a0— we’ll skip the “Say” steps in this session.',
  speakNotStarted: 'Allow microphone access and tap again.', speakOffline: 'Speech recognition needs a connection\u00a0— tap again once you’re online.',
  micSay: 'Say the word', micStop: 'Stop recording', micAgain: 'Say it again', quote: (text) => `“${text}”`,
  options: 'Options', gap: 'blank', meaning: 'Meaning', synonyms: 'Synonyms', antonyms: 'Antonyms',
  right: 'Correct', wrong: 'Incorrect', reveal: 'Remember', rightDot: 'Correct.', wrongDot: 'Incorrect.', revealColon: 'Remember:', means: 'means', answer: 'Answer:', accepted: 'We accept:',
  repeat: 'This step comes back at the end of the session.',
  letters: 'Letters', collected: (letters, left) => letters ? `Built: ${letters}, letters left: ${left}` : `Letters left: ${left}`,
  word: 'Word', translation: 'Translation', hint: 'Show a letter', hintNote: 'With a hint, the step comes back at the end of the session.',
  almost: 'Almost.', almostExtra: 'One letter too many.', almostMissing: 'One letter is missing.', almostBoth: 'One letter too many and one missing.',
  youWrote: 'You wrote', extra: 'extra', missing: 'missing',
  diff: (target, extra, missing) => [`Correct: ${target}`, extra && `Extra letter ${extra}`, missing && `Missing letter ${missing}`].filter(Boolean).join('. '),
  rewrite: 'Type the word again', rewriteMismatch: 'Not quite yet\u00a0— check the letters above.',
  phrase: 'Your translation', phraseTiles: 'Words', removeTile: (tile) => `Remove “${tile}”`, phraseEmpty: 'Tap the words in order',
  learnedUnit: en('word banked', 'words banked'),
  nothingLearned: 'Session complete', nothingLearnedNote: 'Words you missed will come back in the next sessions.',
  duration: (minutes) => minutes < 1 ? 'In under a minute' : `In ${minutes}\u00a0${minutes === 1 ? 'minute' : 'minutes'}`, firstTry: (learned) => learned === 1 ? 'right on the first try' : 'each right on the first try',
  again: 'Coming back in the next sessions', alreadyKnown: 'Already knew', more: 'Another session', done: 'Done',
  moreFailed: 'Couldn’t start a new session. Please try again.',
  learn: 'Learn', learnAdded: 'Added\u00a0— the word will come in your next session.', learnFailed: 'Couldn’t add the word. Please try again.',
  learnOffline: 'No connection\u00a0— you can add the word once it’s back.', markedKnown: 'You marked this word as known.',
};
