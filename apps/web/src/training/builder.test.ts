import { describe, expect, test } from 'vitest';
import { trainingOptions } from '../test/training';
import { available, defaultForm, formOf, initialBuilder, minutes, presetsOf, requestOf, restoreBuilder, toggleTopic, topicsOf, typeForTopic, updateOptions } from './builder';

const options = trainingOptions();
describe('конструктор — поведение Android', () => {
  test('обновление каталога сохраняет поля; исчезнувший тип и выбранные темы убираются', () => {
    const state = initialBuilder(options);
    state.form = { ...state.form, countText: '7', mode: 'check', difficulty: 'hard', topicIds: ['cause'] };
    expect(updateOptions(state, options)).toBe(state);
    const removedTopic = trainingOptions({ types: options.types.map((type) => ({ ...type, topics: type.topics.filter((topic) => topic.id !== 'cause') })) });
    expect(updateOptions(state, removedTopic).form).toMatchObject({ countText: '7', mode: 'check', difficulty: 'hard', topicIds: [] });
    const removedType = trainingOptions({ types: options.types.filter((type) => type.questionType !== 'text_completion') });
    expect(updateOptions(state, removedType).form).toMatchObject({ type: 'sentence_equivalence', countText: '7', mode: 'check', difficulty: 'hard', topicIds: undefined });
    expect(requestOf(updateOptions(state, trainingOptions({ types: [] })), 'gre')).toBeUndefined();
  });
  test('набор сохраняется при перестановке, но пропавший фильтр или тип больше не запускается', () => {
    const last = { kind: 'last', request: { exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 3, mode: 'practice', topicIds: ['cause'] } } as const;
    const before = trainingOptions({ presets: [{ ...last, request: { ...last.request, questionTypes: [...last.request.questionTypes], topicIds: [...last.request.topicIds] } }] });
    const state = initialBuilder(before);
    const reordered = trainingOptions({ presets: [options.presets[0]!, before.presets[0]!] });
    expect(updateOptions(state, reordered).preset).toBe(1);
    const removedTopic = trainingOptions({ presets: before.presets, types: options.types.map((type) => ({ ...type, topics: [] })) });
    expect(updateOptions(state, removedTopic).preset).toBeUndefined();
    expect(updateOptions(state, trainingOptions({ presets: [] })).form.countText).toBe('3');
    const mixed = { ...initialBuilder(options), preset: 0, form: formOf(options.presets[0]!.request, options) };
    const removedType = trainingOptions({ types: options.types.filter((type) => type.questionType !== 'sentence_equivalence') });
    expect(updateOptions(mixed, removedType).preset).toBeUndefined();
  });
  test('исчезнувшая тема не уходит в запрос тренировки', () => {
    const state = initialBuilder(options);
    state.form.topicIds = ['cause', 'deleted'];
    expect(requestOf(state, 'gre')?.topicIds).toEqual(['cause']);
  });
  test('умолчание, прошлый набор и вход из шага', () => {
    expect(initialBuilder(options).form).toMatchObject({ section: 'verbal', type: 'text_completion', countText: '10', mode: 'practice' });
    const request = { exam: 'gre', section: 'quant', questionTypes: ['multiple_choice'], count: 7, mode: 'check', topicIds: ['cause'], difficulty: 'hard' } as const;
    const withLast = trainingOptions({ presets: [{ kind: 'last', request: { ...request, questionTypes: [...request.questionTypes], topicIds: [...request.topicIds] } }, { kind: 'unknown', request: options.presets[0]!.request }] });
    expect(presetsOf(withLast)).toHaveLength(1);
    expect(initialBuilder(withLast)).toMatchObject({ preset: 0, form: { type: 'multiple_choice', countText: '7', topicIds: ['cause'], difficulty: 'hard' } });
    expect(initialBuilder(withLast, 'verbal', 'sentence_equivalence')).toMatchObject({ preset: undefined, form: { type: 'sentence_equivalence' } });
    expect(requestOf(initialBuilder(withLast), 'gre')).toEqual(withLast.presets[0]?.request);
  });
  test('без адреса — то же, что карточка главной: прошлый набор, если он доступен, иначе первый тип с заданиями', () => {
    // Первый тип каталога без заданий: умолчание — первый тип, по которому есть что начать, как homeStart.
    const firstEmpty = trainingOptions({ presets: [], types: options.types.map((type, index) => index === 0 ? { ...type, topics: type.topics.map((topic) => ({ ...topic, available: { easy: 0, medium: 0, hard: 0 } })) } : type) });
    expect(initialBuilder(firstEmpty).form).toMatchObject({ section: 'verbal', type: 'sentence_equivalence' });
    const quantOnly = trainingOptions({ presets: [], types: options.types.map((type) => type.section === 'verbal' ? { ...type, topics: [] } : type) });
    expect(initialBuilder(quantOnly).form).toMatchObject({ section: 'quant', type: options.types.find((type) => type.section === 'quant')!.questionType });
    // Прошлый набор, типов которого больше нет среди доступных, главная не предлагает — и конструктор тоже.
    const lastGone = trainingOptions({ presets: [{ kind: 'last', request: { exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 5, mode: 'check' } }],
      types: firstEmpty.types });
    expect(initialBuilder(lastGone)).toMatchObject({ preset: undefined, form: { section: 'verbal', type: 'sentence_equivalence', mode: 'practice' } });
  });
  test('брошенная форма вкладки живёт, пока не началась новая тренировка: потом «Настроить» открывает новый прошлый набор', () => {
    const last = (questionType: 'text_completion' | 'multiple_choice', section: 'verbal' | 'quant') =>
      trainingOptions({ presets: [{ kind: 'last', request: { exam: 'gre', section, questionTypes: [questionType], count: 5, mode: 'practice' } }] });
    const before = last('text_completion', 'verbal');
    const draft = { ...initialBuilder(before), form: { ...initialBuilder(before).form, countText: '7' }, preset: undefined };
    // Каталог тот же (перезапрос без новой тренировки) — правки формы на месте.
    expect(restoreBuilder(draft, last('text_completion', 'verbal')).form.countText).toBe('7');
    // С карточки главной началась другая тренировка — прошлый набор сервера другой, форма открывается заново.
    expect(restoreBuilder(draft, last('multiple_choice', 'quant'))).toMatchObject({ preset: 0, form: { section: 'quant', type: 'multiple_choice', countText: '5' } });
    // Первая тренировка вообще: прошлого набора не было, теперь есть.
    const first = initialBuilder(trainingOptions({ presets: [] }));
    expect(restoreBuilder(first, before)).toMatchObject({ preset: 0, form: { type: 'text_completion', countText: '5' } });
    // Явный выбор из адреса («Потренировать») переживает сброс.
    expect(restoreBuilder(draft, last('multiple_choice', 'quant'), 'verbal', 'sentence_equivalence').form).toMatchObject({ section: 'verbal', type: 'sentence_equivalence' });
  });
  test('тема из «Прогресса» выбирается одна; темы нет у выбранного типа — молча все темы', () => {
    const withLast = trainingOptions({ presets: [{ kind: 'last', request: { exam: 'gre', section: 'quant', questionTypes: ['multiple_choice'], count: 7, mode: 'practice' } }] });
    const chosen = initialBuilder(withLast, 'verbal', 'sentence_equivalence', 'cause');
    expect(chosen).toMatchObject({ preset: undefined, form: { section: 'verbal', type: 'sentence_equivalence', topicIds: ['cause'] } });
    expect(requestOf(chosen, 'gre')).toMatchObject({ section: 'verbal', questionTypes: ['sentence_equivalence'], topicIds: ['cause'] });
    expect(initialBuilder(options, 'verbal', 'sentence_equivalence', 'deleted').form.topicIds).toBeUndefined();
    const otherType = trainingOptions({ types: options.types.map((type) => type.questionType === 'text_completion' ? { ...type, topics: type.topics.filter((topic) => topic.id !== 'cause') } : type) });
    expect(initialBuilder(otherType, 'verbal', 'text_completion', 'cause').form).toMatchObject({ type: 'text_completion', topicIds: undefined });
    // Без раздела адрес ведёт к прошлому набору — тема из адреса его не меняет.
    expect(initialBuilder(withLast, undefined, undefined, 'cause')).toMatchObject({ preset: 0, form: { topicIds: undefined } });
  });
  test('пустые типы и тип, которого сервер не прислал', () => {
    expect(defaultForm(trainingOptions({ types: [] }), 'quant').type).toBe('quantitative_comparison');
    expect(defaultForm(trainingOptions({ types: [] }), 'verbal').type).toBe('text_completion');
    const empty = trainingOptions({ types: options.types.map((t) => ({ ...t, topics: [] })) });
    expect(defaultForm(empty, 'verbal').type).toBe('text_completion');
    expect(available(initialBuilder(empty))).toBe(0); expect(requestOf(initialBuilder(empty), 'gre')).toBeUndefined();
  });
  test('все темы, выбранные темы и каждая сложность; практика ограничена доступным, проверка числом секции', () => {
    const state = initialBuilder(options);
    expect(available(state)).toBe(12); expect(requestOf(state, 'gre')?.count).toBe(10);
    for (const [difficulty, count] of [['easy', 6], ['medium', 4], ['hard', 2]] as const) {
      expect(available({ ...state, form: { ...state.form, difficulty } })).toBe(count);
    }
    const form = { ...state.form, countText: '99', topicIds: ['cause'], difficulty: 'easy' as const, mode: 'check' as const };
    expect(requestOf({ ...state, form }, 'gre')).toMatchObject({ count: 12, topicIds: ['cause'], difficulty: 'easy', mode: 'check' });
    expect(requestOf({ ...state, options: { ...options, maxQuestions: 2 }, form }, 'gre')?.count).toBe(2);
    for (const countText of ['', '0', '-1', 'abc']) expect(requestOf({ ...state, form: { ...state.form, countText } }, 'gre')).toBeUndefined();
    expect(requestOf({ ...state, preset: 99 }, 'gre')).toBeUndefined();
  });
  test('снять все темы — пусто; вернуть все — снова все', () => {
    const state = initialBuilder(options); const one = { ...state, form: toggleTopic(state, 'contrast') };
    expect(one.form.topicIds).toEqual(['cause']);
    const none = { ...one, form: toggleTopic(one, 'cause') }; expect(none.form.topicIds).toEqual([]); expect(requestOf(none, 'gre')).toBeUndefined();
    const oneAgain = { ...none, form: toggleTopic(none, 'contrast') };
    expect(toggleTopic(oneAgain, 'cause').topicIds).toBeUndefined();
  });
  test('при смене раздела проверка сохраняет размер секции; свой timed-набор важнее общего', () => {
    const state = initialBuilder(options, 'quant');
    state.form = { ...state.form, countText: '5', mode: 'check' };
    expect(requestOf(state, 'gre')).toMatchObject({ section: 'quant', count: 12, mode: 'check' });
    const request = requestOf(state, 'gre')!;
    expect(minutes(options, request)).toBe(21);
    const quantPreset = { kind: 'timed', request: { ...request, count: 15 } };
    expect(requestOf({ ...state, options: { ...options, presets: [...options.presets, quantPreset] } }, 'gre')?.count).toBe(15);
  });
  test('каталог без timed-набора не отправляет больше доступных заданий и максимума сервера', () => {
    const fallback = trainingOptions({ presets: [], maxQuestions: 3 });
    const state = initialBuilder(fallback, 'quant');
    state.form = { ...state.form, countText: '20', mode: 'check' };
    expect(requestOf(state, 'gre')).toMatchObject({ section: 'quant', count: 3, mode: 'check' });
    expect(requestOf({ ...state, options: { ...fallback, maxQuestions: 50 } }, 'gre')?.count).toBe(12);
  });
  test('восстановление набора без фильтров и минуты', () => {
    const request = { exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 3, mode: 'practice' } as const;
    expect(formOf({ ...request, questionTypes: [...request.questionTypes], topicIds: [] }, options).topicIds).toBeUndefined();
    expect(minutes(options, { ...request, questionTypes: [...request.questionTypes] })).toBe(5);
    expect(minutes({ ...options, types: [] }, { ...request, questionTypes: [...request.questionTypes] })).toBe(0);
  });
});

