// Для тестов скриптов гейта на TypeScript: запустить модуль «как командой», но без import.meta.main — его нет в
// Node 24.0–24.1, а engines их разрешает. Модуль подгружается import() с argv[1] на себя: так его видит Node без main.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function asEntryWithoutMain(file: string, args: string[]) {
  const code = `process.argv = [process.argv[0], ${JSON.stringify(file)}, ...${JSON.stringify(args)}]; await import(${JSON.stringify(pathToFileURL(file).href)});`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
}
