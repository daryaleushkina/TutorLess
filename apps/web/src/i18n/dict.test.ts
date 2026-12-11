import { describe, expect, it } from 'vitest';
import { dictionaries, type Dict } from './dict';

const ru = dictionaries.ru.home;
const en = dictionaries.en.home;

it('количество вопросов остаётся неразрывной группой', () => {
  expect(dictionaries.ru.training.questionsCount(10)).toBe('10\u00a0вопросов');
  expect(dictionaries.en.training.questionsCount(10)).toBe('10\u00a0questions');
});

it('тексты тренировки с параметрами — функции; количество и позиция не разрываются', () => {
  for (const locale of ['ru', 'en'] as const) {
    const t = dictionaries[locale].training;
    expect(typeof t.builder_start).toBe('function');
    expect(t.questionsCount(10)).toBe(locale === 'ru' ? '10\u00a0вопросов' : '10\u00a0questions');
    if (typeof t.builder_start === 'function' && typeof t.training_continue_subtitle === 'function') {
      expect(t.builder_start(t.questionsCount(10), 15)).toContain('~15\u00a0');
      expect(t.training_continue_subtitle('Verbal · Text Completion', 1, 10)).toContain(locale === 'ru' ? 'вопрос\u00a01\u00a0из\u00a010' : 'question\u00a01\u00a0of\u00a010');
    }
  }
});

describe('формы минут', () => {
  it.each([[1, '1 минута'], [2, '2 минуты'], [5, '5 минут'], [11, '11 минут'], [21, '21 минута'], [22, '22 минуты'], [25, '25 минут'], [1.5, '1.5 минуты']])('%d', (n, plain) => {
    expect(ru.minutes(n)).toBe(plain);
  });
  it('английский', () => {
    expect(en.minutes(1)).toBe('1 minute');
    expect(en.minutes(2)).toBe('2 minutes');
  });
});