test('смешанная проверка считает все типы и не отправляет скрытую сложность', () => {
  const state = initialBuilder(trainingOptions());
  state.form = { ...state.form, mode: 'check', mixed: true, difficulty: 'hard' };
  expect(available(state)).toBe(24);
  expect(requestOf(state, 'gre')).toMatchObject({ questionTypes: ['text_completion', 'sentence_equivalence'] });
  expect(requestOf(state, 'gre')).not.toHaveProperty('difficulty');
});

test('восстановленный смешанный набор очищает сложность и не меняет каталог сервера', () => {
  const options = trainingOptions();
  const original = { ...options.presets[0]!.request, difficulty: 'hard' as const };
  const state = initialBuilder({ ...options, presets: [{ kind: 'last', request: original }] });
  expect(state.form.difficulty).toBeUndefined();
  expect(requestOf(state, 'gre')).not.toHaveProperty('difficulty');
  expect(original.difficulty).toBe('hard');
});

test('тип есть в обоих разделах: темы и доступность — от пары «раздел + тип», «Потренировать» тему Verbal не блокирует', () => {
  const quant = { questionType: 'multiple_choice', section: 'quant', paceSeconds: 105,
    topics: [{ id: 'percents', title: { ru: 'Проценты', en: 'Percents' }, available: { easy: 3, medium: 0, hard: 0 } }] } as const;
  const verbal = { questionType: 'multiple_choice', section: 'verbal', paceSeconds: 90,
    topics: [{ id: 'inference', title: { ru: 'Вывод', en: 'Inference' }, available: { easy: 0, medium: 4, hard: 0 } }] } as const;
  // Каталог отдаёт Quant первым — как сервер для общего типа.
  const options = trainingOptions({ presets: [], types: [{ ...quant, topics: [...quant.topics] }, { ...verbal, topics: [...verbal.topics] }] });
  const state = initialBuilder(options, 'verbal', 'multiple_choice', 'inference');
  expect(state.form).toMatchObject({ section: 'verbal', type: 'multiple_choice', topicIds: ['inference'] });
  expect(topicsOf(state).map((topic) => topic.id)).toEqual(['inference']);
  expect(available(state)).toBe(4);
  expect(requestOf(state, 'gre')).toMatchObject({ section: 'verbal', questionTypes: ['multiple_choice'], topicIds: ['inference'], count: 4 });
  // Тема Quant для Verbal — чужая: открываются все темы раздела.
  expect(initialBuilder(options, 'verbal', 'multiple_choice', 'percents').form.topicIds).toBeUndefined();
  expect(updateOptions(state, { ...options, types: [...options.types] }).form.topicIds).toEqual(['inference']);
});

