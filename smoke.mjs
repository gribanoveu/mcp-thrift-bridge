// Проверка сервера целиком: поднимает dist/index.js по stdio и дергает инструменты JSON-RPC.
// Запуск: npm run build && node smoke.mjs  (нужен config.yaml рядом; SMOKE_CONFIG — другой путь)
// Реальный вызов — только если заданы SMOKE_SERVICE и SMOKE_OPERATION (SMOKE_ARGS/SMOKE_USERDATA — JSON).
import { spawn } from 'node:child_process';

const config = process.env.SMOKE_CONFIG ?? 'config.yaml';
const server = spawn('node', ['dist/index.js', '--config', config], { stdio: ['pipe', 'pipe', 'inherit'] });
let nextId = 1;
const pending = new Map();
let buffer = '';

server.stdout.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  }
});

function send(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    setTimeout(() => reject(new Error(`${method}: нет ответа за 60s`)), 60000).unref();
  });
}

const call = async (name, args) => {
  const response = await send('tools/call', { name, arguments: args });
  const text = response.result?.content?.[0]?.text ?? JSON.stringify(response);
  return { isError: response.result?.isError ?? false, text };
};

const parseJson = (value) => (value ? JSON.parse(value) : undefined);

try {
  await send('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '1.0.0' },
  });
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const tools = await send('tools/list', {});
  console.log('tools:', tools.result.tools.map((tool) => tool.name).join(', '));

  const list = await call('list_services', {});
  console.log('list_services:', list.text.slice(0, 1200));
  const services = JSON.parse(list.text);
  const first = services[0];
  if (!first) throw new Error(`в ${config} нет сервисов, доступных через мост`);

  const tpl = await call('describe_operation', { service: first.service, operation: first.operations[0].name });
  console.log('describe_operation:', tpl.text.slice(0, 400));

  // Сервис вне конфига должен быть отклонён.
  const denied = await call('call_operation', { service: 'com.example.NotConfiguredService', operation: 'noop' });
  console.log('call_operation (сервис вне конфига):', denied.isError ? 'отклонён' : 'НЕ ОТКЛОНЁН', denied.text.slice(0, 200));
  if (!denied.isError) throw new Error('сервис вне конфига не был отклонён');

  const service = process.env.SMOKE_SERVICE;
  const operation = process.env.SMOKE_OPERATION;
  if (service && operation) {
    const result = await call('call_operation', {
      service,
      operation,
      userData: parseJson(process.env.SMOKE_USERDATA),
      args: parseJson(process.env.SMOKE_ARGS) ?? {},
    });
    console.log('call_operation:', result.isError ? 'ERROR ' : '', result.text.slice(0, 400));
  } else {
    console.log('реальный вызов пропущен: задайте SMOKE_SERVICE и SMOKE_OPERATION');
  }
} finally {
  server.kill();
}
