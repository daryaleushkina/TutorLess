// Мутации по изменённым строкам: «сломал строку — упал ли тест» делает гейт, а не ревьюер (решения Даши 10.12.2026,
// agent-tasks/2026-12-10-code-review/s6/TASK-mutations.md; замеры и ловушки — tools-research.md, раздел 9).
// Зовёт scripts/hooks/gate-mutations (его — scripts/hooks/gate); здесь вся логика, там — вход.
//
//   Go — gremlins v0.8.0 по модулю целиком: сухой прогон по разнице с базой (профиль покрытия гейта, иначе свой)
//        даёт покрытых мутантов, из них — не больше одного на строку и 20 на пуш; прогон --cross-package по одному
//        (параллельные прогоны тестов с базой дают ложное «убит», tools-research.md 9.2; с GATE_MUTATIONS_GO_WORKERS
//        — не больше 4 воркеров, и каждое «убит» перепроверяется одним, см. goWorkers).
//   TS — Stryker 10.1.1 на проекте unit (stryker.config.mjs) по изменённым строкам (не больше 20) и коду из импортов
//        изменённых тестов (не больше 3 файлов), каждый раз заново.
//   Пометки //nomutant:<оператор> <причина> и // Stryker disable next-line <оператор>: <причина> — причина только
//        из списка (equivalent, time, logging), новые показываются списком; без причины — красный.
//   Дубль при написании теста — предупреждение: новый или изменённый тест TS не убивает ни одного мутанта, которого
//        не убивают другие; покрытие нового теста Go целиком входит в покрытие соседей по пакету.
//
// Подкоманды для еженедельного полного прогона (.github/workflows/mutation-weekly.yml): plan и summary.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import strykerConfig from '../../stryker.config.mjs';
import { isEntry } from './entry.ts';

/** Первый день, когда выжившие мутанты останавливают пуш. До него — только предупреждение: решение Даши 10.12.2026
 *  «две недели только показываем, потом пуш останавливается». День — по Москве (вход gate-mutations передаёт дату с
 *  TZ=Europe/Moscow): на Маке и в CI один и тот же. GATE_MUTATIONS=warn|block главнее даты. */
export const BLOCK_FROM = '2026-12-25';
export const GREMLINS = 'github.com/go-gremlins/gremlins/cmd/gremlins@v0.8.0';
export const STRYKER_VERSION = '10.1.1';
/** Не больше одного мутанта на строку и 20 на пуш — как у Google (tools-research.md 9.1, 9.3). */
export const LIMIT = 20;
/** Воркеры gremlins. Потолок — 4 на тестах с базой (решение Даши 10.12.2026), по умолчанию — один: параллельные прогоны
 *  тестов с общей базой дают ложное «убит» (поймано и здесь: 4 воркера, idempotency.go:49), а перепроверка каждого «убит»
 *  одним воркером стоит почти столько же, сколько прогон всех по одному — убитых 80–90 %, и каждый прогон и так занимает
 *  все ядра (go test гоняет пакет мутанта и всех зависимых разом). Замер 11.12.2026 на 12 мутантах service и
 *  maintenance (Мак под чужой нагрузкой 50–130): по одному — 288 с; в 4 воркера — 200 с и перепроверка убитых — ещё
 *  249 с. GATE_MUTATIONS_GO_WORKERS=2…4 включает параллельный прогон с перепроверкой. */
export const GO_WORKERS_MAX = 4;
export function goWorkers(value: string | undefined): number {
  if (!value) return 1;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > GO_WORKERS_MAX) throw new Error(`GATE_MUTATIONS_GO_WORKERS=${value}: от 1 до ${GO_WORKERS_MAX}`);
  return n;
}
export const REASONS = ['equivalent', 'time', 'logging'] as const;
/** Сгенерированный код и помощники тестов: так же их не считает порог покрытия Go в scripts/hooks/gate. */
export const GO_EXCLUDE = 'internal/(api|db|oidctest|testdb)/';
/** Срок прогона одного мутанта: в режиме --mutant у gremlins нет прогона покрытия, от которого считать. Пакеты, которые
 *  зависят от изменённого, идут за 10–40 с (замер 11.12.2026 под нагрузкой). */
const GO_MUTANT_TIMEOUT = '2m';
const GO_MUTANT_TIMEOUT_MS = 2 * 60_000;
/** Срок повторного прогона мутанта, который не уложился в GO_MUTANT_TIMEOUT. */
const GO_RECHECK_TIMEOUT = '4m';
/** Файлы кода из импортов изменённых тестов (их мутанты нужны проверке на дубль) — не больше стольких на пуш: файл
 *  целиком — сотни мутантов, а время прогона Stryker растёт с ними. */
const TS_IMPORT_FILES = 3;
/** Проверка тестов Go на дубль — одиночный прогон на тест и один прогон пакета без них; больше этого на пуш не
 *  проверяется. */
const GO_DUP_LIMIT = 20;

// ─── Режим ───

export type Mode = 'warn' | 'block';

export function resolveMode(override: string | undefined, today: string): Mode {
  if (override === 'warn' || override === 'block') return override;
  if (override) throw new Error(`GATE_MUTATIONS=${override}: можно только warn или block`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`дата «${today}» — не ГГГГ-ММ-ДД`);
  return today >= BLOCK_FROM ? 'block' : 'warn';
}

// ─── Разница с базой ───

/** Добавленные строки файла: номер в новой версии → текст. */
export type FileChanges = Map<number, string>;
export type Changes = Map<string, FileChanges>;

const unquote = (name: string) => (name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1).replace(/\\(.)/g, '$1') : name);

/** Разбор `git diff --unified=0`: добавленные и изменённые строки по файлам (пути от корня репозитория). */
export function parseDiff(diff: string): Changes {
  const changes: Changes = new Map();
  let file: FileChanges | undefined;
  let header = false;
  let line = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      header = true;
      file = undefined;
      continue;
    }
    if (header) {
      // Строки «--- »/«+++ » бывают и в теле: удалённая строка «-- x» — это «--- x». Имя файла — только в заголовке.
      if (raw.startsWith('+++ ')) {
        const name = unquote(raw.slice(4));
        if (name !== '/dev/null') {
          const rel = name.startsWith('b/') ? name.slice(2) : name;
          file = changes.get(rel) ?? new Map();
          changes.set(rel, file);
        }
        continue;
      }
      if (!raw.startsWith('@@')) continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      header = false;
      line = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+')) file.set(line++, raw.slice(1));
    else if (raw.startsWith(' ')) line++;
  }
  for (const [name, lines] of changes) if (lines.size === 0) changes.delete(name);
  return changes;
}

// ─── Что мутируется ───

const GO_EXCLUDED = new RegExp(`^server/${GO_EXCLUDE}`);
export const isGoSource = (file: string) =>
  file.startsWith('server/') && file.endsWith('.go') && !file.endsWith('_test.go') && !GO_EXCLUDED.test(file);
export const isGoTest = (file: string) => file.startsWith('server/') && file.endsWith('_test.go');

// Код TypeScript — ровно mutate из stryker.config.mjs: список один на гейт и на еженедельный прогон.
const tsMutate: string[] = strykerConfig.mutate ?? [];
const tsInclude = tsMutate.filter((glob) => !glob.startsWith('!'));
const tsExclude = tsMutate.filter((glob) => glob.startsWith('!')).map((glob) => glob.slice(1));
export const isTsSource = (file: string) =>
  tsInclude.some((glob) => path.matchesGlob(file, glob)) && !tsExclude.some((glob) => path.matchesGlob(file, glob));
/** Тесты unit того же кода (vitest.stryker.config.ts): .test.ts рядом с ним. */
export const isTsTest = (file: string) =>
  file.endsWith('.test.ts') && tsInclude.some((glob) => path.matchesGlob(file.replace(/\.test\.ts$/, '.ts'), glob));

// ─── Пометки-глушилки ───

export type Mark = { file: string; line: number; text: string; problem?: string };

const reasonProblem = (reason: string) =>
  new RegExp(`^(${REASONS.join('|')})(?=$|[\\s:,.;—–-])`).test(reason)
    ? undefined
    : `причина — только ${REASONS.join(', ')} (решение Даши 10.12.2026)${reason ? `, а здесь «${reason}»` : ', а её нет'}`;

/** gremlins: «//nomutant:t1,t2 причина» — список операторов кончается на пробеле не у запятой (как в gremlins). */
function splitGoDirective(rest: string): [string, string] {
  for (let i = 0; i < rest.length; i++) {
    if (!/\s/.test(rest[i] ?? '')) continue;
    const before = rest.slice(0, i).trimEnd();
    const after = rest.slice(i).trimStart();
    if (before.endsWith(',') || after.startsWith(',')) continue;
    return [before.trim(), after.trim()];
  }
  return [rest.trim(), ''];
}

/** Пометка Go — только в конце строки с кодом и с названным оператором. Где она стоит, решает, что gremlins глушит
 *  (engine/directives.go): на своей строке — весь следующий узел (функцию целиком), до package и на его строке — весь
 *  файл, после закрывающей скобки — всю инструкцию, которую та закрывает; all — все операторы. */
