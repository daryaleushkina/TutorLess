// Команды `pnpm e2e:browsers up|down` (e2e-browsers.ts): что гасится у слота 0 и у своего слота.
import { expect, it } from 'vitest';
import { browsersCompose } from './e2e-browsers.ts';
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
