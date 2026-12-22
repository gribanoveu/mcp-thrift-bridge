/** Проверка чистой логики: npm test */
import assert from 'node:assert/strict';
import {
  allowedServices,
  baseServiceId,
  bridgeServiceId,
  buildUserData,
  localIp,
  missingInCatalog,
  normalizeServices,
  operationKind,
  requiredUserDataFields,
  templateTakesUserData,
  userDataInputFields,
} from './logic.js';

assert.equal(baseServiceId('com.example.thrift.tax.TaxApiService.Client'), 'com.example.thrift.tax.TaxApiService');
assert.equal(bridgeServiceId('com.example.thrift.tax.TaxApiService'), 'com.example.thrift.tax.TaxApiService.Client');

// kind: без kind или строкой — read; объект → свой kind, операции переопределяют kind сервиса.
const services = normalizeServices({
  'a.B.Client': 'http://b/tapi',
  'a.C': { endpoint: 'http://c/tapi', kind: 'read', operations: { save: 'write' } },
});
assert.equal(services['a.B'].kind, 'read');
assert.equal(services['a.C'].kind, 'read');
assert.equal(operationKind(services['a.C'], 'find'), 'read');
assert.equal(operationKind(services['a.C'], 'save'), 'write');

const catalog = [
  { id: 'a.B.Client', name: 'B', operations: [{ name: 'op' }] },
  { id: 'a.Z.Client', name: 'Z', operations: [] },
];
assert.deepEqual(allowedServices(catalog, services).map((service) => service.name), ['B']);
assert.deepEqual(missingInCatalog(catalog, services), ['a.C']);

// userData: непустые поля из конфига подставляются, null — обязательны в вызове.
const config = { id: null, authorizedApplicationId: 'mcp', projectId: 'my-project', customerId: null };
assert.deepEqual(requiredUserDataFields(config), ['id', 'customerId']);
assert.deepEqual(userDataInputFields(config), { required: ['id', 'customerId'], optional: [] });

assert.deepEqual(buildUserData(config, { id: 'A12345', customerId: '1234567' }, '10.1.1.1'), {
  id: 'A12345',
  authorizedApplicationId: 'mcp',
  projectId: 'my-project',
  customerId: '1234567',
  ip: '10.1.1.1',
});
// null-поле без значения просто опускается: вызов не блокируется.
assert.deepEqual(buildUserData(config, { id: 'A12345' }, '10.1.1.1'), {
  id: 'A12345',
  authorizedApplicationId: 'mcp',
  projectId: 'my-project',
  ip: '10.1.1.1',
});
assert.deepEqual(buildUserData(config, undefined, '10.1.1.1'), {
  authorizedApplicationId: 'mcp',
  projectId: 'my-project',
  ip: '10.1.1.1',
});
// id и customerId из вызова переопределяют значения конфига, projectId и authorizedApplicationId — нет.
const filled = { id: 'svc-user', authorizedApplicationId: 'mcp', projectId: 'my-project', customerId: '1234567' };
const overridden = buildUserData(filled, { id: 'A12345', projectId: 'hacked', authorizedApplicationId: 'other' }, '10.1.1.1');
assert.equal(overridden.id, 'A12345');
assert.equal(overridden.projectId, 'my-project');
assert.equal(overridden.authorizedApplicationId, 'mcp');
assert.equal(overridden.customerId, '1234567');
// ip из вызова не принимается, при отсутствии адреса — 10.0.0.0.
assert.equal(buildUserData(filled, { ip: '1.2.3.4' }, '10.1.1.1').ip, '10.1.1.1');
assert.equal(buildUserData(filled, undefined, undefined).ip, '10.0.0.0');
// конфиг без null: userData можно не передавать вовсе.
assert.deepEqual(userDataInputFields(filled), { required: [], optional: ['id', 'customerId'] });

// userData подставляется только в операции, чей шаблон его содержит.
assert.equal(templateTakesUserData({ userData: {}, organizationId: '' }), true);
assert.equal(templateTakesUserData({ months: [0], year: 0 }), false);
assert.equal(templateTakesUserData({}), false);
assert.equal(templateTakesUserData(undefined), false);

// localIp: первый не-loopback IPv4, иначе undefined.
const iface = (address: string, internal: boolean) => ({ address, netmask: '255.0.0.0', family: 'IPv4', mac: '', internal });
assert.equal(localIp({ lo: [iface('127.0.0.1', true)], eth0: [iface('10.1.2.3', false)] } as never), '10.1.2.3');
assert.equal(localIp({ lo: [iface('127.0.0.1', true)] } as never), undefined);

console.log('logic ok');