export function checkGoMark(text: string): string | undefined {
  const at = text.search(/\/\/\s*nomutant\b/);
  const code = text.slice(0, at).trim();
  const comment = text.slice(at).trim();
  if (!comment.startsWith('//nomutant:')) {
    return 'gremlins такую пометку не видит — нужно //nomutant:<оператор> <причина>, без пробела после //';
  }
  if (!code) return 'только в конце строки с кодом: на своей строке пометка глушит весь следующий узел (функцию целиком), а до package — весь файл';
  if (/^package\s/.test(code)) return 'у package пометка глушит весь файл — только в конце строки с кодом, который она касается';
  if (/^[)}\],;\s]+$/.test(code)) return 'после закрывающей скобки пометка глушит всю инструкцию, которую та закрывает, — ставь её на строку с оператором';
  const [types, reason] = splitGoDirective(comment.slice('//nomutant:'.length));
  if (!types) return 'нет оператора: //nomutant:<оператор> <причина>, оператор — как в выводе гейта (conditionals-boundary…)';
  if (types.split(',').some((type) => type.trim() === 'all')) return 'без all: назови оператор из вывода гейта (conditionals-boundary…)';
  return reasonProblem(reason);
}

export function checkTsMark(text: string): string | undefined {
  const comment = text.slice(text.search(/Stryker\s+(disable|restore)\b/i));
  const match = /^Stryker\s+disable\s+next-line\s+([\w\s,]+?)\s*:\s*(.*?)\s*(\*\/.*)?$/.exec(comment);
  if (!match) return 'только «// Stryker disable next-line <оператор>: <причина>» — на одну строку, с оператором и причиной';
  return reasonProblem(match[2] ?? '');
}

/** Пометки в добавленных строках кода, который мутируется: Go — по строкам; TS — строкой, пока файл не разобран
 *  (tsMarks разбирает комментарии файла целиком). */
