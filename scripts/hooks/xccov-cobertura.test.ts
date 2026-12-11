// Покрытие Apple из xccov — в Cobertura для diff-cover: только файлы приложения из репозитория, по строкам.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { asEntryWithoutMain } from './run-as-entry.ts';
import { toCobertura, type XccovArchive, type XccovReport } from './xccov-cobertura.ts';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));

const ROOT = '/repo';
const app = (name: string) => `${ROOT}/apps/apple/GrePrep/${name}`;

const report: XccovReport = {
  targets: [
    { name: 'GrePrep.app', files: [{ path: app('Home.swift') }, { path: app('A & B.swift') }, { path: '/DerivedData/GeneratedAssetSymbols.swift' }] },
    // Клиент договора и тесты — свои цели, порог Apple их не считает, и здесь их нет.
    { name: 'GPAPI', files: [{ path: `${ROOT}/apps/apple/Packages/GPAPI/Sources/Client.swift` }] },
    { name: 'GrePrepTests.xctest', files: [{ path: `${ROOT}/apps/apple/GrePrepTests/HomeTests.swift` }] },
  ],
};

const archive: XccovArchive = {
  [app('Home.swift')]: [
    { line: 1, isExecutable: false },
    { line: 3, isExecutable: true, executionCount: 0 },
    { line: 2, isExecutable: true, executionCount: 4 },
  ],
  [app('A & B.swift')]: [{ line: 1, isExecutable: true, executionCount: 1 }],
  '/DerivedData/GeneratedAssetSymbols.swift': [{ line: 1, isExecutable: true, executionCount: 0 }],
  [`${ROOT}/apps/apple/Packages/GPAPI/Sources/Client.swift`]: [{ line: 1, isExecutable: true, executionCount: 0 }],
  [`${ROOT}/apps/apple/GrePrepTests/HomeTests.swift`]: [{ line: 1, isExecutable: true, executionCount: 1 }],
};

describe('toCobertura', () => {
  const xml = toCobertura(report, archive, ROOT);

  it('файлы приложения — по пути от корня, исполняемые строки по порядку с числом выполнений', () => {
    expect(xml).toContain(
      [
        '      <class name="apps/apple/GrePrep/Home.swift" filename="apps/apple/GrePrep/Home.swift">',
        '        <lines>',
        '          <line number="2" hits="4"/>',
        '          <line number="3" hits="0"/>',
        '        </lines>',
      ].join('\n'),
    );
    expect(xml).not.toContain('number="1" hits="0"/>\n          <line number="2"');
  });

  it('клиент договора, тесты и файлы вне репозитория не попадают', () => {
    for (const outside of ['GPAPI/Sources', 'GrePrepTests', 'GeneratedAssetSymbols']) expect(xml).not.toContain(outside);
  });

  it('спецсимволы пути экранированы, итог строк — в корне отчёта', () => {
    expect(xml).toContain('filename="apps/apple/GrePrep/A &amp; B.swift"');
    expect(xml).toContain('<coverage lines-valid="3" lines-covered="2" version="xccov">');
    expect(xml).toContain('<source>/repo</source>');
  });
});

describe('запуск из командной строки', () => {
  it('без import.meta.main (Node 24.0–24.1) отчёт всё равно пишется', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-xccov-')));
    try {
      const reportFile = path.join(dir, 'report.json');
      const archiveFile = path.join(dir, 'archive.json');
      fs.writeFileSync(reportFile, JSON.stringify({ targets: [{ name: 'GrePrep.app', files: [{ path: `${dir}/A.swift` }] }] }));
      fs.writeFileSync(archiveFile, JSON.stringify({ [`${dir}/A.swift`]: [{ line: 4, isExecutable: true, executionCount: 0 }] }));
      const r = asEntryWithoutMain(path.join(HOOKS, 'xccov-cobertura.ts'), [reportFile, archiveFile, dir]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('<class name="A.swift" filename="A.swift">');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
