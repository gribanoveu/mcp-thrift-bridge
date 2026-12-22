/** Чистая логика: идентификаторы сервисов, слияние userData, фильтр каталога, read/write. */
import type { NetworkInterfaceInfo } from 'node:os';

export interface BridgeService {
  /** Полный id из GET /services, например com.example.thrift.tax.TaxApiService.Client */
  id: string;
  name: string;
  operations: { name: string }[];
}

export interface BridgeConfig {
  /** URL моста, например https://thrift-bridge.example.com/api/thrift-rest-bridge-api */
  url: string;
  timeoutMs?: number;
}

export type Kind = 'read' | 'write';

/** Описание сервиса в конфиге: строкой (endpoint) или объектом с kind/operations. */
export type ServiceConfig = string | {
  endpoint: string;
  /** по умолчанию read: пока kind не размечен, сервис можно вызывать */
  kind?: Kind;
  /** переопределение kind для отдельных операций: { save: write } */
  operations?: Record<string, Kind>;
};

export interface ServiceEntry {
  endpoint: string;
  kind: Kind;
  operations: Record<string, Kind>;
}

/** Поля userData в config.yaml: значение — строка или null («модель обязана указать»). */
export interface UserDataConfig {
  id?: string | null;
  authorizedApplicationId?: string | null;
  projectId?: string | null;
  customerId?: string | null;
}

/** Поля, которые модель может переопределить, даже если они заданы в конфиге. */
const MODEL_OVERRIDABLE = new Set(['id', 'customerId']);

/** Единственные поля userData, которые понимает сервер. */
export const USER_DATA_KEYS = ['id', 'authorizedApplicationId', 'projectId', 'customerId'] as const;

export type UserDataKey = (typeof USER_DATA_KEYS)[number];

export interface Config {
  bridge: BridgeConfig;
  /** FQCN сервиса (можно с .Client) → endpoint или { endpoint, kind, operations } */
  services: Record<string, ServiceConfig>;
  userData?: UserDataConfig;
  /** разрешить вызов операций с kind: write (по умолчанию нет) */
  allowWrites?: boolean;
}

/** Сравнение конфига и каталога идёт по имени без суффикса .Client. */
export const baseServiceId = (name: string): string => name.replace(/\.Client$/, '');

/** Мост принимает только полные id с .Client. */
export const bridgeServiceId = (name: string): string => `${baseServiceId(name)}.Client`;

/** Нормализует конфиг: ключи без .Client, строковый endpoint → объект с kind */
export function normalizeServices(services: Record<string, ServiceConfig>): Record<string, ServiceEntry> {
  const entries: Record<string, ServiceEntry> = {};
  for (const [name, value] of Object.entries(services ?? {})) {
    const parsed = typeof value === 'string' ? { endpoint: value } : value;
    entries[baseServiceId(name)] = {
      endpoint: parsed.endpoint,
      kind: parsed.kind ?? 'read',
      operations: parsed.operations ?? {},
    };
  }
  return entries;
}

/** kind операции: переопределение из operations, иначе kind сервиса. */
export const operationKind = (service: ServiceEntry, operation: string): Kind =>
  service.operations[operation] ?? service.kind;

/** Поля userData, которые в конфиге null — модель должна указать их в вызове. */
export const requiredUserDataFields = (config: UserDataConfig | undefined): UserDataKey[] =>
  USER_DATA_KEYS.filter((key) => config && config[key] === null);

/** Поля userData, которые модель вправе передать в вызове: null-поля из конфига и id/customerId для переопределения. */
export function userDataInputFields(config: UserDataConfig | undefined): { required: UserDataKey[]; optional: UserDataKey[] } {
  const required = requiredUserDataFields(config);
  const optional = USER_DATA_KEYS.filter(
    (key) => MODEL_OVERRIDABLE.has(key) && !required.includes(key) && (config?.[key] === undefined || config[key] !== null),
  );
  return { required, optional };
}

/**
 * userData вызова:
 * - непустые поля из config.userData подставляются автоматически (id и customerId модель может переопределить,
 *   authorizedApplicationId и projectId — нет);
 * - поля со значением null просто опускаются: вызов не блокируется, требует ли их операция — решает её схема;
 * - ip: адрес машины с MCP, иначе 10.0.0.0.
 */
export function buildUserData(
  config: UserDataConfig | undefined,
  provided: Record<string, string> | undefined,
  clientIp: string | undefined,
): Record<string, string> {
  const userData: Record<string, string> = {};
  for (const key of USER_DATA_KEYS) {
    const configured = config?.[key];
    const fromModel = provided?.[key];
    const value = MODEL_OVERRIDABLE.has(key) ? fromModel || configured : configured ?? fromModel;
    if (value) userData[key] = value;
  }
  userData.ip = clientIp || '10.0.0.0';
  return userData;
}

/** Принимает ли операция userData: видно по её шаблону (ключ userData). */
export const templateTakesUserData = (template: Record<string, unknown> | undefined): boolean =>
  !!template && typeof template === 'object' && 'userData' in template;

/** IP машины, с которой запущен MCP: клиента по stdio не видно, поэтому берётся её адрес. */
export function localIp(interfaces: Record<string, NetworkInterfaceInfo[] | undefined>): string | undefined {
  for (const list of Object.values(interfaces)) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return undefined;
}

/** Сервисы, которые разрешены конфигом: их эндпоинты указаны пользователем. */
export function allowedServices(catalog: BridgeService[], services: Record<string, ServiceEntry>): BridgeService[] {
  return catalog.filter((service) => baseServiceId(service.id) in services);
}

/** Сервисы из конфига, которых нет в каталоге моста (устаревший конфиг или модель переименована). */
export function missingInCatalog(catalog: BridgeService[], services: Record<string, ServiceEntry>): string[] {
  const known = new Set(catalog.map((service) => baseServiceId(service.id)));
  return Object.keys(services).filter((name) => !known.has(name));
}