export function findMarks(changes: Changes): Mark[] {
  const marks: Mark[] = [];
  for (const [file, lines] of changes) {
    const check = isGoSource(file) ? checkGoMark : isTsSource(file) ? checkTsMark : undefined;
    const pattern = isGoSource(file) ? /\/\/\s*nomutant\b/ : /\/[/*].*\bStryker\s+(disable|restore)\b/i;
    if (!check) continue;
    for (const [line, text] of lines) {
      if (!pattern.test(text)) continue;
      const problem = check(text);
      marks.push({ file, line, text: text.trim(), ...(problem ? { problem } : {}) });
    }
  }
  return marks.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Директива Stryker в комментарии — то же выражение, что у его инструментатора (directive-bookkeeper.js, 10.1.1). */
const STRYKER_DIRECTIVE = /^\s?Stryker (disable|restore)(?: (next-line))? ([a-zA-Z, ]+)(?::(.+)?)?/;

type BabelComment = { type: 'CommentLine' | 'CommentBlock'; value: string; loc: { start: { line: number }; end: { line: number } } };

/** Пометки Stryker в изменённом коде TS — по комментариям файла, разобранного тем же парсером, что у Stryker: директива
 *  бывает и в многострочном «/* … *\/», которого построчный поиск не видит, а «Stryker disable all» в нём глушит все
 *  мутанты файла ниже. Пометка изменена, если её комментарий задевает изменённые строки. Файл не разобрался — пометки
 *  этого файла остаются построчными (findMarks). */
export async function tsMarks(root: string, changes: Changes, lineMarks: Mark[]): Promise<Mark[]> {
  const { parse } = await import('@babel/parser');
  const out = lineMarks.filter((m) => !isTsSource(m.file));
  for (const [file, lines] of changes) {
    if (!isTsSource(file)) continue;
    let comments: BabelComment[];
    try {
      const content = fs.readFileSync(path.join(root, file), 'utf8');
      comments = (parse(content, { sourceType: 'module', plugins: ['typescript'], errorRecovery: true }).comments ?? []) as unknown as BabelComment[];
    } catch {
      out.push(...lineMarks.filter((m) => m.file === file));
      continue;
    }
    for (const c of comments) {
      if (!STRYKER_DIRECTIVE.test(c.value)) continue;
      const touched = [...lines.keys()].some((n) => n >= c.loc.start.line && n <= c.loc.end.line);
      if (!touched) continue;
      const flat = c.value.replace(/\s+/g, ' ').trim();
      const text = c.type === 'CommentLine' ? `// ${flat}` : `/* ${flat} */`;
      const problem = checkTsMark(text) ?? (c.loc.start.line === c.loc.end.line ? undefined : 'пометка Stryker — одной строкой «// Stryker disable next-line <оператор>: <причина>»');
      out.push({ file, line: c.loc.start.line, text, ...(problem ? { problem } : {}) });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Пометки Go, которые по разбору gremlins глушат больше своей строки: в конце «}()», «}, nil)» или многострочного
 *  вызова пометка достаётся всей инструкции выше (gomarks.go рядом — тот же разбор, что у gremlins v0.8.0). Такие —
 *  красные, как и другие формы, которые глушат больше нужного. Разбор не удался — тоже красный: не проверено. */
export function checkGoMarkScopes(root: string, marks: Mark[], env: NodeJS.ProcessEnv): void {
  const go = marks.filter((m) => isGoSource(m.file) && m.problem === undefined);
  if (go.length === 0) return;
  const r = run('go', ['run', path.join(path.dirname(fileURLToPath(import.meta.url)), 'gomarks.go'), ...go.map((m) => `${m.file}:${m.line}`)], { cwd: root, env });
  if (r.status !== 0) {
    for (const m of go) m.problem = `не проверить, что глушит пометка: go run gomarks.go — код ${r.status}${r.stderr.trim() ? `, ${oneLine(r.stderr.trim(), 200)}` : ''}`;
    return;
  }
  const wide = new Map<string, number>();
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const m = /^(.*):(\d+):(\d+)$/.exec(line);
    if (m) wide.set(`${m[1]}:${m[2]}`, Number(m[3]));
  }
  for (const m of go) {
    const start = wide.get(`${m.file}:${m.line}`);
    if (start !== undefined) m.problem = `пометка глушит всю инструкцию со строки ${start} по эту (так её привязывает gremlins) — ставь её на строку с оператором`;
  }
}

// ─── Отбор: не больше одного на строку и LIMIT на пуш, детерминированно по хешу ───

export const hash = (key: string) => createHash('sha1').update(key).digest('hex');

export type Located = { file: string; line: number; key: string };

/** Строки для проверки — не больше limit, по хешу их первого мутанта; у каждой — все её мутанты по хешу: если первый не
 *  собрался (NOT VIABLE), строку проверяет следующий. Одна правка — один и тот же отбор на Маке и в CI. */
export function pickLines<T extends Located>(items: T[], limit = LIMIT): T[][] {
  const lines = new Map<string, { item: T; h: string }[]>();
  for (const item of items) {
    const where = `${item.file}:${item.line}`;
    lines.set(where, [...(lines.get(where) ?? []), { item, h: hash(item.key) }]);
  }
  const order = (a: { h: string }, b: { h: string }) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0);
  return [...lines.values()].map((line) => line.sort(order)).sort((a, b) => order(a[0] ?? { h: '' }, b[0] ?? { h: '' }))
    .slice(0, limit).map((line) => line.map(({ item }) => item));
}

/** По одному на строку (наименьший хеш), не больше limit строк. */
export const pick = <T extends Located>(items: T[], limit = LIMIT): T[] => pickLines(items, limit).flatMap((line) => line.slice(0, 1));

// ─── Выжившие: что заменено и что сделать ───

export type Survivor = {
  file: string;
  line: number;
  key: string;
  lang: 'go' | 'ts';
  /** Имя оператора для пометки: conditionals-boundary (gremlins) или EqualityOperator (Stryker). */
  mutator: string;
  from: string;
  to: string;
  source: string;
  hint: string;
  note?: string;
};

const GO_OPERATORS = ['&^=', '<<=', '>>=', '&&', '||', '<=', '>=', '==', '!=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '&^', '++', '--', 'break', 'continue', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>'];
/** Замены gremlins v0.8.0 (internal/engine/mappings.go). */
const GO_MUTATIONS: Record<string, Record<string, string>> = {
  ARITHMETIC_BASE: { '+': '-', '*': '/', '/': '*', '%': '*', '-': '+' },
  CONDITIONALS_BOUNDARY: { '>=': '>', '>': '>=', '<=': '<', '<': '<=' },
  CONDITIONALS_NEGATION: { '==': '!=', '>=': '<', '>': '<=', '<=': '>', '<': '>=', '!=': '==' },
  INCREMENT_DECREMENT: { '--': '++', '++': '--' },
  INVERT_ASSIGNMENTS: { '+=': '-=', '*=': '/=', '/=': '*=', '%=': '*=', '-=': '+=' },
  INVERT_BITWISE: { '&': '|', '|': '&', '^': '&', '&^': '&', '<<': '>>', '>>': '<<' },
  INVERT_BWASSIGN: { '&=': '|=', '|=': '&=', '^=': '&=', '&^=': '&=', '<<=': '>>=', '>>=': '<<=' },
  INVERT_LOGICAL: { '&&': '||', '||': '&&' },
  INVERT_LOOPCTRL: { break: 'continue', continue: 'break' },
  INVERT_NEGATIVES: { '-': '+' },
  REMOVE_SELF_ASSIGNMENTS: Object.fromEntries(['+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '&^='].map((op) => [op, '='])),
};
const GO_HINTS: Record<string, string> = {
  CONDITIONALS_BOUNDARY: 'нет случая ровно на границе — добавь значение, равное порогу',
  CONDITIONALS_NEGATION: 'условие перевёрнуто, а тесты зелёные — нет случая для одной из веток',
  ARITHMETIC_BASE: 'результат вычисления ничего не меняет в проверках — тест, где он влияет на ответ',
  INCREMENT_DECREMENT: 'шаг счётчика не проверяется — тест на итог счётчика или число повторов',
  INVERT_NEGATIVES: 'знак не проверяется — случай, где он меняет ответ',
  INVERT_LOGICAL: 'нет случая, где одна часть условия истинна, а другая ложна',
  INVERT_LOOPCTRL: 'нет случая, где цикл продолжается после этой точки',
};
const TS_HINTS: Record<string, string> = {
  EqualityOperator: 'сравнение или граница не проверены — случай ровно на границе или с другим знаком',
  ConditionalExpression: 'условие заменено на true или false, а тесты зелёные — нет случая для другой ветки',
  LogicalOperator: 'нет случая, где одна часть условия истинна, а другая ложна',
  BooleanLiteral: 'значение true/false (или !) ничего не меняет в проверках',
  ArithmeticOperator: 'результат вычисления ничего не меняет в проверках — тест, где он влияет на ответ',
  BlockStatement: 'тело блока убрано, а тесты зелёные — проверь, что оно делает',
  MethodExpression: 'вызов заменён другим методом, а тесты зелёные — проверь результат',
  OptionalChaining: 'нет случая с null или undefined',
  UnaryOperator: 'знак или отрицание не проверены',
  UpdateOperator: 'шаг счётчика не проверяется',
  AssignmentOperator: 'итог накопления не проверяется',
  ArrowFunction: 'функцию заменили пустой, а тесты зелёные — проверь, что она возвращает',
};

const oneLine = (text: string, max = 70) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** Оператор Go в строке по столбцу gremlins (столбец — в байтах UTF-8, с единицы). */
export function goOperatorAt(source: string, column: number): string {
  const rest = Buffer.from(source, 'utf8').subarray(column - 1).toString('utf8');
  return GO_OPERATORS.find((op) => rest.startsWith(op) && (!/^[a-z]/.test(op) || !/^\w/.test(rest.slice(op.length)))) ?? '?';
}

export function describeGo(type: string, source: string, column: number) {
  const from = goOperatorAt(source, column);
  const to = GO_MUTATIONS[type]?.[from] ?? '?';
  const key = type.toLowerCase().replace(/_/g, '-');
  return { from, to, mutator: key, hint: GO_HINTS[type] ?? 'проверки не замечают этой замены — допиши проверку' };
}

export const markAdvice = (survivor: Pick<Survivor, 'lang' | 'mutator'>) =>
  survivor.lang === 'go'
    ? `//nomutant:${survivor.mutator} ${REASONS.join('|')}: почему`
    : `// Stryker disable next-line ${survivor.mutator}: ${REASONS.join('|')} — почему`;

// ─── Отчёт gremlins ───

export type GremlinsMutation = { id?: string; type: string; status: string; line: number; column: number };
export type GremlinsReport = { files: { file_name: string; mutations: GremlinsMutation[] | null }[] | null };

export type GoMutant = Located & { id: string; type: string; column: number; status: string };

/** Мутанты отчёта gremlins с путями от корня репозитория (gremlins считает их от server/). */
export function goMutants(report: GremlinsReport): GoMutant[] {
  return (report.files ?? []).flatMap((file) =>
    (file.mutations ?? []).map((m) => {
      const name = `server/${file.file_name}`;
      return { file: name, line: m.line, column: m.column, type: m.type, status: m.status, id: m.id ?? '', key: `${name}:${m.line}:${m.column}:${m.type}` };
    }),
  );
}

// ─── Отчёт Stryker (mutation-testing-report-schema) ───

type Position = { line: number; column: number };
export type StrykerMutant = {
  id: string;
  mutatorName: string;
  replacement?: string;
  status: string;
  location: { start: Position; end: Position };
  killedBy?: string[];
  coveredBy?: string[];
};
export type StrykerReport = {
  files: Record<string, { source: string; mutants: StrykerMutant[] }>;
  testFiles?: Record<string, { tests: { id: string; name: string; location?: { start: Position } }[] }>;
};

export function snippet(source: string, { start, end }: { start: Position; end: Position }): string {
  const lines = source.split('\n').slice(start.line - 1, end.line);
  if (lines.length === 0) return '';
  if (lines.length === 1) return (lines[0] ?? '').slice(start.column - 1, end.column - 1);
  lines[0] = (lines[0] ?? '').slice(start.column - 1);
  lines[lines.length - 1] = (lines[lines.length - 1] ?? '').slice(0, end.column - 1);
  return lines.join('\n');
}

/** Выжившие Stryker в добавленных строках, по одному на строку. */
export function tsSurvivors(report: StrykerReport, changes: Changes): Survivor[] {
  const found: Survivor[] = [];
  for (const [file, { source, mutants }] of Object.entries(report.files)) {
    const lines = changes.get(file);
    if (!lines) continue;
    const text = source.split('\n');
    for (const m of mutants) {
      if (m.status !== 'Survived' || !lines.has(m.location.start.line)) continue;
      found.push({
        file, line: m.location.start.line, key: `${file}:${m.location.start.line}:${m.location.start.column}:${m.mutatorName}:${m.replacement ?? ''}`,
        lang: 'ts', mutator: m.mutatorName, from: oneLine(snippet(source, m.location), 50), to: oneLine(m.replacement ?? '', 50),
        source: oneLine(text[m.location.start.line - 1] ?? '', 100), hint: TS_HINTS[m.mutatorName] ?? 'проверки не замечают этой замены — допиши проверку',
      });
    }
  }
  return found;
}

/** Тест «изменён», если добавленная строка лежит между его началом и началом следующего теста файла. */
type ChangedTest = { ids: string[]; name: string; file: string; line: number };

/** Изменённые тесты TS. Место теста — весь вызов it(…)/test(…), включая таблицу it.each: у случаев таблицы Stryker даёт
 *  одно место, после таблицы, и по нему одному правка таблицы выпадала бы или доставалась соседнему тесту. Случаи с общим
 *  вызовом — один тест (ids — все случаи). Вызовы находит ranges (разбор файла); без него — от места теста до места
 *  следующего, как раньше. */
export function changedTsTests(report: StrykerReport, changes: Changes, calls: (file: string) => [number, number][] | undefined = () => undefined): ChangedTest[] {
  const out: ChangedTest[] = [];
  for (const [file, { tests }] of Object.entries(report.testFiles ?? {})) {
    const lines = changes.get(file);
    if (!lines || !isTsTest(file)) continue;
    const changed = [...lines.keys()];
    const located = tests.filter((t) => t.location).sort((a, b) => (a.location?.start.line ?? 0) - (b.location?.start.line ?? 0));
    const ranges = calls(file);
    const groups = new Map<string, ChangedTest>();
    located.forEach((test, i) => {
      const at = test.location?.start.line ?? 0;
      // Самый узкий вызов теста, в котором стоит место Stryker: describe снаружи шире.
      const call = ranges?.filter(([a, b]) => a <= at && at <= b).sort((x, y) => x[1] - x[0] - (y[1] - y[0]))[0];
      const [start, end] = call ?? [at, (located[i + 1]?.location?.start.line ?? Number.MAX_SAFE_INTEGER) - 1];
      if (!changed.some((line) => line >= start && line <= end)) return;
      const key = call ? `${start}-${end}` : test.id;
      const group = groups.get(key);
      if (group) group.ids.push(test.id);
      else groups.set(key, { ids: [test.id], name: test.name, file, line: start });
    });
    out.push(...groups.values());
  }
  return out;
}

const TEST_CALLEES = new Set(['it', 'test']);

/** Строки вызовов it(…)/test(…) файла, с it.each(…)(…), it.only, it.skip, test.concurrent и т. п. Не разобрался —
 *  undefined. */
export async function testCallRanges(root: string, file: string): Promise<[number, number][] | undefined> {
  const { parse } = await import('@babel/parser');
  type Node = { type: string; loc?: { start: { line: number }; end: { line: number } }; callee?: Node; object?: Node; name?: string; [key: string]: unknown };
  let ast: Node;
  try {
    ast = parse(fs.readFileSync(path.join(root, file), 'utf8'), { sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: true }) as unknown as Node;
  } catch {
    return undefined;
  }
  // it, it.each, it.only.each, it.each(table) — корень цепочки вызовов и свойств.
  const head = (n: Node | undefined): string | undefined => {
    if (!n) return undefined;
    if (n.type === 'Identifier') return n.name;
    if (n.type === 'MemberExpression') return head(n.object);
    if (n.type === 'CallExpression') return head(n.callee);
    return undefined;
  };
  const out: [number, number][] = [];
  // Вызов «each с таблицей» — сам вызов, но лишь голова внешнего вызова с именем и телом: место теста — весь внешний.
  const heads = new Set<Node>();
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const node = n as Node;
    if (node.type === 'CallExpression' && node.loc && TEST_CALLEES.has(head(node.callee) ?? '')) {
      if (node.callee?.type === 'CallExpression') heads.add(node.callee);
      if (!heads.has(node)) out.push([node.loc.start.line, node.loc.end.line]);
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'loc' && key !== 'leadingComments' && key !== 'trailingComments') walk(value);
  };
  walk(ast);
  return out;
}

export type Duplicate = { name: string; file: string; line: number; killed: number; detail: string };

/**
 * Тест-дубль TS: среди мутантов, которых прогон проверил заново или законно взял из файла (targets), он не убивает ни
 * одного, которого не убили бы и другие тесты. Нужна полная матрица (disableBail в stryker.config.mjs).
 */
export function tsDuplicates(report: StrykerReport, changes: Changes, targets: Map<string, Set<number> | 'all'>, calls?: (file: string) => [number, number][] | undefined): Duplicate[] {
  const counted = Object.entries(report.files).flatMap(([file, { mutants }]) => {
    const target = targets.get(file);
    if (!target) return [];
    return mutants.filter((m) => target === 'all' || target.has(m.location.start.line));
  });
  return changedTsTests(report, changes, calls).flatMap((test) => {
    const mine = (ids: string[] | undefined) => ids?.some((id) => test.ids.includes(id)) ?? false;
    const kills = counted.filter((m) => mine(m.killedBy));
    // Мутант, которого убивают только случаи этого теста, — его собственный вклад.
    if (kills.some((m) => m.killedBy?.every((id) => test.ids.includes(id)))) return [];
    // Тест не доходит ни до одного мутанта — проверяет то, чего операторы не меняют (тексты, регулярные выражения,
    // код вне импортов): судить не по чему.
    if (kills.length === 0 && !counted.some((m) => mine(m.coveredBy))) return [];
    return [{
      name: test.name, file: test.file, line: test.line, killed: kills.length,
      detail: kills.length === 0 ? 'доходит до мутантов, но не убил ни одного' : `убитых им мутантов — ${kills.length}, и каждого убивает ещё другой тест`,
    }];
  });
}

// ─── Тесты Go: изменённые Test… и покрытие на тест ───

/** Изменённые верхние функции Test… файла: от «func TestX(t *testing.T)» до закрывающей скобки в начале строки. */
export function changedGoTests(text: string, changed: Set<number>): { name: string; line: number }[] {
  const lines = text.split('\n');
  const out: { name: string; line: number }[] = [];
  lines.forEach((line, i) => {
    const match = /^func (Test\w*)\(\s*\w+\s+\*testing\.T\s*\)/.exec(line);
    if (!match?.[1]) return;
    let end = i;
    while (end + 1 < lines.length && lines[end] !== '}') end++;
    for (let n = i + 1; n <= end + 1; n++) {
      if (changed.has(n)) {
        out.push({ name: match[1], line: i + 1 });
        return;
      }
    }
  });
  return out;
}

/** Блоки профиля покрытия Go, которые выполнились (без сгенерированного и помощников тестов). */
export function coveredBlocks(profile: string): Set<string> {
  const blocks = new Set<string>();
  for (const line of profile.split('\n')) {
    const match = /^(.+:\d+\.\d+,\d+\.\d+) \d+ (\d+)$/.exec(line);
    if (match?.[1] && Number(match[2]) > 0 && !new RegExp(`/${GO_EXCLUDE}`).test(match[1])) blocks.add(match[1]);
  }
  return blocks;
}

// ─── Запуск ───

type Run = { status: number | null; stdout: string; stderr: string; timedOut: boolean };

const MINUTE = 60_000;
/** Срок команды по умолчанию: зависший git или pnpm не должен держать гейт часами. */
const COMMAND_TIMEOUT_MS = 10 * MINUTE;

/** Команда со сроком. По сроку — SIGTERM: gremlins и Stryker на него гасят своих потомков (go test, vitest). */
export function run(command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; log?: string; timeoutMs?: number }): Run {
  const result = spawnSync(command, args, {
    cwd: options.cwd, env: options.env ?? process.env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS, killSignal: 'SIGTERM',
  });
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (options.log) {
    fs.appendFileSync(options.log, `$ ${command} ${args.join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}${timedOut ? '\n(остановлено по сроку)' : ''}\n`);
  }
  if (result.error) return { status: null, stdout: result.stdout ?? '', stderr: String(result.error), timedOut };
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', timedOut };
}

function runAsync(command: string, args: string[], options: { cwd: string; log: string; timeoutMs: number }): Promise<number | null> {
  return new Promise((resolve) => {
    const out = fs.openSync(options.log, 'a');
    const child = spawn(command, args, { cwd: options.cwd, stdio: ['ignore', out, out] });
    const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs);
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.closeSync(out);
      resolve(code);
    });
  });
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

