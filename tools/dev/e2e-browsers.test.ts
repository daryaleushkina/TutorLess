// Команды `pnpm e2e:browsers up|down` (e2e-browsers.ts): что гасится у слота 0 и у своего слота.
import fs from 'node:fs';
import { expect, it } from 'vitest';
import { browsersCompose, NPM_CACHE_VOLUME } from './e2e-browsers.ts';
import { e2eSlot } from './e2e-slot.ts';

it('up поднимает только браузеры своего проекта compose', () => {
  expect(browsersCompose('up', e2eSlot('3'))).toEqual(expect.arrayContaining(['-p', 'greprep-e2e-3', '--profile', 'e2e']));
  expect(browsersCompose('up', e2eSlot('3')).slice(-4)).toEqual(['up', '-d', '--wait', 'browsers']);
});

it('down слота 0 удаляет только браузеры: общий Postgres и его том остаются', () => {
  const args = browsersCompose('down', e2eSlot('0'));
  expect(args).toEqual(expect.arrayContaining(['-p', 'greprep']));
  expect(args.slice(-4)).toEqual(['rm', '-s', '-f', 'browsers']);
  expect(args).not.toContain('-v');
});

it('down своего слота убирает его проект целиком — с томами и сетью, чтобы они не копились', () => {
  const args = browsersCompose('down', e2eSlot('7'));
  expect(args).toEqual(expect.arrayContaining(['-p', 'greprep-e2e-7']));
  expect(args.slice(-3)).toEqual(['down', '-v', '--remove-orphans']);
});

it('кэш npm в compose.yaml — внешний том с тем именем, что создаёт up: down -v слота его не удалит', () => {
  const compose = fs.readFileSync(new URL('../../compose.yaml', import.meta.url), 'utf8');
  const volume = /^ {2}npmcache:\n((?: {4}.*\n)+)/m.exec(compose.replace(/^ *#.*\n/gm, ''))?.[1] ?? '';
  expect(volume).toContain(`name: ${NPM_CACHE_VOLUME}`);
  expect(volume).toContain('external: true');
});
