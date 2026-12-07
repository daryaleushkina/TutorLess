import type { Exam, Section, Difficulty, QuestionType, TrainingMode, TrainingOptions, TrainingRequest } from '@greprep/api-client';

export const TYPE_LABELS: Record<QuestionType, string> = {
  multiple_choice_multi: 'Multiple Answer', numeric_entry: 'Numeric Entry', select_in_passage: 'Select in Passage',
  text_completion: 'Text Completion', sentence_equivalence: 'Sentence Equivalence',
  quantitative_comparison: 'Quantitative Comparison', multiple_choice: 'Multiple Choice',
};
export interface BuilderForm {
  section: Section; type: QuestionType; countText: string; mode: TrainingMode;
  topicIds: string[] | undefined; difficulty: Difficulty | undefined; mixed?: boolean;
}
export interface BuilderState { options: TrainingOptions; form: BuilderForm; preset: number | undefined }
/** Тип каталога — пара «раздел + тип»: Multiple Choice и Multiple Answer есть и в Verbal, и в Quant, со своими темами. */
function entryOf(options: TrainingOptions, section: Section, type: QuestionType) {
  return options.types.find((t) => t.section === section && t.questionType === type);
}
export function presetsOf(options: TrainingOptions) { return options.presets.filter((p) => p.kind === 'last' || p.kind === 'timed'); }
export function defaultForm(options: TrainingOptions, section: BuilderForm['section'], type?: QuestionType): BuilderForm {
  const types = options.types.filter((t) => t.section === section);
  const chosen = types.find((t) => t.questionType === type) ?? types.find((t) => t.topics.length > 0) ?? types[0];
  return { section, type: chosen?.questionType ?? (section === 'quant' ? 'quantitative_comparison' : 'text_completion'),
    countText: '10', mode: 'practice', topicIds: undefined, difficulty: undefined };
}
export function formOf(request: TrainingRequest, options: TrainingOptions): BuilderForm {
  return { ...defaultForm(options, request.section, request.questionTypes[0]),
    countText: String(request.count), mode: request.mode, mixed: request.questionTypes.length > 1, topicIds: request.topicIds?.length ? request.topicIds : undefined, difficulty: request.questionTypes.length > 1 ? undefined : request.difficulty };
}
/** Типы, по которым есть что начать, в порядке каталога: первый из них предлагают и главная, и конструктор. */
export function startableTypes(options: TrainingOptions) {
  return options.types.filter((type) => type.topics.some((topic) => topic.available.easy + topic.available.medium + topic.available.hard > 0));
}
export function availableFor(options: TrainingOptions, request: TrainingRequest): number {
  return options.types.filter((type) => type.section === request.section && request.questionTypes.includes(type.questionType)).flatMap((type) => type.topics)
    .filter((topic) => !request.topicIds?.length || request.topicIds.includes(topic.id))
    .reduce((sum, topic) => sum + (request.difficulty ? topic.available[request.difficulty] : topic.available.easy + topic.available.medium + topic.available.hard), 0);
}
/** Прошлый набор можно повторить: все его типы есть среди доступных в его разделе и под его фильтры есть задания. */
export function repeatable(options: TrainingOptions, request: TrainingRequest): boolean {
  const types = startableTypes(options);
  return request.questionTypes.every((type) => types.some((entry) => entry.questionType === type && entry.section === request.section)) && availableFor(options, request) > 0;
}
/**
 * Без раздела в адресе конструктор открывает то же, что карточка главной (homeStart): прошлый набор, если его можно
 * повторить, иначе первый тип с заданиями. Главная поэтому не передаёт раздел и тип: её /api/home мог ещё не
 * узнать о только что начатой тренировке, а каталог конструктора всегда свежий. Раздел в адресе — явный выбор
 * («Потренировать» из «Прогресса»): прошлый набор его не перебивает.
 */
export function initialBuilder(options: TrainingOptions, section?: BuilderForm['section'], type?: QuestionType, topic?: string): BuilderState {
  const presets = presetsOf(options);
  const preset = section ? -1 : presets.findIndex((p) => p.kind === 'last' && repeatable(options, p.request));
  const last = presets[preset];
  if (last) return { options, form: formOf(last.request, options), preset };
  const first = section ? undefined : startableTypes(options)[0];
  const form = defaultForm(options, section ?? first?.section ?? options.types[0]?.section ?? 'verbal', type ?? (section && topic ? typeForTopic(options, section, topic) : undefined) ?? first?.questionType);
  // «Потренировать» из «Прогресса» выбирает одну тему. Темы нет у выбранного типа (сняли с публикации, другой тип) —
  // молча открываем все темы: человек всё равно может начать.
  const known = entryOf(options, form.section, form.type)?.topics.some((entry) => entry.id === topic) ?? false;
  return { options, form: known && topic ? { ...form, topicIds: [topic] } : form, preset: undefined };
}
/**
 * «Потренировать» из теории (R18) знает раздел и тему, но не тип: берём тип раздела, где у темы больше всего заданий
 * (макет R18: «тип — где тема встречается чаще»); при равенстве — первый в каталоге. Темы нет ни у одного — undefined.
 */