// Каждая строка вывода начинается с «gate:»: в параллельной части гейт выводит на экран только такие строки журнала
// (scripts/hooks/gate, show), а выживших и пометки автор должен видеть сразу, а не искать в журнале.
const PREFIX = 'gate: мутации';
const say = (text: string) => process.stderr.write(`${text.split('\n').map((line, i) => `${PREFIX}${i === 0 ? ' — ' : '   '}${line}`).join('\n')}\n`);
const detail = (text: string) => process.stderr.write(`${text.split('\n').map((line) => `${PREFIX}   ${line}`).join('\n')}\n`);
const elapsed = (from: number) => {
  const s = Math.round((Date.now() - from) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} мин ${s % 60} с` : `${s} с`;
};
const tail = (file: string, lines = 40) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).map((l) => `  | ${l}`).join('\n') : '';

type Context = { root: string; base: string; changes: Changes; work: string; env: NodeJS.ProcessEnv };
/** errors — прогон не дошёл до конца (в режиме блока — красный); notes — отдельный мутант без вердикта (сбой процесса,
 *  нехватка памяти): показывается, но пуш не держит — это сбой машины, а не дыра в тестах. */
type PartResult = {
  survivors: Survivor[]; duplicates: Duplicate[]; errors: string[]; notes: string[]; took: string;
  /** Строки, чьи мутанты прогнаны, и из них — без вердикта (сбой прогона, мутанта нет в отчёте). */
  checked: number; unjudged: number;
};

// ─── База ───

const ZERO = /^0+$/;

function git(root: string, ...args: string[]) {
  return run('git', args, { cwd: root });
}

/** База разницы: GATE_MUTATIONS_BASE; в GitHub Actions — что было в ветке до пуша (событие push), при ручном запуске —
 *  origin/main; иначе GATE_BASE от pre-push. В Actions GATE_BASE — сам коммит (так apple-touched видит пустую
 *  разницу, deploy.yml), поэтому он здесь не годится. */
export function chooseBase(env: NodeJS.ProcessEnv, readEvent: (file: string) => string = (f) => fs.readFileSync(f, 'utf8')): { base?: string; why: string; forced?: true } {
  if (env.GATE_MUTATIONS_BASE) return { base: env.GATE_MUTATIONS_BASE, why: 'GATE_MUTATIONS_BASE' };
  if (env.GITHUB_ACTIONS === 'true') {
    if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_EVENT_PATH) {
      const event = JSON.parse(readEvent(env.GITHUB_EVENT_PATH)) as { before?: unknown; forced?: unknown };
      const before = event.before;
      if (typeof before === 'string' && /^[0-9a-f]{40}$/.test(before) && !ZERO.test(before)) {
        return { base: before, why: 'до пуша (событие push)', ...(event.forced === true ? { forced: true as const } : {}) };
      }
      return { why: 'у события push нет прошлого коммита (новая ветка)' };
    }
    return { base: 'origin/main', why: 'origin/main (ручной запуск в Actions)' };
  }
  const base = env.GATE_BASE;
  if (base && !ZERO.test(base)) return { base, why: 'что уже лежит в main на GitHub (pre-push)' };
  return { why: 'базы нет (запуск руками) — задать GATE_MUTATIONS_BASE=origin/main' };
}

/** В Actions репозиторий выкачан на глубину 1: истории до базы нет, и merge-base не найти. Дотягиваем всё глубже — 100,
 *  1000 коммитов, затем всю историю, — пока не найдётся общий предок: долгая ветка тоже должна найти базу. Коммита базы
 *  на GitHub нет (fetch отказал) — глубже не нужно. На Маке не докачиваем вовсе: там полный клон и общий .git всех
 *  рабочих деревьев, и fetch с --depth сделал бы его неглубоким. */
function reachable(root: string, base: string, env: NodeJS.ProcessEnv): boolean {
  const found = () => git(root, 'merge-base', base, 'HEAD').status === 0;
  if (found()) return true;
  if (env.GITHUB_ACTIONS !== 'true') return false;
  const want = base === 'origin/main' ? '+refs/heads/main:refs/remotes/origin/main' : base;
  const head = git(root, 'rev-parse', 'HEAD').stdout.trim();
  const shallow = () => git(root, 'rev-parse', '--is-shallow-repository').stdout.trim() === 'true';
  // Полный checkout (fetch-depth: 0) — без глубины, иначе он стал бы неглубоким.
  if (!shallow()) return git(root, 'fetch', '--no-tags', '--quiet', 'origin', want, head).status === 0 && found();
  for (const depth of ['--depth=100', '--depth=1000', '--unshallow']) {
    if (git(root, 'fetch', '--no-tags', '--quiet', depth, 'origin', want, head).status !== 0) return found();
    if (found()) return true;
    if (!shallow()) return false;
  }
  return false;
}

function collectChanges(root: string, base: string): Changes {
  const diff = git(root, '-c', 'core.quotePath=false', 'diff', '--merge-base', base, '--unified=0', '--no-color', '--no-ext-diff', '--', 'server', 'apps/web/src', 'packages/api-client/src');
  if (diff.status !== 0) throw new Error(`git diff --merge-base ${base}: ${diff.stderr.trim()}`);
  const changes = parseDiff(diff.stdout);
  // Новые файлы, ещё не добавленные в git (запуск руками): целиком — как у gremlins.
  const untracked = git(root, 'ls-files', '--others', '--exclude-standard', '-z', '--', 'server', 'apps/web/src', 'packages/api-client/src');
  for (const file of untracked.stdout.split('\0').filter(Boolean)) {
    changes.set(file, new Map(fs.readFileSync(path.join(root, file), 'utf8').split('\n').map((text, i) => [i + 1, text])));
  }
  return changes;
}

// ─── Go ───

async function goPart(ctx: Context): Promise<PartResult | undefined> {
  const sources = [...ctx.changes.keys()].filter(isGoSource);
  const tests = [...ctx.changes.keys()].filter(isGoTest);
  if (sources.length === 0 && tests.length === 0) return undefined;
  const started = Date.now();
  const server = path.join(ctx.root, 'server');
  const log = path.join(ctx.work, 'go.log');
  const errors: string[] = [];
  const result: PartResult = { survivors: [], duplicates: [], checked: 0, unjudged: 0, errors, notes: [], took: '' };
  let maxWorkers: number;
  try {
    maxWorkers = goWorkers(ctx.env.GATE_MUTATIONS_GO_WORKERS);
  } catch (error) {
    errors.push(`Go: ${(error as Error).message}`);
    return { ...result, took: elapsed(started) };
  }
  if (!ctx.env.TEST_DATABASE_URL) {
    errors.push('Go: нет TEST_DATABASE_URL — тестам нужен Postgres (гейт поднимает его сам; руками — docs/HANDOFF.md, «Бэкенд»)');
    return { ...result, took: elapsed(started) };
  }

  if (sources.length > 0) {
    const bin = path.join(ctx.work, 'bin');
    const install = run('go', ['install', GREMLINS], { cwd: server, env: { ...ctx.env, GOBIN: bin }, log });
    const gremlins = path.join(bin, 'gremlins');
    if (install.status !== 0) {
      errors.push(`Go: gremlins не поставился (${GREMLINS}), журнал ${log}:\n${tail(log)}`);
      return { ...result, took: elapsed(started) };
    }
    const unleash = (args: string[], out: string, timeoutMs: number): GoMutant[] | undefined => {
      fs.rmSync(out, { force: true });
      const done = run(gremlins, ['unleash', ...args, '--output', out], { cwd: server, env: ctx.env, log, timeoutMs });
      if (done.timedOut) errors.push(`Go: gremlins не уложился в ${Math.round(timeoutMs / MINUTE)} мин, журнал ${log}`);
      if (done.timedOut || !fs.existsSync(out)) return undefined;
      return goMutants(JSON.parse(fs.readFileSync(out, 'utf8')) as GremlinsReport);
    };
    // Срок прогона gremlins — срок мутанта на каждого и запас на сборку.
    const budget = (count: number, perMutant: number) => count * (perMutant + MINUTE / 2) + 5 * MINUTE;

    // Сухой прогон по модулю целиком: по пакету покрытие service дало бы только сам service, а его покрывает app.
    // Профиль покрытия, который гейт уже снял (бэкенд кладёт его в общую папку $GATE_REPORTS); без него gremlins снимет свой.
    const cover = ctx.env.GATE_GO_COVER || (ctx.env.GATE_REPORTS ? path.join(ctx.env.GATE_REPORTS, 'go.coverprofile') : undefined);
    const dry = unleash(['--dry-run', '--diff', ctx.base, '--coverpkg', './internal/...', '--exclude-files', GO_EXCLUDE,
      ...(cover && fs.existsSync(cover) ? ['--coverage-profile', cover, '--coverage-elapsed', '1m'] : [])], path.join(ctx.work, 'go-dry.json'), 15 * MINUTE);
    if (!dry) {
      errors.push(`Go: сухой прогон gremlins не дал отчёта, журнал ${log}:\n${tail(log)}`);
      return { ...result, took: elapsed(started) };
    }
    const lines = pickLines(dry.filter((m) => m.status === 'RUNNABLE' && ctx.changes.get(m.file)?.has(m.line)));
    const status = new Map<string, string>();
    const parallelOnly = new Set<string>();
    const mutants = (round: GoMutant[], workers: number, timeout: string, out: string) =>
      unleash(['--mutant', round.map((m) => m.id).join(','), '--workers', String(workers), '--cross-package', '--timeout-min', timeout],
        path.join(ctx.work, out), budget(round.length, timeout === GO_RECHECK_TIMEOUT ? 2 * GO_MUTANT_TIMEOUT_MS : GO_MUTANT_TIMEOUT_MS));
    // Строку проверяет первый мутант; не собрался (NOT VIABLE: «+» у строк и т. п.) — следующий мутант той же строки.
    const current = (line: GoMutant[]) => line.find((m) => status.get(m.id) !== 'NOT VIABLE');
    const pending = () => lines.map(current).filter((m): m is GoMutant => m !== undefined && !status.has(m.id));
    for (let round = pending(); round.length > 0; round = pending()) {
      const workers = Math.min(maxWorkers, round.length);
      const first = mutants(round, workers, GO_MUTANT_TIMEOUT, 'go-run.json');
      // Мутант, которого нет в отчёте, вердикта не получил.
      for (const m of round) status.set(m.id, first?.find((r) => r.id === m.id)?.status ?? 'MISSING');
      if (!first) {
        errors.push(`Go: прогон мутантов gremlins не дал отчёта, журнал ${log}:\n${tail(log)}`);
        break;
      }
      // «Убит» при параллельных воркерах бывает ложным: посторонний сбой теста с базой засчитывается как убийство.
      // Ложное «убит» прячет дыру, поэтому всё, что не «выжил» и не «не собрался», перепроверяется одним воркером.
      const recheck = workers > 1 ? round.filter((m) => ['KILLED', 'TIMED OUT', 'ERRORED'].includes(status.get(m.id) ?? '')) : [];
      if (recheck.length > 0) {
        // Вердикт здесь — только перепроверки: без отчёта или без мутанта в нём прежнее «убит» не остаётся, мутант — без
        // вердикта, а сбой — ошибка части.
        for (const m of recheck) status.set(m.id, 'MISSING');
        const again = mutants(recheck, 1, GO_MUTANT_TIMEOUT, 'go-recheck.json');
        if (!again) errors.push(`Go: перепроверка одним воркером не дала отчёта, журнал ${log}:\n${tail(log)}`);
        for (const m of again ?? []) {
          if (m.status === 'LIVED') parallelOnly.add(m.id);
          status.set(m.id, m.status);
        }
      }
    }
    // TIMED OUT засчитывается как «убит» (мутант зациклил код), но под нагрузкой соседних частей «завис» бывает и просто
    // медленным прогоном: такие — ещё раз, по одному и с двойным сроком.
    const slow = lines.map(current).filter((m): m is GoMutant => m !== undefined && status.get(m.id) === 'TIMED OUT');
    if (slow.length > 0) {
      // Так же: «завис» без подтверждения повтором — без вердикта, а не «убит».
      for (const m of slow) status.set(m.id, 'MISSING');
      const again = mutants(slow, 1, GO_RECHECK_TIMEOUT, 'go-slow.json');
      if (!again) errors.push(`Go: перепроверка зависших мутантов не дала отчёта, журнал ${log}:\n${tail(log)}`);
      for (const m of again ?? []) status.set(m.id, m.status);
    }
    for (const m of lines.map(current)) {
      if (!m) continue;
      const verdict = status.get(m.id) ?? 'MISSING';
      result.checked++;
      if (!['LIVED', 'KILLED', 'TIMED OUT'].includes(verdict)) {
        result.unjudged++;
        result.notes.push(`Go: ${m.file}:${m.line} — мутант без вердикта (${verdict}), журнал ${log}`);
      }
      if (verdict !== 'LIVED') continue;
      const source = (fs.readFileSync(path.join(ctx.root, m.file), 'utf8').split('\n')[m.line - 1] ?? '');
      result.survivors.push({
        file: m.file, line: m.line, key: m.key, lang: 'go', source: oneLine(source, 100), ...describeGo(m.type, source, m.column),
        ...(parallelOnly.has(m.id) ? { note: 'при параллельном прогоне — ложное «убит», одним воркером — выжил' } : {}),
      });
    }
  }

  if (tests.length > 0) result.duplicates = await goDuplicates(ctx, tests, log);
  return { ...result, took: elapsed(started) };
}

/** Тесты Go, покрытие которых целиком входит в покрытие соседей по пакету, — предупреждение.
 *  Соседи теста — прогон пакета без всех проверяемых тестов плюс одиночные прогоны остальных проверяемых: так пакет
 *  с базой (app — 20 с) идёт целиком один раз, а не по разу на каждый изменённый тест. Объединение одиночных
 *  прогонов — то же покрытие, что у общего: блок считается выполненным, если его выполнил хоть один тест. */
export function goSubsets(own: Map<string, Set<string>>, rest: Set<string>): Map<string, number> {
  const subsets = new Map<string, number>();
  for (const [name, blocks] of own) {
    const others = new Set(rest);
    for (const [other, theirs] of own) if (other !== name) for (const block of theirs) others.add(block);
    if ([...blocks].every((block) => others.has(block))) subsets.set(name, blocks.size);
  }
  return subsets;
}

async function goDuplicates(ctx: Context, files: string[], log: string): Promise<Duplicate[]> {
  const candidates = files.flatMap((file) => {
    const text = fs.readFileSync(path.join(ctx.root, file), 'utf8');
    return changedGoTests(text, new Set(ctx.changes.get(file)?.keys())).map((t) => ({ ...t, file, key: `${file}:${t.name}`, dir: path.dirname(file) }));
  });
  const chosen = pick(candidates, GO_DUP_LIMIT);
  if (chosen.length < candidates.length) say(`проверка тестов Go на дубль — ${chosen.length} из ${candidates.length} изменённых (не больше ${GO_DUP_LIMIT} на пуш)`);
  const server = path.join(ctx.root, 'server');
  const packages = new Map<string, typeof chosen>();
  for (const test of chosen) packages.set(test.dir, [...(packages.get(test.dir) ?? []), test]);
  const profile = (dir: string, name: string) => path.join(ctx.work, `${dir.replace(/[^\w]/g, '_')}.${name}.out`);
  // Двоичный файл теста — один на пакет: дальше одиночные прогоны и прогон соседей не собирают его заново.
  const runs: { dir: string; name: string; args: string[] }[] = [];
  for (const [dir, tests] of packages) {
    const bin = path.join(ctx.work, `${dir.replace(/[^\w]/g, '_')}.test`);
    const built = run('go', ['test', '-c', '-cover', '-covermode=set', '-coverpkg=./internal/...', '-o', bin, `./${path.relative('server', dir)}`], { cwd: server, env: ctx.env, log });
    if (built.status !== 0 || !fs.existsSync(bin)) continue;
    const names = tests.map((t) => t.name);
    runs.push({ dir, name: '-rest', args: [bin, `-test.skip=^(${names.join('|')})$`, '-test.count=1', `-test.coverprofile=${profile(dir, '-rest')}`] });
    for (const name of names) runs.push({ dir, name, args: [bin, `-test.run=^${name}$`, '-test.count=1', `-test.coverprofile=${profile(dir, name)}`] });
  }
  const passed = new Set<string>();
  await pool(runs, 4, async ({ dir, name, args }) => {
    const [bin, ...rest] = args;
    // Срок прогона теста или пакета — как у самого мутанта: дольше app не идёт и под нагрузкой.
    if (bin && (await runAsync(bin, rest, { cwd: path.join(ctx.root, dir), log, timeoutMs: GO_MUTANT_TIMEOUT_MS })) === 0 && fs.existsSync(profile(dir, name))) passed.add(`${dir}:${name}`);
  });
  const found: Duplicate[] = [];
  for (const [dir, tests] of packages) {
    // Упал прогон соседей или самого теста — судить не по чему: без предупреждения.
    if (!passed.has(`${dir}:-rest`)) continue;
    const own = new Map(tests.filter((t) => passed.has(`${dir}:${t.name}`)).map((t) => [t.name, coveredBlocks(fs.readFileSync(profile(dir, t.name), 'utf8'))]));
    const subsets = goSubsets(own, coveredBlocks(fs.readFileSync(profile(dir, '-rest'), 'utf8')));
    for (const test of tests) {
      const size = subsets.get(test.name);
      if (size === undefined) continue;
      found.push({ name: test.name, file: test.file, line: test.line, killed: size, detail: `выполненных им блоков кода — ${size}, и все их выполняют другие тесты пакета` });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

// ─── TypeScript ───

/** Код, который проверяет тест: его относительные импорты, если это мутируемый код. */
export function testImports(root: string, testFile: string): string[] {
  const text = fs.readFileSync(path.join(root, testFile), 'utf8');
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const spec = path.posix.normalize(path.posix.join(path.posix.dirname(testFile), match[1] ?? ''));
    const file = [spec, `${spec}.ts`, `${spec}/index.ts`].find((f) => isTsSource(f) && fs.existsSync(path.join(root, f)));
    if (file) found.add(file);
  }
  return [...found];
}

/** Изменённые строки TS, где у Stryker есть мутант, который пойдёт в прогон: однострочный (диапазон --mutate строит
 *  выбранные строки), не исключённый настройкой и не выключенный пометкой. Предел LIMIT — по ним: комментарии, пустые
 *  строки и типы мутантов не дают, и строка с оператором не должна уступать им место. Строки инструментатор считает
 *  от нуля. Файл, который он не разобрал, — все изменённые строки, как раньше, и заметка: Stryker покажет ошибку сам. */
export async function tsMutableLines(root: string, changes: Changes, files: string[], notes: string[]): Promise<Map<string, Set<number>>> {
  const { Instrumenter } = await import('@stryker-mutator/instrumenter');
  const quiet = () => {};
  const logger = {
    trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, fatal: quiet,
    isTraceEnabled: () => false, isDebugEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false, isFatalEnabled: () => false,
  };
  const excludedMutations = (strykerConfig as { mutator?: { excludedMutations?: string[] } }).mutator?.excludedMutations ?? [];
  const out = new Map<string, Set<number>>();
  for (const file of files) {
    const changed = changes.get(file);
    if (!changed) continue;
    try {
      const content = fs.readFileSync(path.join(root, file), 'utf8');
      const instrumenter = new Instrumenter(logger as unknown as ConstructorParameters<typeof Instrumenter>[0]);
      const { mutants } = await instrumenter.instrument([{ name: file, content, mutate: true }], { plugins: null, excludedMutations, ignorers: [] });
      const lines = new Set(mutants.filter((m) => m.status !== 'Ignored' && m.location.start.line === m.location.end.line).map((m) => m.location.start.line + 1).filter((n) => changed.has(n)));
      if (lines.size > 0) out.set(file, lines);
    } catch (error) {
      notes.push(`TS: ${file} — мутанты не перечислились (${error instanceof Error ? error.message : String(error)}): в выбор идут все изменённые строки`);
      out.set(file, new Set(changed.keys()));
    }
  }
  return out;
}

function ranges(lines: Iterable<number>): [number, number][] {
  const sorted = [...lines].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const line of sorted) {
    const last = out[out.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else out.push([line, line]);
  }
  return out;
}

/** В Actions мутации идут раньше части веба, которая ставит зависимости: Stryker и парсер ставим сами. На Маке — уже
 *  стоят. Ошибка — строкой. */
function ensureTsDeps(ctx: Context): string | undefined {
  const log = path.join(ctx.work, 'stryker.log');
  const installed = path.join(ctx.root, 'node_modules/@stryker-mutator/core/package.json');
  const version = fs.existsSync(installed) ? (JSON.parse(fs.readFileSync(installed, 'utf8')) as { version?: string }).version : undefined;
  if (version === STRYKER_VERSION) return undefined;
  if (run('pnpm', ['install', '--frozen-lockfile', '--silent'], { cwd: ctx.root, env: ctx.env, log }).status === 0) return undefined;
  return `TS: зависимости не поставились, журнал ${log}:\n${tail(log)}`;
}

async function tsPart(ctx: Context): Promise<PartResult | undefined> {
  const sources = [...ctx.changes.keys()].filter(isTsSource);
  const tests = [...ctx.changes.keys()].filter(isTsTest);
  if (sources.length === 0 && tests.length === 0) return undefined;
  const started = Date.now();
  const log = path.join(ctx.work, 'stryker.log');
  const errors: string[] = [];
  const result: PartResult = { survivors: [], duplicates: [], checked: 0, unjudged: 0, errors, notes: [], took: '' };

  const depsError = ensureTsDeps(ctx);
  if (depsError) {
    errors.push(depsError);
    return { ...result, took: elapsed(started) };
  }

  // Что мутировать — с пределом до прогона, а не только на показ: изменённые строки с мутантами — не больше LIMIT (по
  // хешу, как в Go), файлы из импортов изменённых тестов (их мутанты нужны проверке на дубль) — не больше TS_IMPORT_FILES.
  const targets = new Map<string, Set<number> | 'all'>();
  const mutable = await tsMutableLines(ctx.root, ctx.changes, sources, result.notes);
  for (const [line] of pickLines([...mutable].flatMap(([file, lines]) => [...lines].map((n) => ({ file, line: n, key: `${file}:${n}` }))))) {
    if (line) targets.set(line.file, (targets.get(line.file) as Set<number> | undefined ?? new Set<number>()).add(line.line));
  }
  const imported = [...new Set(tests.flatMap((test) => testImports(ctx.root, test)))];
  const chosen = pick(imported.map((file) => ({ file, line: 0, key: file })), TS_IMPORT_FILES).map(({ file }) => file);
  if (chosen.length < imported.length) {
    say(`проверка тестов TS на дубль — код ${chosen.length} из ${imported.length} файлов, которые импортируют изменённые тесты (не больше ${TS_IMPORT_FILES} файлов на пуш)`);
  }
  for (const file of chosen) targets.set(file, 'all');
  if (targets.size === 0) return { ...result, took: elapsed(started) };
  const mutate = [...targets].flatMap(([file, lines]) => (lines === 'all' ? [file] : ranges(lines).map(([a, b]) => `${file}:${a}-${b}`)));
  // Выжившие и счёт — только по тем изменённым строкам, что попали в прогон.
  const checkedLines: Changes = new Map([...targets].flatMap(([file, lines]) => {
    const changed = ctx.changes.get(file);
    if (!changed) return [];
    return [[file, new Map([...changed].filter(([n]) => lines === 'all' || lines.has(n)))] as const];
  }));

  const report = path.join(ctx.work, 'stryker.json');
  // Без --incremental: вердикты прошлого пуша Stryker берёт, пока не менялись сам файл и его тесты, а правку помощника
  // тестов, конфига, зависимости или модуля, который файл импортирует, он не видит — вердикт устаревает молча.
  const stryker = run('pnpm', ['exec', 'stryker', 'run', 'stryker.config.mjs', '--mutate', mutate.join(','), '--reporters', 'json'],
    { cwd: ctx.root, env: { ...ctx.env, GATE_STRYKER_REPORT: report }, log, timeoutMs: 20 * MINUTE });
  if (stryker.status !== 0 || !fs.existsSync(report)) {
    errors.push(`TS: Stryker ${stryker.timedOut ? 'не уложился в 20 мин' : `упал (код ${stryker.status})`}, журнал ${log}:\n${tail(log)}`);
    return { ...result, took: elapsed(started) };
  }
  const parsed = JSON.parse(fs.readFileSync(report, 'utf8')) as StrykerReport;
  const candidates = tsSurvivors(parsed, checkedLines);
  // По строкам: проверена — есть мутант с исходом; без вердикта — у всех её мутантов сбой прогона (RuntimeError и т. п.).
  const byLine = new Map<string, string[]>();
  for (const [file, { mutants }] of Object.entries(parsed.files)) {
    for (const m of mutants) {
      if (!checkedLines.get(file)?.has(m.location.start.line) || ['Ignored', 'NoCoverage'].includes(m.status)) continue;
      const where = `${file}:${m.location.start.line}`;
      byLine.set(where, [...(byLine.get(where) ?? []), m.status]);
    }
  }
  result.checked = byLine.size;
  for (const [where, statuses] of byLine) {
    if (statuses.some((st) => ['Killed', 'Survived', 'Timeout'].includes(st))) continue;
    result.unjudged++;
    result.notes.push(`TS: ${where} — мутанты без вердикта (${[...new Set(statuses)].join(', ')}), журнал ${log}`);
  }
  result.survivors = pick(candidates);
  const callRanges = new Map<string, [number, number][] | undefined>();
  for (const file of Object.keys(parsed.testFiles ?? {})) if (ctx.changes.has(file)) callRanges.set(file, await testCallRanges(ctx.root, file));
  result.duplicates = tsDuplicates(parsed, ctx.changes, targets, (file) => callRanges.get(file));
  return { ...result, took: elapsed(started) };
}

// ─── Вывод ───

export function formatSurvivor(s: Survivor): string {
  return [
    `${s.file}:${s.line}  \`${s.from}\` → \`${s.to}\`  (${s.mutator})${s.note ? ` — ${s.note}` : ''}`,
    `    ${s.source}`,
    `    что сделать: ${s.hint}; или упростить код; эквивалентный, время или логирование — ${markAdvice(s)}`,
  ].join('\n');
}

