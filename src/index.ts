#!/usr/bin/env node
/** MCP-сервер: показывает только сервисы из конфига и вызывает их через thrift-rest-bridge. */
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { parse as parseYaml } from 'yaml';
import * as z from 'zod/v4';
import { BridgeClient } from './bridge.js';
import {
  USER_DATA_KEYS,
  allowedServices,
  baseServiceId,
  buildUserData,
  localIp,
  missingInCatalog,
  normalizeServices,
  operationKind,
  requiredUserDataFields,
  templateTakesUserData,
  userDataInputFields,
} from './logic.js';
import type { Config } from './logic.js';

const { values } = parseArgs({ options: { config: { type: 'string', short: 'c' } } });
const configPath = resolve(values.config ?? process.env.MCP_THRIFT_CONFIG ?? 'config.yaml');
const config = loadConfig(configPath);
const bridge = new BridgeClient(config.bridge.url, config.bridge.timeoutMs);
const services = normalizeServices(config.services);
const clientIp = localIp(networkInterfaces());
const allowWrites = config.allowWrites === true;
/** Есть ли в конфиге хотя бы одна write-операция: пока их нет, про kind/allowWrites не говорим. */
const hasWrites = Object.values(services).some(
  (entry) => entry.kind === 'write' || Object.values(entry.operations).includes('write'),
);
const requiredFields = requiredUserDataFields(config.userData);
const userDataFields = userDataInputFields(config.userData);

function loadConfig(path: string): Config {
  const parsed = parseYaml(readFileSync(path, 'utf8')) as Config | null;
  if (!parsed?.bridge?.url) throw new Error(`${path}: не задан bridge.url`);
  if (!parsed.services || Object.keys(parsed.services).length === 0) {
    throw new Error(`${path}: не задан ни один эндпоинт в services`);
  }
  return parsed;
}

/** Каталог моста, урезанный до сервисов с эндпоинтом из конфига. */
async function visibleCatalog() {
  const catalog = await bridge.listServices();
  const missing = missingInCatalog(catalog, services);
  if (missing.length > 0) console.error(`В каталоге моста нет сервисов из конфига: ${missing.join(', ')}`);
  return allowedServices(catalog, services);
}

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

function fail(message: string) {
  return { ...text(message), isError: true };
}

/** Что модель может передать и что подставится само — в описании инструмента. */
function userDataHint() {
  const auto: Record<string, string> = {};
  for (const key of USER_DATA_KEYS) {
    const value = config.userData?.[key];
    if (value) auto[key] = value;
  }
  auto.ip = clientIp || '10.0.0.0';
  return { auto, expectedFromModel: requiredFields, mayOverride: userDataFields.optional };
}

/** Схема userData: все поля необязательны — вызов не блокируется, если их нет. */
function userDataSchema() {
  const shape: Record<string, z.ZodType> = {};
  for (const key of userDataFields.required) {
    shape[key] = z.string().optional().describe(`в config.yaml ${key}: null — укажите, если требует сервис`);
  }
  for (const key of userDataFields.optional) {
    shape[key] = z.string().optional().describe('переопределяет значение из config.yaml');
  }
  return z.object(shape).optional();
}

