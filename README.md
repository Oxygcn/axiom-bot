<div align="center">

# axiom bot

**Memecoin trading bot for Solana with a local, file-first CRM dashboard.**

Парсит интерфейс Axiom через WebSocket, гоняет три стратегии, считает риск и выходы,
пишет всё в файлы — а рядом живёт панель без сборки и зависимостей.

![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-1.47-2ead33?style=flat-square&logo=playwright&logoColor=white)
![No build step](https://img.shields.io/badge/CRM-no%20build%20step-8a2be2?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-black?style=flat-square)

[Панель](#панель-crm) · [Архитектура](#архитектура) · [Быстрый старт](#быстрый-старт) · [Стратегии](#стратегии) · [Replay и sweep](#replay-и-sweep) · [**Презентация**](https://oxygcn.github.io/axiom-bot/)

<img src="docs/screenshots/overview.png" alt="Axiom CRM — обзор" width="100%">

</div>

> ⚠️ Автоматизация UI может нарушать правила Axiom → риск бана. Используй отдельный кошелёк с небольшой суммой.
> Прибыль не гарантирована: большинство мемкоинов уходит в ноль. Проект вырос из бумажной торговли и реплеев, не из обещаний доходности.

## Что это

Торговый бот, который не трогает приватные API: он подключается к уже залогиненной вкладке Chrome,
слушает WebSocket-поток Axiom, нормализует его в `Token`, прогоняет через фильтры и стратегии и исполняет сделки кликами.
Рядом — CRM на `node:http` и ванильном JS: статус, сделки, девы, нарративы, конфиг, ручные команды.

**Инженерные решения, которые здесь интересны:**

- **File-first IPC.** Бот и панель не делят процесс: бот пишет `data/status.json` каждые 2 секунды,
  панель складывает команды в `data/control.json`, бот их забирает. Упавшая панель не роняет торговлю,
  упавший бот не ломает панель — она честно покажет последний снимок и офлайн-режим.
- **Replay как гражданин первого класса.** Любая запись WS проигрывается как бумажная торговля,
  сравнивается с базой девов, проверяется `--set`-флагами и перебирается `sweep`-ом. Настройка порогов — не на глаз.
- **Панель без сборки.** 0 npm-зависимостей, 0 бандлеров: `oxy.css` + `crm.css` + один `app.js`, шрифты лежат локально.
- **Конфиг — единственный источник порогов.** Всё, что можно крутить, живёт в `config.json` и профилях; `reload` подхватывает без рестарта.

## Панель (CRM)

`npm run crm` → http://127.0.0.1:4317

| Девы | Сделки |
|---|---|
| ![Девы](docs/screenshots/devs.png) | ![Сделки](docs/screenshots/trades.png) |

| Карточка дева | Нарративы |
|---|---|
| ![Карточка дева](docs/screenshots/dev-drawer.png) | ![Нарративы](docs/screenshots/narratives.png) |

<p align="center">
  <img src="docs/screenshots/settings.png" alt="Настройки" width="72%">
  <img src="docs/screenshots/mobile.png" alt="Мобильная версия" width="20%">
</p>

**Разделы:** обзор (equity, PnL за день/всего, комиссии, PnL по дням), позиции (ручное закрытие с подтверждением),
сделки (фильтры + CSV), сигналы с причинами, база девов с заметками и классами, нарративы, настройки.

*Скриншоты сняты с демонстрационным снимком статуса («бот на связи»), торговые цифры — из реальных файлов бумажной торговли.*

- **Команды боту** (`data/control.json`, опрос раз в 2 с): `halt` — стоп-кран, `resume`, `close <mint>`, `reload`.
  Команды старше 120 секунд на старте помечаются `expired`; результаты — в `data/control-log.jsonl`.
- **Заметки по девам** — `data/crm-devs.json`; класс `white`/`black` пишется в `config.json` и ставит `reload` в очередь.
- **Статус** — `data/status.json` каждые 2 с; без него панель читает `risk.json` и `positions.json`.
- **Шрифты** — Playfair Display, Oswald, Hou в `src/crm/public/fonts/` (OFL-лицензии рядом), интернет панели не нужен.

## Архитектура

```mermaid
flowchart LR
    A[Chrome + Axiom] -->|WebSocket| B[browser/wsInterceptor]
    B --> C[normalizer + fieldMap]
    C --> D[filters]
    D --> E[strategies: momentum / dev / narrative]
    E --> F[risk: size, limits, day stop]
    F --> G[positions: SL, TP ladder, trailing]
    G --> H{paper / live}
    H -->|paper| I[paperBroker + trades.jsonl]
    H -->|live| J[executor: DOM clicks]
    I -.-> K[(data/*.jsonl)]
    J -.-> K
    K --> L[CRM server on node:http]
    L --> M[status.json / control.json]
    M -.-> A
```

- `src/browser/` — сессия Playwright к уже открытому Chrome, перехват WS, DOM-снимки, исполнение кликами.
- `src/core/` — нормализация, фильтры, стратегии, риск, позиции, анализ состояния, база девов и нарративов.
- `src/infra/` — конфиг, логи, JSONL-хранилище, статус для панели, очередь команд, Telegram (`/stop`, `/start`, `/status`, `/narratives`).
- `src/crm/` — сервер панели, read-модели и статичный фронтенд.
- `data/` — состояние торговли (в репозиторий не попадает).

## Быстрый старт

```bash
npm i
npx playwright install chromium
```

| # | Шаг | Команда | Результат |
|---|-----|---------|-----------|
| 0 | Логин | `start-chrome.bat` / `./start-chrome.sh` | Открывается обычный Chrome, входишь в Axiom через Google. Окно не закрывай — бот подключится к нему |
| 1 | Разведка | `npm run recon -- --min=15` | `recordings/.../ws.jsonl` + `summary.json` — формат данных Axiom |
| 2 | Парсер | правка `fieldMap` в `config.json` | `tokensParsed > 0` в таблице recon |
| 3 | Бумажная торговля | `npm run paper` | `data/signals.jsonl`, `data/trades.jsonl`, виртуальный PnL |
| 4 | Селекторы | `execution.selectors` в `config.json` | Бот умеет нажимать Buy/Sell |
| 5 | Live на минималке | `positionPct: 0.5`, `npm run live` | Реальные сделки по $1–5 |
| 6 | Панель | `npm run crm` | CRM на http://127.0.0.1:4317 |

Офлайн-проверка логики без браузера: `npm run test:sim`.

## Стратегии

Бот прогоняет токен через все включённые стратегии и берёт сигнал с наибольшим score.
У каждой — свои фильтры, выходы, размер позиции и лимит открытых позиций.

| Стратегия | Идея | Настройки |
|---|---|---|
| `momentum` | давление покупок, холдеры, объём/ликвидность | `strategy` (`enabled: false` — выключить) |
| `dev` | ранний вход (до 10 мин) в новый токен дева с успешной историей | `strategies.dev`, `devs` |
| `narrative` | лидер темы, когда вокруг неё массово запускают копии | `strategies.narrative`, `narratives` |

**Девы.** История deployer-кошельков копится в `data/devs.json` (миграции, max mcap, слил ли дев долю).
Классы: `good` (≥2 успеха и ≥30% успешных), `bad` (4+ запуска без успеха или частые сливы), `serial` (8+ запусков/сутки),
`white`/`black` — ручные списки. Токены `bad`/`serial`/`black` не покупает **ни одна** стратегия.
Если доля дева падает на `devSellExitPct`% от доли при входе — позиция закрывается сразу.

**Нарративы.** Слова из имени/тикера группируются за `narratives.windowSec`. Сигнал — когда у темы ≥`minLaunches` запусков,
≥`minRunners` «ракет», и токен входит в топ-`maxRank` по mcap. Свои темы — в `narratives.manual`.
Telegram: `/narratives` — горячие темы сейчас.

**Засеять базу девов по старым записям:** `npm run intel -- recordings/<папка>/ws.jsonl [ещё записи...]` →
`data/devs.json` + `intel-report.json`. Replay с готовой базой: `npm run replay -- <запись> --devs data/devs.json`
(не используй базу, собранную по этой же записи, — это подглядывание в будущее).

## Replay и sweep

- `npm run replay -- recordings/<папка>/ws.jsonl` — бумажная торговля по записи + отчёт `replay-report.json`.
  Таблица «Если ослабить ОДИН фильтр» показывает токены, которым мешал только этот фильтр, и что с ними было дальше.
- `--set путь=значение` меняет настройку на один прогон: `--set filters.minHolders=20 --set strategy.confirmSec=30`.
- `npm run sweep -- recordings/<папка>/ws.jsonl` — перебор комбинаций из `sweep.json`, итог в `sweep-report.json`.
- Критерий для живых денег: PF ≥ 1.3 и просадка < 40% на 30+ сделках.

## Маленький депозит ($30–50): профиль `small`

`npm run paper -- --profile=small`, `npm run replay -- <запись> --profile=small`, `npm run sweep -- <запись> --profile=small`
(или `AXIOM_PROFILE=small`). Профиль `profiles/small.json` переопределяет только отличия от `config.json`.

- Комиссии считаются по-настоящему: Axiom `execution.feePct` (0.95%) + `execution.feePerTxSol` за транзакцию.
- `risk.sizing` — лестница роста: 20% баланса до 0.5 SOL → 12% до 1 SOL → 7% до 3 SOL → 4% дальше.
- `minPositionSol` / `maxPositionSol` / `reserveSol` — минимум позиции, потолок и запас на комиссии.
- `maxDrawdownPct` — жёсткий стоп при просадке от старта (снимается только `/start`), `lossStreakPause` — пауза после серии минусов.
- `exits.minPartSellSol` — мелкие частичные продажи не делаются, вместо них продаётся всё.

## Ведение позиции

- **Анализ состояния** (`src/core/analysis/state.ts`): health 0..100 по потоку покупок, тренду цены, росту холдеров,
  ускорению активности и действиям дева.
- **План выхода** (`src/core/exitPlan.ts`): для хорошего дева цель = 70% от медианного пика его прошлых токенов (2.5–8x),
  тейки лесенкой (x2 → середина → цель), остаток — мунбэг с широким трейлингом.
- **Тейк на откате** (`exits.tpPullbackPct`): если на уровне тейка монета сильная — ждём отката 12% от нового пика.
- **Фильтр виков**: стоп/трейлинг срабатывают только если цена держится за уровнем `slConfirmSec`/`trailConfirmSec`;
  `hardStopPct` — мгновенно.
- **Слабость** (`exits.weakSec`): после тейка монету сливают — продаём остаток, не дожидаясь трейлинга.
- **Докупки** (`adds`): «пирамида» в силу (x1.4–2.5, новый максимум, health ≥ 70).
- **Повторный вход** (`reentry`): вышли по стопу, монета отросла на 30%+ при активных покупках — входим ещё раз половиной.

## Стек и структура

**TypeScript** без фреймворков, **Playwright** для браузера, JSONL для журналов, `node:http` + ванильный JS для CRM.
Сборки нет: `tsx` запускает `.ts` напрямую.

```
src/
  browser/    Playwright-сессия, WS-перехват, DOM, исполнение кликами
  core/       normalizer, filters, strategy, risk, positions, engine
  core/analysis/   health и поток покупок
  core/intel/      база девов и нарративов
  core/strategies/ momentum, dev, narrative, early
  infra/      config, logger, store, status, control, telegram
  crm/        server.ts, data.ts, public/ (oxy.css, crm.css, app.js, fonts)
config.json   все пороги и fieldMap
profiles/     переопределения под маленький депозит
```

Проверки: `npm run test:sim`, `npm run test:strategies`, `npm run test:exits`, `npx tsc --noEmit`.

## License

MIT — см. [LICENSE](LICENSE).