function annotate(env: NodeJS.ProcessEnv, mode: Mode, survivors: Survivor[], marks: Mark[]) {
  if (env.GITHUB_ACTIONS !== 'true') return;
  const level = mode === 'block' ? 'error' : 'warning';
  const clean = (text: string) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const s of survivors) process.stdout.write(`::${level} file=${s.file},line=${s.line},title=Мутант выжил::${clean(`\`${s.from}\` → \`${s.to}\` (${s.mutator}): ${s.hint}`)}\n`);
  for (const m of marks.filter((m) => m.problem)) process.stdout.write(`::error file=${m.file},line=${m.line},title=Пометка без причины::${clean(m.problem ?? '')}\n`);
}

function stepSummary(env: NodeJS.ProcessEnv, lines: string[]) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

// ─── Гейт ───

/**
 * Что изменено в пуше против базы — или почему мутациям нечего делать (нет базы, нет кода). unreachable — база есть,
 * но её коммит не докачался: это не «нечего делать», решает gate() (общее правило с gate-diff-cover).
 */
function pushChanges(env: NodeJS.ProcessEnv): { root: string; base: string; why: string; changes: Changes } | { skip: string; unreachable?: boolean; forced?: true } {
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel').stdout.trim();
  const { base, why, forced } = chooseBase(env);
  if (!base) return { skip: why };
  if (!reachable(root, base, env)) return { skip: `база ${base.slice(0, 12)} (${why}) не найдена в истории`, unreachable: true, ...(forced ? { forced } : {}) };
  const changes = collectChanges(root, base);
  if (![...changes.keys()].some((f) => isGoSource(f) || isGoTest(f) || isTsSource(f) || isTsTest(f))) {
    return { skip: 'в пуше нет правок кода Go и TypeScript, который мутируется' };
  }
  return { root, base, why, changes };
}

/** Код выхода mutations-touched «мутации не нужны». Не 1: с кодом 1 падает сам node (нет модуля, синтаксис), и такое
 *  падение гейт должен отличить от пропуска. */
export const TOUCHED_SKIP = 3;

/** Нужна ли гейту часть мутаций (scripts/hooks/mutations-touched): код 0 — да, TOUCHED_SKIP — нет; почему нет — строкой. */
export function touched(env: NodeJS.ProcessEnv): number {
  let found: ReturnType<typeof pushChanges>;
  try {
    found = pushChanges(env);
  } catch (error) {
    // Сбой проверки — не повод молча пропустить мутации: часть пойдёт и покажет ошибку сама.
    process.stderr.write(`mutations-touched: ${error instanceof Error ? error.message : String(error)}\n`);
    return 0;
  }
  // База не докачалась — часть идёт и решает сама: в Actions предупреждение, на Маке красный.
  if (!('skip' in found) || found.unreachable) return 0;
  process.stdout.write(`${found.skip}\n`);
  return TOUCHED_SKIP;
}

export async function gate(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const at = argv.indexOf('--today');
  const today = at >= 0 ? (argv[at + 1] ?? '') : '';
  let mode: Mode;
  try {
    mode = resolveMode(env.GATE_MUTATIONS, today);
  } catch (error) {
    say(`красный: ${(error as Error).message}`);
    return 1;
  }
  const found = pushChanges(env);
  if ('skip' in found && found.unreachable) {
    // Общее правило с gate-diff-cover. Предупреждение — только у принудительного пуша (forced в событии): его before на
    // GitHub больше нет, повтор дал бы тот же красный, правкой кода он не чинится. Обычный push и запуск руками (ветка
    // ci/<коммит> от pre-push, единственная проверка мутаций для пуша) — сбой докачки, красный, лечится повтором. На
    // Маке — поломка окружения, красный с подсказкой.
    if (env.GITHUB_ACTIONS === 'true' && found.forced) {
      const why = `${found.skip} (принудительный пуш) — мутации правки не проверены`;
      process.stdout.write(`::warning title=Мутации::${why}\n`);
      stepSummary(env, [`**Мутации:** ${why}.`]);
      say(`пропуск: ${why}`);
      return 0;
    }
    if (env.GITHUB_ACTIONS === 'true') {
      process.stdout.write(`::error title=Мутации::${found.skip} — повторить прогон (gh run rerun --failed)\n`);
      say(`красный: ${found.skip} — повторить прогон (gh run rerun --failed)`);
      return 1;
    }
    say(`красный: ${found.skip} и не докачалась — git fetch origin и повторить`);
    return 1;
  }
  if ('skip' in found) {
    say(`пропуск: ${found.skip}`);
    return 0;
  }
  const { root, base, why, changes } = found;
  const modeText = mode === 'block' ? 'блок' : `предупреждение (с ${BLOCK_FROM} — блок)`;
  say(`база ${base.slice(0, 12)} (${why}), режим: ${modeText}${env.GATE_MUTATIONS ? ' (GATE_MUTATIONS)' : ''}`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorless-mutations-'));
  const ctx: Context = { root, base, changes, work, env };
  // Пометки TS разбирает парсер из зависимостей: в Actions их ставит эта часть, раньше всего остального.
  const depsError = [...changes.keys()].some((f) => isTsSource(f) || isTsTest(f)) ? ensureTsDeps(ctx) : undefined;
  let marks = findMarks(changes);
  if (!depsError) marks = await tsMarks(root, changes, marks);
  checkGoMarkScopes(root, marks, env);
  // По очереди, а не разом: под нагрузкой Stryker прогон тестов с базой ловит чужие сроки — ложное «убит».
  const ts = await tsPart(ctx);
  const go = await goPart(ctx);
  const parts = [ts, go].filter((p): p is PartResult => p !== undefined);
  const survivors = pick(parts.flatMap((p) => p.survivors));
  const hidden = parts.reduce((n, p) => n + p.survivors.length, 0) - survivors.length;
  const duplicates = parts.flatMap((p) => p.duplicates);
  const errors = parts.flatMap((p) => p.errors);
  const notes = parts.flatMap((p) => p.notes);
  const checked = parts.reduce((n, p) => n + p.checked, 0);
  const unjudged = parts.reduce((n, p) => n + p.unjudged, 0);
  // Прогон, где большинство мутантов осталось без вердикта, ничего не проверил: это не «выживших нет», а сбой.
  if (unjudged > 0 && unjudged * 2 > checked) errors.push(`мутанты без вердикта — ${unjudged} из ${checked} строк: прогон ничего не проверил`);
  const summary: string[] = ['### Мутации по изменённым строкам', '', `База \`${base.slice(0, 12)}\`, режим: ${modeText}.`, ''];

  if (marks.length > 0) {
    say(`новые пометки-глушилки (${marks.length}):`);
    for (const m of marks) detail(`${m.file}:${m.line}  ${oneLine(m.text, 110)}${m.problem ? `\n    красный: ${m.problem}` : ''}`);
    summary.push(`Новые пометки (${marks.length}):`, '', ...marks.map((m) => `- \`${m.file}:${m.line}\` ${oneLine(m.text, 110)}${m.problem ? ` — **${m.problem}**` : ''}`), '');
  }
  const took = [ts && `TS ${ts.took}`, go && `Go ${go.took}`].filter(Boolean).join(', ');
  const verdictless = unjudged > 0 ? `, без вердикта — ${unjudged} из ${checked}` : '';
  if (survivors.length > 0) {
    say(`выжили ${survivors.length}${hidden > 0 ? ` (ещё ${hidden} не показаны: не больше ${LIMIT} на пуш)` : ''} из ${checked} проверенных строк${verdictless} (${took}):`);
    for (const s of survivors) detail(formatSurvivor(s));
    summary.push(`Выжили (${survivors.length}):`, '', ...survivors.map((s) => `- \`${s.file}:${s.line}\` \`${s.from}\` → \`${s.to}\` (${s.mutator}) — ${s.hint}`), '');
  } else if (errors.length === 0 && checked === 0) {
    say(`в изменённых строках нет покрытых мутантов (${took})`);
    summary.push('В изменённых строках нет покрытых мутантов.', '');
  } else if (errors.length === 0) {
    say(`выживших нет: проверено строк — ${checked}${verdictless} (${took})`);
    summary.push(`Выживших нет: проверено строк — ${checked}${verdictless}.`, '');
  }
  if (duplicates.length > 0) {
    say(`похоже на дубль (предупреждение, пуш не останавливает) — ${duplicates.length}:`);
    for (const d of duplicates) detail(`${d.file}:${d.line}  ${d.name} — ${d.detail}; сначала найди существующую проверку этого поведения`);
    summary.push(`Похоже на дубль (${duplicates.length}):`, '', ...duplicates.map((d) => `- \`${d.file}:${d.line}\` ${d.name} — ${d.detail}`), '');
  }
  for (const note of notes) say(note);
  for (const error of errors) say(error);
  annotate(env, mode, survivors, marks);

  const badMarks = marks.filter((m) => m.problem).length;
  let red = '';
  if (badMarks > 0) red = `пометок без причины из списка — ${badMarks}`;
  if (mode === 'block' && survivors.length > 0) red = [red, `выживших мутантов — ${survivors.length}`].filter(Boolean).join(', ');
  if (mode === 'block' && errors.length > 0) red = [red, 'прогон мутаций не дошёл до конца'].filter(Boolean).join(', ');
  if (errors.length === 0 && notes.length === 0) fs.rmSync(work, { recursive: true, force: true });
  if (red) {
    say(`красный: ${red}. Каждый выживший — тест, упрощение кода или пометка с причиной (${REASONS.join(', ')})`);
    stepSummary(env, [...summary, `**Красный:** ${red}.`]);
    return 1;
  }
  if (survivors.length > 0 || errors.length > 0) {
    say(`пока только предупреждение: с ${BLOCK_FROM} пуш с выжившими мутантами остановится`);
  }
  stepSummary(env, summary);
  return 0;
}

