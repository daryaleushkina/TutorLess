// Занятие «Учить слова» для модульных тестов: три слова и все виды шагов части 1 — по договору (схема Zod проверяет).
import { schemas, type WordAnswerResult, type WordCard, type WordSession, type WordStep, type WordsToday } from '@greprep/api-client';

export const LACONIC = '00000000-0000-4000-8000-00000000a001';
export const EPHEMERAL = '00000000-0000-4000-8000-00000000a002';
export const OBDURATE = '00000000-0000-4000-8000-00000000a003';
export const WORD_SESSION_ID = '00000000-0000-4000-8000-00000000b001';

export const wordCard = (over: Partial<WordCard> = {}): WordCard => schemas.WordCard.parse({
  id: LACONIC, lemma: 'laconic', partOfSpeech: 'adjective', ipa: '/ləˈkɒnɪk/', isNew: true,
  senses: [{ definition: 'using very few words', translation: 'лаконичный, немногословный', example: 'Her laconic reply ended the talk.', exampleTranslation: 'Её лаконичный ответ закончил разговор.' }],
  synonyms: ['terse'], antonyms: ['verbose'], ...over,
});

export const WORDS: WordCard[] = [
  wordCard(),
  wordCard({ id: EPHEMERAL, lemma: 'ephemeral', isNew: false, ipa: '/ɪˈfem(ə)rəl/', senses: [{ definition: 'lasting a very short time', translation: 'мимолётный' }], synonyms: [], antonyms: [] }),
  // Без части речи и транскрипции: строки под словом нет.
  wordCard({ id: OBDURATE, lemma: 'obdurate', partOfSpeech: undefined, ipa: undefined, senses: [
    { definition: 'refusing to change an opinion', translation: 'упрямый', example: 'The obdurate judge ignored us.', exampleTranslation: 'Упрямый судья нас не слушал.' },
    { definition: 'hard to the touch', translation: 'твёрдый', partOfSpeech: 'noun' },
  ], synonyms: ['stubborn'], antonyms: [] }),
];

const steps: Omit<WordStep, 'position'>[] = [
  { wordId: LACONIC, kind: 'intro' },
  { wordId: EPHEMERAL, kind: 'choose_definition', sense: 0, prompt: 'ephemeral', options: ['refusing to change an opinion', 'lasting a very short time', 'using very few words', 'easy to see'], answerIndex: 1 },
  { wordId: OBDURATE, kind: 'intro' },
  { wordId: LACONIC, kind: 'choose_translation', sense: 0, prompt: 'laconic', options: ['лаконичный, немногословный', 'мимолётный', 'упрямый', 'очевидный'], answerIndex: 0 },
  { wordId: EPHEMERAL, kind: 'write_meaning', sense: 0, prompt: 'мимолётный', accepted: ['ephemeral'] },
  { wordId: OBDURATE, kind: 'fill_sentence', sense: 0, gapSentence: 'The ___ judge ignored us.', options: ['laconic', 'obdurate', 'ephemeral', 'candid'], answerIndex: 1 },
  { wordId: LACONIC, kind: 'assemble_letters', sense: 0, prompt: 'лаконичный, немногословный', letters: ['c', 'i', 'n', 'o', 'l', 'a', 'c'], accepted: ['laconic'] },
  { wordId: EPHEMERAL, kind: 'translate_to_en', sense: 0, prompt: 'мимолётный', accepted: ['ephemeral'] },
  { wordId: OBDURATE, kind: 'choose_synonym', sense: 0, prompt: 'obdurate', options: ['terse', 'stubborn', 'fleeting', 'candid'], answerIndex: 1 },
  { wordId: LACONIC, kind: 'write_meaning', sense: 0, prompt: 'лаконичный, немногословный', accepted: ['laconic'] },
  { wordId: OBDURATE, kind: 'translate_to_ru', prompt: 'obdurate', accepted: ['упрямый', 'твёрдый'] },
  { wordId: LACONIC, kind: 'assemble_phrase', sense: 0, prompt: 'Her laconic reply ended the talk.', tiles: ['ответ', 'Её', 'долгий', 'лаконичный', 'закончил', 'разговор', 'судья'], tileOrder: [1, 3, 0, 4, 5] },
];

export const wordSession = (over: Partial<WordSession> = {}): WordSession => schemas.WordSession.parse({
  id: WORD_SESSION_ID, exam: 'gre', startedAt: '2026-12-07T09:00:00Z', words: WORDS,
  steps: steps.map((step, position) => ({ ...step, position })), answers: [], known: [], ...over,
});

export const attemptResult = (over: Partial<WordAnswerResult> = {}): WordAnswerResult => ({
  position: 1, attempt: 1, value: 'lasting a very short time', hinted: false, answeredAt: '2026-12-07T09:01:00Z', verdict: 'correct', ...over,
});

export const wordsToday = (over: Partial<WordsToday> = {}): WordsToday => ({ due: 12, newAvailable: 30, queued: 0, ...over });

/** Ключи озвучки фикстур (sha256 — 64 шестнадцатеричных знака). */
export const AUDIO = { laconic: '1'.repeat(64), laconicDefinition: '2'.repeat(64), laconicExample: '3'.repeat(64), ephemeral: '4'.repeat(64) };

/**
 * Занятие со звуком и микрофоном (часть 2): озвучены laconic (слово, определение, пример) и ephemeral (слово); у
 * ephemeral письменный шаг — диктант, в конце каждого слова — «сказать вслух».
 */
export const voicedSession = (over: Partial<WordSession> = {}): WordSession => {
  const words = [
    { ...WORDS[0]!, audioKey: AUDIO.laconic, senses: [{ ...WORDS[0]!.senses[0]!, definitionAudioKey: AUDIO.laconicDefinition, exampleAudioKey: AUDIO.laconicExample }] },
    { ...WORDS[1]!, audioKey: AUDIO.ephemeral }, WORDS[2]!,
  ];
  const voiced = steps.map((step) => step.kind === 'write_meaning' && step.wordId === EPHEMERAL ? { wordId: EPHEMERAL, kind: 'dictation' as const, sense: 0, accepted: ['ephemeral'] } : step);
  const all = [...voiced, ...[LACONIC, EPHEMERAL, OBDURATE].map((wordId) => ({ wordId, kind: 'speak' as const, prompt: WORDS.find((w) => w.id === wordId)!.lemma, accepted: [WORDS.find((w) => w.id === wordId)!.lemma] }))];
  return schemas.WordSession.parse({ id: WORD_SESSION_ID, exam: 'gre', startedAt: '2026-12-07T09:00:00Z', words, steps: all.map((step, position) => ({ ...step, position })), answers: [], known: [], ...over });
};
