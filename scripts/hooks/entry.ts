// Запущен ли модуль командой (node файл.ts), а не загружен тестом. import.meta.main есть только с Node 24.2, а engines
// разрешает 24.0: без него проверки гейта молча не запускались бы и проходили зелёными. Пути сравниваются после
// разыменования ссылок: Node и сам запускает точку входа по настоящему пути.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isEntry(moduleUrl: string): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return fs.realpathSync(script) === fs.realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