// ─── Еженедельный полный прогон ───

/** Покрытые мутанты модуля (сухой прогон gremlins) — поровну по заданиям, по хешу. */
export function plan(dry: GremlinsReport, shards: number): string[][] {
  const out: string[][] = Array.from({ length: shards }, () => []);
  for (const m of goMutants(dry).filter((m) => m.status === 'RUNNABLE')) {
    out[Number.parseInt(hash(m.key).slice(0, 8), 16) % shards]?.push(m.id);
  }
  return out;
}

const pct = (a: number, b: number) => (b === 0 ? '—' : `${((100 * a) / b).toFixed(1)} %`);

/** Итог еженедельного прогона для Job Summary: счёт по пакетам и файлам, список выживших. */
export function summarize(go: GremlinsReport[], ts: StrykerReport | undefined): string {
  const out: string[] = ['## Мутации: полный прогон', ''];
  const goAll = go.flatMap(goMutants);
  if (goAll.length > 0) {
    const byPackage = new Map<string, { killed: number; lived: number; other: number }>();
    for (const m of goAll) {
      const name = path.posix.dirname(m.file);
      const row = byPackage.get(name) ?? { killed: 0, lived: 0, other: 0 };
      if (m.status === 'KILLED' || m.status === 'TIMED OUT') row.killed++;
      else if (m.status === 'LIVED') row.lived++;
      else row.other++;
      byPackage.set(name, row);
    }
    const killed = [...byPackage.values()].reduce((n, r) => n + r.killed, 0);
    const lived = [...byPackage.values()].reduce((n, r) => n + r.lived, 0);
    out.push(`### Go (gremlins): убито ${killed}, выжили ${lived}, эффективность ${pct(killed, killed + lived)}`, '',
      '| Пакет | Убито | Выжили | Без вердикта | Эффективность |', '| --- | --- | --- | --- | --- |',
      ...[...byPackage].sort(([a], [b]) => a.localeCompare(b)).map(([name, r]) => `| ${name} | ${r.killed} | ${r.lived} | ${r.other} | ${pct(r.killed, r.killed + r.lived)} |`), '');
    const lives = goAll.filter((m) => m.status === 'LIVED').sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    if (lives.length > 0) out.push('<details><summary>Выжившие Go</summary>', '', ...lives.map((m) => `- \`${m.file}:${m.line}:${m.column}\` ${m.type}`), '', '</details>', '');
  }
  if (ts) {
    const rows = Object.entries(ts.files).map(([file, { mutants }]) => {
      const killed = mutants.filter((m) => m.status === 'Killed' || m.status === 'Timeout').length;
      const lived = mutants.filter((m) => m.status === 'Survived').length;
      return { file, killed, lived, none: mutants.filter((m) => m.status === 'NoCoverage').length };
    }).sort((a, b) => b.lived - a.lived || a.file.localeCompare(b.file));
    const killed = rows.reduce((n, r) => n + r.killed, 0);
    const lived = rows.reduce((n, r) => n + r.lived, 0);
    out.push(`### TypeScript (Stryker, unit): убито ${killed}, выжили ${lived}, эффективность ${pct(killed, killed + lived)}`, '',
      '| Файл | Убито | Выжили | Без покрытия unit | Эффективность |', '| --- | --- | --- | --- | --- |',
      ...rows.filter((r) => r.lived > 0 || r.none > 0).map((r) => `| ${r.file} | ${r.killed} | ${r.lived} | ${r.none} | ${pct(r.killed, r.killed + r.lived)} |`), '');
  }
  return out.join('\n');
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  // Значения флага — до следующего флага: --go a.json b.json --ts c.json.
  const option = (name: string) => {
    const at = rest.indexOf(name);
    if (at < 0) return [];
    const next = rest.findIndex((arg, i) => i > at && arg.startsWith('--'));
    return rest.slice(at + 1, next < 0 ? undefined : next);
  };
  if (command === 'gate') return gate(rest, process.env);
  if (command === 'touched') return touched(process.env);
  if (command === 'plan') {
    const [dry] = option('--dry');
    const [shards] = option('--shards');
    const [out] = option('--out');
    if (!dry || !shards || !out) throw new Error('plan --dry <gremlins.json> --shards <N> --out <папка>');
    const parts = plan(JSON.parse(fs.readFileSync(dry, 'utf8')) as GremlinsReport, Number(shards));
    fs.mkdirSync(out, { recursive: true });
    parts.forEach((ids, i) => fs.writeFileSync(path.join(out, `shard-${i + 1}.txt`), ids.join(',')));
    process.stdout.write(`${parts.map((ids) => ids.length).join(' ')}\n`);
    return 0;
  }
  if (command === 'summary') {
    const go = option('--go').filter((f) => fs.existsSync(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as GremlinsReport);
    const [ts] = option('--ts').filter((f) => fs.existsSync(f));
    process.stdout.write(`${summarize(go, ts ? (JSON.parse(fs.readFileSync(ts, 'utf8')) as StrykerReport) : undefined)}\n`);
    return 0;
  }
  throw new Error('gate-mutations.ts gate --today ГГГГ-ММ-ДД | plan … | summary …');
}

// Запуск командой, а не загрузка тестом: пути — после разыменования ссылок (entry.ts). Простое сравнение путей через
// ссылку давало «не точка входа», и гейт мутаций молча выходил с кодом 0.
if (isEntry(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      say(`красный: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
