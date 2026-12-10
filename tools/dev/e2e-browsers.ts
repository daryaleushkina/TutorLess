import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { e2eSlot } from './e2e-slot.ts';

const COMPOSE = fileURLToPath(new URL('../../compose.yaml', import.meta.url));
/** Общий кэш npm браузеров e2e: внешний том из compose.yaml, один на все слоты. */
export const NPM_CACHE_VOLUME = 'greprep_npmcache';

/** Аргументы docker для `pnpm e2e:browsers up|down` своего слота. */
export function browsersCompose(action: 'up' | 'down', slot: ReturnType<typeof e2eSlot>): string[] {
  const project = ['compose', '--env-file', '/dev/null', '-f', COMPOSE, '-p', slot.composeProject, '--profile', 'e2e'];
  if (action === 'up') return [...project, 'up', '-d', '--wait', 'browsers'];
  // Слот 0 делит проект «greprep» с общим Postgres — удаляются только браузеры. У слота N проект свой: down -v убирает его
  // контейнеры, сеть и тома (базу, если её поднимали в слоте); общий кэш npm внешний и остаётся. Раньше и здесь удалялся
  // только контейнер, и тома с сетями слотов копились: 11.12.2026 их было 11 и 13 (уборка — tools/dev/autoclean.mjs).
  return slot.slot === 0 ? [...project, 'rm', '-s', '-f', 'browsers'] : [...project, 'down', '-v', '--remove-orphans'];
}

function main() {
  const action = process.argv[2];
  if (action !== 'up' && action !== 'down') throw new Error('Usage: pnpm e2e:browsers up|down');
  const slot = e2eSlot();
  const docker = (args: string[]) => {
    const run = spawnSync('docker', args, { stdio: 'inherit', env: { ...process.env, E2E_BROWSERS_PORT: String(slot.browsersPort) } });
    if (run.error) throw run.error;
    return run.status ?? 1;
  };
  // Внешний том compose сам не создаёт; на уже созданном команда ничего не меняет.
  const ready = action === 'up' ? docker(['volume', 'create', NPM_CACHE_VOLUME]) : 0;
  process.exitCode = ready === 0 ? docker(browsersCompose(action, slot)) : ready;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