test('оценка времени — по темпу своего раздела: Multiple Choice в Verbal — 90 с, в Quant — 105 с', () => {
  const entry = (section: 'verbal' | 'quant', paceSeconds: number) => ({ questionType: 'multiple_choice' as const, section, paceSeconds, topics: [] });
  const options = trainingOptions({ presets: [], types: [entry('quant', 105), entry('verbal', 90)] });
  expect(minutes(options, { exam: 'gre', section: 'verbal', questionTypes: ['multiple_choice'], count: 10, mode: 'practice' })).toBe(15);
  expect(minutes(options, { exam: 'gre', section: 'quant', questionTypes: ['multiple_choice'], count: 10, mode: 'practice' })).toBe(18);
});

describe('«Потренировать» из теории (R18): раздел и тема без типа', () => {
  // Тема «cause» — у всех типов; у Quant Multiple Choice её заданий больше всего.
  const byTopic = trainingOptions({ presets: [], types: options.types.map((type) => ({ ...type, topics: type.topics.map((topic) => topic.id !== 'cause' ? topic
    : { ...topic, available: type.questionType === 'multiple_choice' ? { easy: 5, medium: 5, hard: 5 } : { easy: 1, medium: 0, hard: 0 } }) })) });
  test('тип — тот, где у темы больше заданий; при равенстве — первый в каталоге; темы нет — undefined', () => {
    expect(typeForTopic(byTopic, 'quant', 'cause')).toBe('multiple_choice');
    expect(typeForTopic(byTopic, 'verbal', 'cause')).toBe('text_completion');
    expect(typeForTopic(byTopic, 'quant', 'missing')).toBeUndefined();
    const empty = trainingOptions({ types: byTopic.types.map((type) => ({ ...type, topics: type.topics.map((topic) => ({ ...topic, available: { easy: 0, medium: 0, hard: 0 } })) })) });
    expect(typeForTopic(empty, 'quant', 'cause')).toBeUndefined();
  });
  test('конструктор открывается на этом типе с одной темой; явный тип из адреса главнее', () => {
    expect(initialBuilder(byTopic, 'quant', undefined, 'cause').form).toMatchObject({ section: 'quant', type: 'multiple_choice', topicIds: ['cause'] });
    expect(initialBuilder(byTopic, 'quant', 'quantitative_comparison', 'cause').form).toMatchObject({ type: 'quantitative_comparison', topicIds: ['cause'] });
    expect(initialBuilder(byTopic, 'quant', undefined, 'missing').form).toMatchObject({ section: 'quant', topicIds: undefined });
  });
});
