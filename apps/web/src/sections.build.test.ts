import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { build } from 'vite';

// Тест собирает приложение целиком: под нагрузкой покрытия сборка идёт дольше 5 с по умолчанию.
it('статические зависимости повторяемого пакета разделов загружены вместе с первым экраном', { timeout: 60_000 }, async () => {
  const result = await build({
    root: resolve(import.meta.dirname, '..'),
    configFile: resolve(import.meta.dirname, '../vite.config.ts'),
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = new Map(outputs.flatMap((output) => {
    if (!('output' in output)) throw new Error('Ожидалась сборка, а не watch');
    return output.output.filter((file) => file.type === 'chunk').map((file) => [file.fileName, file] as const);
  }));
  const entry = [...chunks.values()].find((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith('/index.html'));
  const sections = [...chunks.values()].find((chunk) => chunk.facadeModuleId?.endsWith('/sections.lazy.tsx'));
  if (!entry || !sections) throw new Error('Сборка не содержит приложение и пакет разделов');
  const initial = new Set<string>();
  const visit = (name: string) => {
    if (initial.has(name)) return;
    initial.add(name);
    for (const dependency of chunks.get(name)?.imports ?? []) visit(dependency);
  };
  visit(entry.fileName);
  // Новый URL import() сбрасывает отказ самого пакета, но не отказ его статических зависимостей в WebKit.
  expect(sections.imports.filter((dependency) => !initial.has(dependency)),
    'Зависимости разделов, которые могут попасть в офлайн и отравить повтор import()').toEqual([]);
});

// Внешнее ревью 10.12.2026: куски экранов, загруженные своим адресом в обход import() Vite, теряли свой CSS — в сборке
// лежали стили тренировки, слов, пробника и эссе, которые ни одна страница не подключала. Каждый CSS сборки должен быть
// подключён HTML или загрузчиком Vite в JS.
it('у каждого CSS сборки есть кто-то, кто его подключает', { timeout: 60_000 }, async () => {
  const result = await build({
    root: resolve(import.meta.dirname, '..'),
    configFile: resolve(import.meta.dirname, '../vite.config.ts'),
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const files = outputs.flatMap((output) => {
    if (!('output' in output)) throw new Error('Ожидалась сборка, а не watch');
    return output.output;
  });
  const text = files.map((file) => file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source : '').join('\n');
  const css = files.filter((file) => file.type === 'asset' && file.fileName.endsWith('.css')).map((file) => file.fileName);
  expect(css.length).toBeGreaterThan(3);
  const orphans = css.filter((name) => !text.includes(name.split('/').pop()!));
  expect(orphans, 'CSS, который ни HTML, ни JS не подключает').toEqual([]);
});