function createServer(): McpServer {
  const server = new McpServer(
    { name: 'thrift-bridge', version: '0.2.0' },
    {
      instructions:
        'Вызов thrift-сервисов через thrift-rest-bridge. ' +
        (requiredFields.length > 0
          ? `В userData указывайте ${requiredFields.join(', ')} если требует схема вызова — они определяют, под каким клиентом `
          : 'В userData поля определяют, под каким клиентом ') +
        'выполнится запрос; значения подставляются автоматически через config.yaml если указаны там, ' +
        'если нет, то нужно уточнить их, остальные поля в userData заполнятся автоматически.' +
        (hasWrites
          ? allowWrites
            ? ' Запись разрешена.'
            : ' Операции с kind: write запрещены (allowWrites не включён).'
          : ''),
    },
  );

  server.registerTool(
    'list_services',
    {
      description:
        'Список разрешённых thrift-сервисов (только с эндпоинтом в конфиге) и их операций' +
        (hasWrites ? ' с kind (read — можно вызывать, write — запрещено, пока в config.yaml не включён allowWrites)' : ''),
      inputSchema: z.object({ filter: z.string().optional().describe('Подстрока имени сервиса или операции') }),
    },
    async ({ filter }) => {
      const catalog = await visibleCatalog();
      const needle = filter?.toLowerCase();
      const rows = catalog
        .map((service) => {
          const entry = services[baseServiceId(service.id)];
          return {
            service: baseServiceId(service.id),
            endpoint: entry.endpoint,
            kind: entry.kind,
            operations: service.operations
              .map((operation) => {
                const kind = operationKind(entry, operation.name);
                return { name: operation.name, kind, allowed: kind === 'read' || allowWrites };
              })
              .filter((operation) => !needle || `${service.name} ${operation.name}`.toLowerCase().includes(needle)),
          };
        })
        .filter((row) => row.operations.length > 0);
      return text(rows);
    },
  );

  server.registerTool(
    'describe_operation',
    {
      description:
        'Шаблон аргументов операции и что передать в userData (needsUserData: нужен ли userData этой операции)',
      inputSchema: z.object({
        service: z.string().describe('FQCN сервиса из list_services'),
        operation: z.string(),
      }),
    },
    async ({ service, operation }) => {
      const name = baseServiceId(service);
      const entry = services[name];
      if (!entry) return fail(`Сервис ${name} не указан в конфиге — вызов запрещён`);
      const template = await bridge.template(name, operation);
      return text({
        kind: operationKind(entry, operation),
        needsUserData: templateTakesUserData(template),
        userData: userDataHint(),
        args: template,
      });
    },
  );

  server.registerTool(
    'call_operation',
    {
      description:
        'Вызов thrift-операции. endpoint берётся из конфига; userData подставляется, только если операция его принимает. ' +
        (requiredFields.length > 0 ? `Если сервис требует, укажите в userData: ${requiredFields.join(', ')}. ` : '') +
        (hasWrites && !allowWrites ? 'Операции с kind: write запрещены, если в config.yaml не включён allowWrites' : ''),
      inputSchema: z.object({
        service: z.string().describe('FQCN сервиса из list_services'),
        operation: z.string(),
        userData: userDataSchema().describe('Поля userData: null-поля из конфига и переопределения id/customerId; можно не передавать'),
        args: z.record(z.string(), z.unknown()).default({}).describe('Остальные аргументы операции из describe_operation'),
      }),
    },
    async ({ service, operation, userData, args }) => {
      const name = baseServiceId(service);
      const entry = services[name];
      if (!entry) return fail(`Сервис ${name} не указан в конфиге — вызов запрещён`);
      const kind = operationKind(entry, operation);
      if (kind === 'write' && !allowWrites) {
        return fail(`Операция ${name}.${operation} имеет kind: write. Включите allowWrites: true в config.yaml, если она нужна`);
      }
      const template = await bridge.template(name, operation);
      const body: Record<string, unknown> = { ...args };
      if (templateTakesUserData(template)) {
        body.userData = buildUserData(config.userData, userData as Record<string, string> | undefined, clientIp);
      }
      return text(await bridge.call(name, operation, entry.endpoint, body));
    },
  );

  return server;
}

serveStdio(createServer);
console.error(
  `thrift-bridge MCP: мост ${config.bridge.url}, сервисов ${Object.keys(services).length}, ` +
    `write ${allowWrites ? 'разрешён' : 'запрещён'}, ip ${clientIp ?? '10.0.0.0'}, ` +
    `userData ожидаются от модели: ${requiredFields.join(', ') || 'нет'}`,
);
