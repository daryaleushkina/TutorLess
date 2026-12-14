import { expect, test } from 'vitest';
import { DEFAULT_FORMS, MAX_SKELETON_FORMS, rememberedForms, rememberForms } from './formCount';

/** Хранилище в памяти; broken — любое обращение бросает (запрет данных сайта). */
function memory(broken = false): () => Storage {
  const data = new Map<string, string>();
  const storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => { if (broken) throw new DOMException('denied', 'SecurityError'); return data.get(key) ?? null; },
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { if (broken) throw new DOMException('denied', 'SecurityError'); data.set(key, value); },
  } satisfies Storage;
  return () => storage;
}

test('первый визит — по умолчанию; потом — последнее число форм этого человека и экзамена', () => {
  const storage = memory();
  expect(rememberedForms('a', 'gre', storage)).toBe(DEFAULT_FORMS);
  rememberForms('a', 'gre', 0, storage);
  rememberForms('a', 'toefl', 3, storage);
  expect(rememberedForms('a', 'gre', storage)).toBe(0);
  expect(rememberedForms('a', 'toefl', storage)).toBe(3);
  // Другой человек на том же устройстве — с числа по умолчанию, и его счёт заменяет чужой.
  expect(rememberedForms('b', 'gre', storage)).toBe(DEFAULT_FORMS);
  rememberForms('b', 'gre', 2, storage);
  expect(rememberedForms('b', 'gre', storage)).toBe(2);
  expect(rememberedForms('a', 'gre', storage)).toBe(DEFAULT_FORMS);
});

test('много форм — не больше потолка заготовок; испорченная запись и недоступное хранилище — по умолчанию', () => {
  const storage = memory();
  rememberForms('a', 'gre', 40, storage);
  expect(rememberedForms('a', 'gre', storage)).toBe(MAX_SKELETON_FORMS);
  storage().setItem('greprep.mock-forms', '{"owner":"a","forms":{"gre":-1}}');
  expect(rememberedForms('a', 'gre', storage)).toBe(DEFAULT_FORMS);
  rememberForms('a', 'gre', 2, storage);
  expect(rememberedForms('a', 'gre', storage)).toBe(2);
  storage().setItem('greprep.mock-forms', 'not json');
  expect(rememberedForms('a', 'gre', storage)).toBe(DEFAULT_FORMS);
  rememberForms('a', 'gre', 0, storage);
  expect(rememberedForms('a', 'gre', storage)).toBe(0);
  const broken = memory(true);
  expect(rememberedForms('a', 'gre', broken)).toBe(DEFAULT_FORMS);
  expect(() => rememberForms('a', 'gre', 2, broken)).not.toThrow();
});
