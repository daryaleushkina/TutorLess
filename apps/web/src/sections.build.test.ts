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

// Обзор 10.12.2026: куски экранов грузятся по своим адресам (?attempt=N для повтора). Под общим именем сборщик отдавал
// всем четырём ссылкам адрес одного файла — занятие словами открывало бы кусок тренировки.
it('у каждого куска экранов свой адрес, и он ведёт к своему модулю', { timeout: 60_000 }, async () => {
  const result = await build({
    root: resolve(import.meta.dirname, '..'),
    configFile: resolve(import.meta.dirname, '../vite.config.ts'),
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = outputs.flatMap((output) => {
    if (!('output' in output)) throw new Error('Ожидалась сборка, а не watch');
    return output.output.filter((file) => file.type === 'chunk');
  });
  const urls = chunks.map((chunk) => chunk.code.match(/training:`([^`]+)`,learn:`([^`]+)`,mock:`([^`]+)`,essay:`([^`]+)`/)).find(Boolean);
  if (!urls) throw new Error('Сборка не содержит адресов кусков экранов');
  const byName = { training: urls[1], learn: urls[2], mock: urls[3], essay: urls[4] };
  expect(new Set(Object.values(byName)).size).toBe(4);
  for (const [name, url] of Object.entries(byName)) {
    const chunk = chunks.find((candidate) => `/${candidate.fileName}` === url);
    expect(chunk?.facadeModuleId, name).toMatch(new RegExp(`/src/${name}/routes\\.lazy\\.tsx$`));
  }
});