export function typeForTopic(options: TrainingOptions, section: Section, topic: string): QuestionType | undefined {
  let best: QuestionType | undefined;
  let most = 0;
  for (const entry of options.types) {
    const found = entry.section === section ? entry.topics.find((item) => item.id === topic) : undefined;
    const count = found ? found.available.easy + found.available.medium + found.available.hard : 0;
    if (count > most) { most = count; best = entry.questionType; }
  }
  return best;
}
const lastRequest = (options: TrainingOptions) => JSON.stringify(presetsOf(options).find((p) => p.kind === 'last')?.request ?? null);
/**
 * Форма из черновика вкладки (ушли на другую вкладку и вернулись) годится, пока сервер не узнал о новой тренировке.
 * Началась новая — с карточки главной, из истории, на другом устройстве — прошлый набор уже другой, и «Настроить»
 * открывает его, а не брошенную раньше форму; явный выбор из адреса при этом сохраняется.
 */
export function restoreBuilder(saved: BuilderState, options: TrainingOptions, section?: BuilderForm['section'], type?: QuestionType, topic?: string): BuilderState {
  if (lastRequest(saved.options) !== lastRequest(options)) return initialBuilder(options, section, type, topic);
  return updateOptions(saved, options);
}
/** Каталог обновляется независимо от формы: убираем только выбор, которого больше нет. */
export function updateOptions(state: BuilderState, options: TrainingOptions): BuilderState {
  if (state.options === options) return state;
  const typeExists = entryOf(options, state.form.section, state.form.type) !== undefined;
  const form = typeExists ? state.form : { ...defaultForm(options, state.form.section), countText: state.form.countText,
    mode: state.form.mode, difficulty: state.form.difficulty };
  const ids = entryOf(options, form.section, form.type)?.topics.map((t) => t.id) ?? [];
  const next = { ...state, options, form: { ...form, topicIds: form.topicIds?.filter((id) => ids.includes(id)) } };
  const old = presetsOf(state.options)[state.preset ?? -1];
  const index = old ? presetsOf(options).findIndex((p) => p.kind === old.kind && JSON.stringify(p.request) === JSON.stringify(old.request) &&
    p.request.questionTypes.every((type) => options.types.some((t) => t.questionType === type)) &&
    (p.request.topicIds ?? []).every((id) => options.types.some((t) => p.request.questionTypes.includes(t.questionType) && t.topics.some((topic) => topic.id === id)))) : -1;
  return { ...next, preset: index < 0 ? undefined : index };
}
export function topicsOf({ options, form }: BuilderState) { return entryOf(options, form.section, form.type)?.topics ?? []; }
export function available(state: BuilderState): number {
  const { form } = state;
  const mixed = form.mode === 'check' && form.mixed;
  const topics = mixed ? state.options.types.filter((t) => t.section === form.section).flatMap((t) => t.topics) : topicsOf(state);
  return topics.filter((t) => mixed || form.topicIds === undefined || form.topicIds.includes(t.id))
    .reduce((sum, t) => sum + (!mixed && form.difficulty ? t.available[form.difficulty] : t.available.easy + t.available.medium + t.available.hard), 0);
}
export function requestOf(state: BuilderState, exam: Exam): TrainingRequest | undefined {
  if (state.preset !== undefined) {
    const preset = presetsOf(state.options)[state.preset]?.request;
    if (!preset) return undefined;
    const request = { ...preset };
    if (request.questionTypes.length > 1) delete request.difficulty;
    return request;
  }
  const { form, options } = state;
  const count = /^\d+$/.test(form.countText) ? Number(form.countText) : 0;
  if (available(state) === 0) return undefined;
  // Сервер присылает один timed-набор для последнего раздела; размер секции общий для Verbal и Quant.
  const timed = options.presets.find((p) => p.kind === 'timed' && p.request.section === form.section) ?? options.presets.find((p) => p.kind === 'timed');
  const questions = form.mode === 'check' ? timed ? Math.min(timed.request.count, options.maxQuestions) : Math.min(count, available(state), options.maxQuestions) : Math.min(count, available(state), options.maxQuestions);
  if (questions < 1) return undefined;
  return { exam, section: form.section, questionTypes: form.mode === 'check' && form.mixed ? options.types.filter((t) => t.section === form.section && t.topics.length).map((t) => t.questionType) : [form.type], count: questions, mode: form.mode,
    ...(form.topicIds && { topicIds: form.topicIds.filter((id) => topicsOf(state).some((topic) => topic.id === id)) }), ...(!(form.mode === 'check' && form.mixed) && form.difficulty && { difficulty: form.difficulty }) };
}
export function minutes(options: TrainingOptions, request: TrainingRequest): number {
  const pace = options.types.find((t) => t.section === request.section && request.questionTypes.includes(t.questionType))?.paceSeconds ?? 0;
  return Math.ceil(request.count * pace / 60);
}
export function toggleTopic(state: BuilderState, id: string): BuilderForm {
  const all = topicsOf(state).map((t) => t.id);
  const current = state.form.topicIds ?? all;
  const next = current.includes(id) ? current.filter((t) => t !== id) : [...current, id];
  return { ...state.form, topicIds: all.length === next.length && all.every((id) => next.includes(id)) ? undefined : next };
}
