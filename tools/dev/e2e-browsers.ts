import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { e2eSlot } from './e2e-slot.ts';

const COMPOSE = fileURLToPath(new URL('../../compose.yaml', import.meta.url));

/** Аргументы docker для `pnpm e2e:browsers up|down` своего слота. */
export function browsersCompose(action: 'up' | 'down', slot: ReturnType<typeof e2eSlot>): string[] {
  const project = ['compose', '--env-file', '/dev/null', '-f', COMPOSE, '-p', slot.composeProject, '--profile', 'e2e'];
  if (action === 'up') return [...project, 'up', '-d', '--wait', 'browsers'];
  // Слот 0 делит проект «greprep» с общим Postgres — удаляются только браузеры. У слота N проект свой: down -v убирает его
  // контейнеры, сеть и тома (кэш npm, база, если её поднимали в слоте). Раньше и здесь удалялся только контейнер, и тома
  // с сетями слотов копились: 11.12.2026 их было 11 и 13 (уборка — tools/dev/autoclean.mjs).
  return slot.slot === 0 ? [...project, 'rm', '-s', '-f', 'browsers'] : [...project, 'down', '-v', '--remove-orphans'];
}

function main() {
  const action = process.argv[2];
  if (action !== 'up' && action !== 'down') throw new Error('Usage: pnpm e2e:browsers up|down');
  const slot = e2eSlot();
  const run = spawnSync('docker', browsersCompose(action, slot), {
    stdio: 'inherit', env: { ...process.env, E2E_BROWSERS_PORT: String(slot.browsersPort) },
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
