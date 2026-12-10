import { defineConfig } from 'orval';

// Клиент API для веба и админки — из договора api/openapi.yaml (docs/HANDOFF.md, «Договор API»).
//   • Схемы — Zod: каждый ответ сервера проверяется по договору до того, как попадёт в экран (AGENTS.md,
//     «Всё снаружи — проверяется»). Схема ответа передаётся в src/http.ts, он и проверяет.
//   • Запросы — функции и хуки TanStack Query поверх своего fetch (src/http.ts): токен, куки, id запроса,
//     ошибки по коду из договора.
// Сгенерированное коммитится; гейт пересобирает и падает, если вышло не то, что в коммите.
/**
 * Описания схем договора — для людей и нативных генераторов, а в Zod каждое стало бы строкой `.describe('…')` в
 * стартовом пакете веба: 600 русских строк, около трети веса схем (обзор 10.12.2026, порция 3). В api/openapi.yaml они
 * остаются; здесь снимаются только у схем (у операций описание — комментарий, в пакет не попадает).
 */
function withoutSchemaDescriptions<T>(spec: T): T {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  // Обход по ключевым словам JSON Schema: в properties ключи — имена полей (поле может зваться description), а не схемы.
  const schema = (node: unknown): void => {
    if (!isObject(node)) return;
    delete node.description;
    for (const [key, value] of Object.entries(node)) {
      if (['properties', 'patternProperties', '$defs', 'dependentSchemas'].includes(key) && isObject(value)) Object.values(value).forEach(schema);
      else if (['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames'].includes(key)) schema(value);
      else if (['allOf', 'anyOf', 'oneOf', 'prefixItems'].includes(key) && Array.isArray(value)) value.forEach(schema);
    }
  };
  // По документу: схема — значение ключа schema (параметры, тела, ответы) и каждая из components.schemas.
  const document = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(document); return; }
    if (!isObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'schema') schema(value);
      else if (key === 'schemas' && isObject(value)) Object.values(value).forEach(schema);
      else document(value);
    }
  };
  document(spec);
  return spec;
}

export default defineConfig({
  api: {
    input: { target: '../../api/openapi.yaml', override: { transformer: withoutSchemaDescriptions } },
    output: {
      mode: 'single',
      target: 'src/generated/api.ts',
      schemas: { path: 'src/generated/model', type: 'zod', mode: 'single' },
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      // Параметры пути кодируются (encodeURIComponent): id из адреса страницы со «/» или «?» не меняет адрес запроса API
      // (client-side path traversal, обзор 10.12.2026); сегменты «.» и «..» отсекает src/http.ts.
      urlEncodeParameters: true,
      override: {
        mutator: { path: 'src/http.ts', name: 'http' },
        includeZodSchemaInArguments: true,
        // Одна схема на компонент договора и ссылки на неё, а не копия в каждом месте использования: Question не
        // повторяется в TrainingSession, TrainingItem и MockReview (обзор 10.12.2026; файл схем 367 → ~110 КБ).
        zod: { generateReusableSchemas: true },
        // Ответ-ошибка договора (components/responses/Error) — то же тело, что схема Error. Без суффикса Orval ссылается
        // на тип Error, который есть среди схем Zod; с суффиксом по умолчанию — на ErrorResponse, которого в режиме
        // Zod он не создаёт (Orval 8.40).
        components: { responses: { suffix: '' } },
        fetch: { runtimeValidation: true, includeHttpResponseReturnType: false },
        query: { signal: true, version: 5 },
      },
    },
  },
});