describe('словари совпадают по составу', () => {
  // Пропущенный ключ в одном языке TypeScript поймал бы, но лишний — нет: проверяем, что ключи одинаковые.
  const keys = (o: object, prefix = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
  it('ru и en', () => {
    expect(keys(dictionaries.en)).toEqual(keys(dictionaries.ru));
  });

  it('в русских строках кавычки — только «ёлочки»', () => {
    const strings = (o: object): string[] =>
      Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? strings(v) : []));
    for (const s of strings(dictionaries.ru)) expect(s).not.toMatch(/[„“”"]/u);
  });
});

describe('все строки-функции отвечают текстом на обоих языках', () => {
  const functionNames = (o: object, prefix = ''): string[] => Object.entries(o).flatMap(([key, value]) =>
    typeof value === 'function' ? [`${prefix}${key}`] : value && typeof value === 'object' ? functionNames(value, `${prefix}${key}.`) : []);
  // Аргументы проверяет TypeScript: у текстов тренировки теперь разные подписи, вызова всех с одним числом недостаточно.
  const samples = (t: Dict): Record<string, string> => ({
    'training.figure_scroll': t.training.figure_scroll('Synthetic data'),
    'training.passage_paragraph': t.training.passage_paragraph(1),
    'training.instruction_count': t.training.instruction_count(2),
    'training.previous_notice': t.training.previous_notice(1, 3),
    'training.timeout_text': t.training.timeout_text(2, 3),
    'training.finish_confirm': t.training.finish_confirm(2),
    'training.review_flagged': t.training.review_flagged(1),
    'training.topics_available': t.training.topics_available(3, true),
    'training.check_hint': t.training.check_hint(t.training.questionsCount(12), 18),
    'training.topics_done_count': t.training.topics_done_count(1, 3),
    'training.review_all': t.training.review_all(3),
    'training.review_mistakes': t.training.review_mistakes(2),
    'training.review_question': t.training.review_question(1),
    'training.report_limit': t.training.report_limit(1800, 2000),
    'training.report_truncated': t.training.report_truncated(2000),
    'training.report_context': t.training.report_context(1, 'Text Completion'),
    'training.question_next': t.training.question_next(2, 3),
    'training.question_of': t.training.question_of(1, 3),
    'training.question_progress_description': t.training.question_progress_description(1, 3),
    'training.question_missing_blank': t.training.question_missing_blank('(i)'),
    'training.question_missing_blanks': t.training.question_missing_blanks('(i), (ii)'),
    'training.timer_description': t.training.timer_description(1, 30, 1, 3),
    'training.timer_less': t.training.timer_less(5),
    'training.overview_summary': t.training.overview_summary(1, 3, 1),
    'training.overview_back': t.training.overview_back(1),
    'training.overview_item': t.training.overview_item(1, 'X'),
    'training.summary_correct_of': t.training.summary_correct_of(1, 3),
    'training.summary_of': t.training.summary_of(3),
    'training.summary_of_limit': t.training.summary_of_limit('1 min', 3),
    'training.summary_question': t.training.summary_question('1'),
    'training.summary_questions': t.training.summary_questions('1, 2'),
    'training.summary_repeat': t.training.summary_repeat('5'),
    'training.summary_ran_out': t.training.summary_ran_out('2'),
    'training.summary_mistakes': t.training.summary_mistakes(2),
    'training.verdict_answer': t.training.verdict_answer('A'),
    'training.verdict_answers': t.training.verdict_answers('A, B'),
    'training.why_not': t.training.why_not('A'),
    'training.training_continue_subtitle': t.training.training_continue_subtitle('Verbal', 1, 10),
    'training.builder_preset_timed_subtitle': t.training.builder_preset_timed_subtitle('Verbal', t.training.questionsCount(12), 18),
    'training.builder_topics_some': t.training.builder_topics_some(1, 3),
    'training.builder_start': t.training.builder_start(t.training.questionsCount(3), 5),
    'training.topics_done': t.training.topics_done(t.training.questionsCount(3)),
    'training.questionsCount': t.training.questionsCount(3),
    'home.minutes': t.home.minutes(3), 'home.duration': t.home.duration(130),
    'home.mistakeCount': t.home.mistakeCount(3), 'home.days': t.home.days(3), 'home.answers': t.home.answers(3),
    'home.approxShort': t.home.approxShort(3),
    'navigation.examSwitch': t.navigation.examSwitch('GRE'),
    'settings.version': t.settings.version('X'), 'settings.signOutUnsentText': t.settings.signOutUnsentText({ answers: 2, results: 0, reports: 0, essays: 1 }),
    'progress.percent': t.progress.percent(68), 'progress.delta': t.progress.delta(-3), 'progress.sectionTypes': t.progress.sectionTypes('Verbal'),
    'progress.weakest': t.progress.weakest('Inference'), 'progress.weakNote': t.progress.weakNote(52),
    'progress.previousMonth': t.progress.previousMonth('ноябрь'), 'progress.nextMonth': t.progress.nextMonth('январь'),
    'progress.practiceDays': t.progress.practiceDays('1, 3'), 'progress.today': t.progress.today('14:20'),
    'progress.unfinished': t.progress.unfinished(4, 10), 'progress.result': t.progress.result(8, 10),
    'progress.topicScore': t.progress.topicScore(2, 4),
    'progress.repeatMistakes': t.progress.repeatMistakes(t.training.questionsCount(6)),
    'mock.formTitle': t.mock.formTitle(1, 'Practice Test 1'), 'mock.formMeta': t.mock.formMeta(t.mock.duration(7080)), 'mock.duration': t.mock.duration(7080),
    'mock.continueNext': t.mock.continueNext('Verbal 2'), 'mock.likely': t.mock.likely(154), 'mock.percentile': t.mock.percentile(27, 90, '2022-07-01', '2025-06-30'),
    'mock.correctOf': t.mock.correctOf(19, 27), 'mock.essay': t.mock.essay(312), 'mock.reviewMistakes': t.mock.reviewMistakes(14), 'mock.reviewLabel': t.mock.reviewLabel('Verbal 1', 3),
    'learn.todayDue': t.learn.todayDue(12), 'learn.wordsUnit': t.learn.wordsUnit(10), 'learn.composition': t.learn.composition(5, 5, 12), 'learn.wordOf': t.learn.wordOf(3, 10),
    'learn.startWith': t.learn.startWith('10'), 'learn.collected': t.learn.collected('lac', 4), 'learn.listenWord': t.learn.listenWord('laconic'), 'learn.lead': t.learn.lead(true), 'learn.howLead': t.learn.howLead(false), 'learn.howNote': t.learn.howNote(true), 'learn.quote': t.learn.quote('laconic'),
    'learn.diff': t.learn.diff('ubiquitous', 't', 'o'), 'learn.removeTile': t.learn.removeTile('Его'),
    'learn.learnedUnit': t.learn.learnedUnit(5), 'learn.duration': t.learn.duration(7), 'learn.firstTry': t.learn.firstTry(2),
    'theory.readingTime': t.theory.readingTime(2), 'theory.topic': t.theory.topic('Contrast'), 'theory.topicMinutes': t.theory.topicMinutes(3),
    'theory.reviewLink': t.theory.reviewLink('Contrast'), 'theory.reviewTheory': t.theory.reviewTheory(2),
    'essay.quotaOf': t.essay.quotaOf(18, 20), 'essay.words': t.essay.words(312), 'essay.timeLeft': t.essay.timeLeft(24),
    'essay.willRemain': t.essay.willRemain(17, 20, '14 января'), 'essay.errors.limit': t.essay.errors.limit('14 января'),
    'essay.scoreTitle': t.essay.scoreTitle(312, false), 'essay.tipsTitle': t.essay.tipsTitle(3), 'essay.paragraph': t.essay.paragraph(4),
    'essay.more': t.essay.more(4), 'essay.bandLabel': t.essay.bandLabel('3,5', '4,5', '4'), 'essay.overTime': t.essay.overTime(34),
    'essay.quota': t.essay.quota(17, 20, '14 января'), 'essay.tipMark': t.essay.tipMark(1), 'essay.tipOf': t.essay.tipOf(1, 4),
    'essay.selected': t.essay.selected(4), 'essay.editing': t.essay.editing(4, 1), 'essay.editParagraph': t.essay.editParagraph(2),
    'essay.paragraphWords': t.essay.paragraphWords(58), 'essay.cost': t.essay.cost(16, 20), 'essay.resultTitle': t.essay.resultTitle(4),
    'essay.evaluate': t.essay.evaluate(18, 20), 'essay.bandLine': t.essay.bandLine('3,5–4,5', '4'), 'essay.conflict.text': t.essay.conflict.text(5, 231), 'essay.metaTextOf': t.essay.metaTextOf('Score: 6'),
  });
  for (const locale of ['ru', 'en'] as const) it(locale, () => {
    const out = samples(dictionaries[locale]);
    expect(Object.keys(out).sort()).toEqual(functionNames(dictionaries[locale]).sort());
    for (const [name, text] of Object.entries(out)) expect(text, name).not.toMatch(/undefined|NaN|#|^\s*$/);
  });
});

it('длительность недели — часы и минуты без потери времени', () => { expect(dictionaries.ru.home.duration(18)).toBe('18 мин'); expect(dictionaries.ru.home.duration(130)).toBe('2 ч 10 мин'); expect(dictionaries.en.home.duration(18)).toBe('18 min'); expect(dictionaries.en.home.duration(130)).toBe('2 hr 10 min'); });
it('ровные часы — без «0 мин»', () => { expect(dictionaries.ru.home.duration(120)).toBe('2 ч'); expect(dictionaries.en.home.duration(60)).toBe('1 hr'); });

it('изменение точности: знак всегда, ноль — словами, проценты не отрываются от числа', () => {
  expect(dictionaries.ru.progress.delta(6)).toBe('+6\u00a0% за\u00a02\u00a0недели');
  expect(dictionaries.ru.progress.delta(-3)).toBe('−3\u00a0% за\u00a02\u00a0недели');
  expect(dictionaries.ru.progress.delta(0)).toBe('без изменений за\u00a02\u00a0недели');
  expect(dictionaries.en.progress.delta(6)).toBe('+6% in 2\u00a0weeks');
  expect(dictionaries.en.progress.delta(-3)).toBe('−3% in 2\u00a0weeks');
});

it('числа в конструкторе склоняются на обоих языках', () => {
  expect(dictionaries.ru.training.topics_available(1, false)).toBe('Подходит 1 задание');
  expect(dictionaries.ru.training.topics_done_count(1, 2)).toBe('Готово · 1 тема из 2');
  expect(dictionaries.ru.training.topics_done_count(3, 4)).toBe('Готово · 3 темы из 4');
  expect(dictionaries.en.training.topics_available(1, false)).toBe('1 question available');
  expect(dictionaries.en.training.topics_done_count(1, 1)).toBe('Done · 1 of 1 topic');
});

it('история: счёт темы не разрывается, количество вопросов на кнопке — неразрывная группа', () => {
  expect(dictionaries.ru.progress.topicScore(2, 4)).toBe('2\u00a0из\u00a04');
  expect(dictionaries.en.progress.topicScore(2, 4)).toBe('2\u00a0of\u00a04');
  expect(dictionaries.ru.progress.repeatMistakes(dictionaries.ru.training.questionsCount(6))).toBe('Повторить ошибки · 6\u00a0вопросов');
  // Название раздела — отдельным элементом с lang="en" (G7), поэтому строка разделена вокруг него.
  const empty = dictionaries.ru.progress.historyEmptySection;
  expect(`${empty.before}Verbal${empty.after}`).toBe('Тренировок по\u00a0Verbal пока нет.');
});

it('теория: минуты не отрываются от числа, строка темы склеивается с минутами', () => {
  expect(dictionaries.ru.theory.readingTime(2)).toBe('2\u00a0мин чтения');
  expect(dictionaries.ru.theory.topic('Контраст') + dictionaries.ru.theory.topicMinutes(3)).toBe('Тема: Контраст · теория 3\u00a0мин');
  expect(dictionaries.en.theory.topic('Contrast') + dictionaries.en.theory.topicMinutes(3)).toBe('Topic: Contrast · theory, 3\u00a0min');
  // R15 третьей строкой: с минутами и без них (сессия до theoryMinutes).
  expect(dictionaries.ru.theory.reviewTheory(2)).toBe('Теория · 2\u00a0мин');
  expect(dictionaries.ru.theory.reviewTheory(undefined)).toBe('Теория');
  expect(dictionaries.en.theory.reviewTheory(4)).toBe('Theory · 4\u00a0min');
});

it('«Выйти» с неотправленным: перечень с числом ответов, одиночные — без числа, склонения и сказуемое по перечню', () => {
  const sentence = (locale: 'ru' | 'en', over: Partial<Record<'answers' | 'results' | 'reports' | 'essays', number>>) =>
    dictionaries[locale].settings.signOutUnsentText({ answers: 0, results: 0, reports: 0, essays: 0, ...over }).split(/(?<=\.) /)[0];
  expect(sentence('ru', { answers: 1 })).toBe('1 ответ ещё не дошёл до сервера.');
  expect(sentence('ru', { answers: 21 })).toBe('21 ответ ещё не дошёл до сервера.');
  expect(sentence('ru', { answers: 3, essays: 1 })).toBe('3 ответа и черновик эссе ещё не дошли до сервера.');
  expect(sentence('ru', { answers: 5, results: 1, reports: 2, essays: 2 })).toBe('5 ответов, итог, 2 сообщения об ошибке и 2 черновика эссе ещё не дошли до сервера.');
  expect(sentence('ru', { essays: 1 })).toBe('Черновик эссе ещё не дошёл до сервера.');
  expect(sentence('ru', { reports: 1 })).toBe('Сообщение об ошибке ещё не дошло до сервера.');
  expect(sentence('ru', { results: 2 })).toBe('2 итога ещё не дошли до сервера.');
  expect(sentence('en', { answers: 1, reports: 1 })).toBe('1 answer and an error report haven’t reached the server yet.');
  expect(sentence('en', { essays: 1 })).toBe('An essay draft hasn’t reached the server yet.');
  expect(sentence('en', { answers: 3, results: 2, essays: 1 })).toBe('3 answers, 2 results, and an essay draft haven’t reached the server yet.');
});

it('таймер: меньше минуты — словом, остальные пороги — числом (пороги 1, 5 и 10 минут)', () => {
  expect(dictionaries.ru.training.timer_less(1)).toBe('Осталось меньше минуты');
  expect(dictionaries.ru.training.timer_less(5)).toBe('Осталось меньше 5 минут');
  expect(dictionaries.en.training.timer_less(1)).toBe('Less than a minute left');
  expect(dictionaries.en.training.timer_less(10)).toBe('Less than 10 minutes left');
});
