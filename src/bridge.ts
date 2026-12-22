/** HTTP-клиент к thrift-rest-bridge: каталог сервисов, шаблон операции, проксирование вызова. */
import type { BridgeService } from './logic.js';
import { bridgeServiceId } from './logic.js';

export class BridgeClient {
  private readonly baseUrl: string;

  constructor(
    url: string,
    private readonly timeoutMs = 30000,
  ) {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = text ? JSON.parse(text) : undefined;
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const message = extractError(payload) ?? text.slice(0, 500);
      throw new Error(`Мост ответил HTTP ${response.status} на ${method} ${path}: ${message}`);
    }
    return payload as T;
  }

  /** Каталог всех сервисов из модели thrift. */
  async listServices(): Promise<BridgeService[]> {
    return this.request<BridgeService[]>('GET', '/services');
  }

  /** Шаблон аргументов операции — пустые значения нужных полей. */
  async template(service: string, operation: string): Promise<Record<string, unknown>> {
    return this.request('GET', `/services/${encodeURIComponent(bridgeServiceId(service))}/operations/${encodeURIComponent(operation)}/template`);
  }

  /** Вызов операции: модель сообщает только имя сервиса и операции, endpoint берётся из конфига. */
  async call(service: string, operation: string, endpoint: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request(
      'POST',
      `/services/${encodeURIComponent(bridgeServiceId(service))}/operations/${encodeURIComponent(operation)}`,
      { endpoint, body: args },
    );
  }
}

/** Ошибки бриджа приходят как Micronaut: {message}, {errors:[{message}]} или {_embedded:{errors:[{message}]}}. */
function extractError(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const embedded = (record._embedded as Record<string, unknown> | undefined)?.errors;
  const errors = Array.isArray(record.errors) ? record.errors : embedded;
  if (Array.isArray(errors)) {
    const messages = errors
      .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).message : undefined))
      .filter((item): item is string => typeof item === 'string');
    if (messages.length > 0) return messages.join('; ');
  }
  if (typeof record.message === 'string') return record.message;
  return undefined;
}
