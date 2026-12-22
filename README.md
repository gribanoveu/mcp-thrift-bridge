# mcp-thrift-bridge

MCP-сервер (stdio, TypeScript) для вызова thrift-сервисов через
[thrift-rest-bridge](https://github.com/artemy-osipov/thrift-rest-bridge) — JSON-мост над thrift.
Модель видит **только** сервисы, у которых в `config.yaml` указан endpoint.

## Установка

Готовый пакет (`mcp-thrift-bridge-<version>.tgz`) собирается джобой `release` на каждый тег `vX.Y.Z`
и лежит в [Releases](https://github.com/gribanoveu/mcp-thrift-bridge/releases). Ставится глобально —
появляется команда `mcp-thrift-bridge`:

```sh
npm install -g https://github.com/gribanoveu/mcp-thrift-bridge/releases/download/v0.1.0/mcp-thrift-bridge-0.1.0.tgz
```

В npm-реестр пакет не публикуется (`private: true`).

Или из исходников:

```sh
git clone https://github.com/gribanoveu/mcp-thrift-bridge.git
cd mcp-thrift-bridge
npm install && npm run build
node dist/index.js --config config.yaml     # или MCP_THRIFT_CONFIG=... node dist/index.js
```

## Подключение в MCP-клиенте

Сервер работает по stdio: клиент запускает его подпроцессом. Нужен только путь к вашему `config.yaml`
(его формат — ниже). Пример для `.mcp.json` с установленным пакетом:

```json
{
  "mcpServers": {
    "thrift-bridge": {
      "command": "mcp-thrift-bridge",
      "args": ["--config", "/абсолютный/путь/config.yaml"]
    }
  }
}
```

Если запускаете из исходников — командой `node` с путём до `dist/index.js`:

```json
{
  "mcpServers": {
    "thrift-bridge": {
      "command": "node",
      "args": [
        "/абсолютный/путь/mcp-thrift-bridge/dist/index.js",
        "--config",
        "/абсолютный/путь/mcp-thrift-bridge/config.yaml"
      ]
    }
  }
}
```

Вместо `--config` путь к конфигу можно задать переменной окружения `MCP_THRIFT_CONFIG`:

```json
{
  "mcpServers": {
    "thrift-bridge": {
      "command": "mcp-thrift-bridge",
      "env": { "MCP_THRIFT_CONFIG": "/абсолютный/путь/config.yaml" }
    }
  }
}
```

## Конфиг

Скопируйте [config.example.yaml](config.example.yaml) в `config.yaml` — он в `.gitignore`.

```yaml
bridge:
  url: https://thrift-bridge.example.com/api/thrift-rest-bridge-api   # откуда GET /services
  timeoutMs: 30000
userData:                       # строка — подставится сама, null — укажет модель
  id: null
  authorizedApplicationId: mcp
  projectId: my-project
  customerId: null
services:                       # FQCN (с .Client или без) -> endpoint thrift
  com.example.thrift.tax.TaxApiService:
    endpoint: https://thrift-bridge.example.com/tax-api/tapi
```

`services` — белый список: сервиса нет в конфиге → он не появляется в `list_services` и
`call_operation`/`describe_operation` отвечают ошибкой. Endpoint можно задать и строкой
(`TaxApiService: http://...`). Путь не всегда `/tapi` — бывает `/tapi/v2`, `/accounts`,
`/org-api`, `/tapi/currentTime`.

`kind` (`read` | `write`) и `allowWrites` поддержаны, но пока не размечены: без `kind`
операция считается `read` и вызывается. Когда разметим — `kind: write` будет запрещён
при `allowWrites: false` (по умолчанию), а `operations: { save: write }` переопределит
`kind` отдельных операций.

## Инструменты

| Инструмент | Что делает |
| --- | --- |
| `list_services(filter?)` | сервисы из конфига, их операции, `kind` и `allowed` |
| `describe_operation(service, operation)` | шаблон аргументов, `kind`, `needsUserData` и подсказка по userData |
| `call_operation(service, operation, userData?, args?)` | вызов (`POST .../operations/{op}`), endpoint берётся из конфига |

## userData

`userData` подставляется, только если операция его принимает — это видно по её шаблону
(`needsUserData` в `describe_operation`). Операции без `userData` вызываются без него.

Поля собираются так (позже — сильнее):

1. непустые значения из `config.userData`;
2. поля, переданные моделью в аргументе `userData` — переопределить можно `id` и `customerId`;
   `authorizedApplicationId` и `projectId` из конфига моделью не меняются;
3. `ip` — первый не-loopback IPv4 машины с MCP, иначе `10.0.0.0`.

Поля со значением `null` в конфиге просто не подставляются — вызов из-за них **не блокируется**,
нужен ли `id`/`customerId`, решает схема самого сервиса. Модели об этом говорят
инструкции сервера, описание `call_operation` и `expectedFromModel` в `describe_operation`.

## Лицензия

[MIT](LICENSE)

## Проверка

```sh
npm test            # сборка + проверка чистой логики
node smoke.mjs      # сервер по stdio против моста из config.yaml (SMOKE_SERVICE/SMOKE_OPERATION — чтобы вызвать операцию)
```

`npm test` проверяет только чистую логику и сеть не трогает. `smoke.mjs` поднимает сервер по
stdio, дёргает `list_services`, `describe_operation` и отказ на сервисе вне конфига; реальный
вызов делает, только если заданы `SMOKE_SERVICE` и `SMOKE_OPERATION`.
