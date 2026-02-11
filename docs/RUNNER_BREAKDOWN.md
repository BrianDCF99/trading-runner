# Trading Runner Breakdown

This document explains how `trading-runner` works end to end so you can reason about behavior, debug issues, and extend it safely.

## 1) What the runner is

`trading-runner` is a long-running TypeScript service that:

1. Pulls market/instrument data from Bybit.
2. Runs strategy plugins to produce normalized setups.
3. Persists run state and setup state to Supabase.
4. Emits `READY` notifications to Telegram.
5. Repeats on an interval (default: 60s).

The current production implementation is Bybit-first, but scaffolding exists for `binance` and `okx`.

## 2) High-level architecture

Code areas:

- `src/index.ts`: process lifecycle, scan loop, Telegram command routing.
- `src/engine/orchestrator.ts`: one scan cycle orchestration and persistence order.
- `src/engine/plugins/*`: plugin adapters that map raw strategy output into `NormalizedSetup`.
- `src/engine/bybitStrategies.ts`: strategy screening logic (funding + new listings).
- `src/exchanges/bybitClient.ts`: Bybit REST API wrappers.
- `src/storage/supabaseStore.ts`: all DB reads/writes used by the runner.
- `src/notifications/telegramBot.ts`: Telegram send + polling command adapter.
- `src/config/env.ts`: `.env` parsing and validation.

Data dependencies:

- External exchange API: Bybit public market endpoints.
- Database: Supabase Postgres schema under `database/supabase`.
- Optional notifications/control plane: Telegram Bot API.

## 3) Process startup flow

Startup entrypoint: `src/index.ts`.

On boot:

1. Environment variables are parsed by `src/config/env.ts` using Zod.
2. Supabase client is created (`createSupabaseServiceClient`):
   - if `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are missing, client is `null`.
   - runner still runs scans, but all DB methods no-op.
3. Telegram bot instance is created:
   - if `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID` missing, notifications and command polling are disabled.
4. Plugins are instantiated:
   - `BybitFundingPlugin`
   - `BybitNewListingPlugin`
5. `StrategyOrchestrator` is created with:
   - plugins
   - store
   - `RUNNER_NAME`
   - `RUNNER_EXCHANGE`
6. Scheduler starts:
   - immediate startup cycle (`executeCycle("startup")`)
   - periodic interval cycles using `SCAN_INTERVAL_MS`
7. Graceful shutdown handlers registered for `SIGINT`/`SIGTERM`.

Concurrency guard:

- `cycleInProgress` prevents overlapping scans.
- If an interval fires while previous cycle is still running, the new one is skipped with a warning.

## 4) One scan cycle, step by step

Cycle entry: `StrategyOrchestrator.runCycle()` in `src/engine/orchestrator.ts`.

### 4.1 Pre-flight

- Capture `startedAt`.
- Validate exchange support:
  - currently only `bybit` is implemented.
  - other exchanges throw a controlled error and mark engine status/error run.

### 4.2 Fetch exchange inputs

- Pull in parallel:
  - `getTickers()` from `/v5/market/tickers`
  - `getAllInstruments()` from paginated `/v5/market/instruments-info`

### 4.3 Load strategy toggle state

- Query `strategy_configs` for current exchange.
- Build:
  - `enabledIds: Set<string>`
  - `disabledIds: Set<string>`
  - `hasConfig` flag

This powers plugin-level and strategy-id-level enable/disable behavior.

### 4.4 Select runnable plugins

Plugin filtering rules:

1. Keep only plugins where `plugin.exchange === RUNNER_EXCHANGE`.
2. If no DB config rows exist for this exchange, run all applicable plugins.
3. If config exists:
   - plugin runs if any of its strategy IDs is explicitly enabled.
   - plugin also runs when none of its IDs is configured at all.
   - plugin does not run when configured IDs exist but none are enabled.

### 4.5 Execute plugins and normalize setups

- Runnable plugins execute in parallel.
- Each plugin returns `NormalizedSetup[]`.
- If strategy config exists, each setup is filtered by `isSetupEnabledForPlugin`:
  - explicit strategy disable always blocks.
  - explicit strategy enable allows.
  - plugin suite-level enable allows.

Setups from all plugins are deduplicated by `setup.key` using a `Map`.

### 4.6 Compute events and ready notifications

For each current setup, compare against previous DB state (`signals` table):

- no previous row:
  - emit `NEW`
  - if already ready, also emit `READY` and enqueue Telegram reason `NEW_READY`
- previous row exists and phase changed:
  - emit `PHASE_CHANGE`
- previous row was not ready and now ready:
  - emit `READY` and enqueue Telegram reason `BECAME_READY`

### 4.7 Persist cycle outputs

Persistence order:

1. `upsertSetups` (set `active=true`, update phase/score/payload/timestamps)
2. `deactivateMissingSetups` (mark stale active setups as `active=false`)
3. `insertSetupEvents`
4. `upsertMarketState` (price/funding/OI/volume snapshot per symbol)
5. `upsertEngineStatus` (`status="ok"`, heartbeat + counts in `meta`)
6. `recordScanRun` (`scanner_runs` row with timing + counts)

### 4.8 Return run result

Return value includes:

- full current setup list
- ready notification list
- run summary

`src/index.ts` then sends Telegram messages for ready notifications if bot is enabled.

## 5) Failure behavior

If any unhandled error happens inside `runCycle`:

1. `engine_status` is upserted with `status="error"` + `last_error`.
2. A failed `scanner_runs` row is inserted (`status="error"`).
3. Error is re-thrown to caller.
4. Caller logs `Cycle execution failed`.
5. `cycleInProgress` flag is reset in `finally` so next interval can continue.

If Supabase is not configured:

- Store methods short-circuit and do nothing.
- Runner still performs market scans and strategy logic in memory.
- `/status` and `/ready` command data will be empty/default because there is no DB backing.

## 6) Strategy implementation details

Core strategy code: `src/engine/bybitStrategies.ts`.

### 6.1 Funding short strategy (`bybit:funding-short:v1`)

Plugin: `src/engine/plugins/bybitFundingPlugin.ts`

Intent:

- find instruments with negative funding pressure and staged normalization before short entry.

State model (in-memory tracker by symbol):

- `WATCHING` -> `NORMALIZED` -> `DELAY_COMPLETE` -> `READY`
- tracker fields include peak funding, timestamps, normalized reference price.

Key thresholds:

- extreme threshold: funding <= `-0.5%` (`-0.005`)
- required delay after normalization: `8h`
- ready confirmation: current price below normalized price

Optional enrichment metrics (best effort):

- open interest trend (`getOpenInterest`)
- volume spike (`getKlines`)
- spread (`getOrderbook`)

If these optional calls fail, scan continues; they only affect metadata/score detail.

### 6.2 New listing strategy suite (`bybit:new-listing-suite:v2`)

Plugin: `src/engine/plugins/bybitNewListingPlugin.ts`

Strategy IDs in suite:

- `bybit:new-listing:red4h-hivol:v2`
- `bybit:new-listing:s7-pumpdump:v2`

Candidate universe:

- instruments launched recently (watch window includes all actionable 4h/8h/14d states)
- status `Trading`
- symbol present in ticker set
- first-hour turnover filter (`turnover_1h > $1M`)

Setup logic implemented from locked strategy doc:

- `Red4h+HiVol`:
  - at 4h, requires `ret_4h < 0` plus first-hour turnover > $1M
  - applies avoidance filters (`ret_4h > 10%`, extreme pump, crowded-short squeeze pattern)
  - enters leg 1 with SI-C sizing
- `S7 PumpDump`:
  - at 8h, requires `max_pump_4h > 15%` and `ret_8h < 0`
  - same avoidance filter family
  - deduplicated versus existing Signal 1 position

SI-C scale-in behavior:

- leg 1 at 4h for Signal 1
- leg 2 add at/after 8h only if `ret_8h < -10%`
- both legs use isolated risk assumptions in payload sizing metadata
- max hold is 14 days

## 7) Supabase data model used by runner

Schema source: `database/supabase/migrations/001_init.sql`.

Main tables:

- `strategy_configs`: runtime strategy toggles.
- `scanner_runs`: one row per cycle.
- `signals`: current/last-seen setup state.
- `signal_events`: event log (`NEW`, `PHASE_CHANGE`, `READY`).
- `market_state`: latest market snapshot by `(exchange, symbol)`.
- `engine_status`: heartbeat + latest status per exchange.
- `strategy_trackers`: persisted tracker snapshots for restart-safe strategy state

RLS:

- Enabled on all tables.
- Authenticated users have read-only policies.
- Runner writes using service-role key (bypasses RLS).

Seed defaults:

- `database/supabase/scripts/seed.sql` inserts starter strategy rows for Bybit plus placeholders for Binance/OKX.

## 8) Telegram integration behavior

Telegram adapter: `src/notifications/telegramBot.ts`.

Outbound:

- Runner sends formatted HTML messages for each newly ready setup.
- DB table names stay `signals`/`signal_events` for compatibility with existing schema and dashboard queries.

Polling (optional):

- enabled when `TELEGRAM_ENABLE_POLLING` is not `"false"` and bot creds exist.
- polls `getUpdates` and handles slash commands:
  - `/ping`: health check
  - `/status`: reads `engine_status`, latest run, setup counts
  - `/ready`: top ready setups
  - `/scan`: triggers immediate manual cycle
  - `/refresh`: re-sends pending entry prompts (default no-reply decisions) that are still `READY` and still enterable

Offset tracking:

- `offset` is stored in memory during process lifetime.
- after restart, polling starts fresh from new updates.

## 9) Environment variables and operational impact

Env parsing: `src/config/env.ts`.

Required for full functionality:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Required for Telegram notifications:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`

Common operational knobs:

- `SCAN_INTERVAL_MS` (default `60000`)
- `RUNNER_EXCHANGE` (default `bybit`)
- `RUNNER_NAME` (default `bybit-primary`)
- `BYBIT_API_BASE` (default `https://api.bybit.com`)
- `LOG_LEVEL` (`debug|info|warn|error`)

## 10) Observability and debugging checklist

When the runner is healthy, each cycle should produce:

1. "Starting scan cycle"
2. "Scan cycle completed" (from orchestrator)
3. "Cycle finished" (from index)

If cycles are being skipped:

- look for "Cycle skipped because previous cycle is still running"
- either strategy/API calls are slow or interval is too aggressive

If DB appears stale:

- verify service-role key and project URL
- verify migrations + seed applied
- verify `engine_status.last_heartbeat` updates every interval

If Telegram is silent:

- verify `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`
- verify bot is in target chat
- verify poll/send API access not blocked

## 11) Extension points

To add another exchange:

1. Implement exchange client module (like `bybitClient.ts`).
2. Implement exchange-specific strategy plugins returning `NormalizedSetup`.
3. Register plugins in `src/index.ts`.
4. Set `RUNNER_EXCHANGE` accordingly.

To add a new strategy in existing exchange:

1. Add strategy logic in engine layer.
2. Add/extend plugin and map to unique `strategy_id`.
3. Seed `strategy_configs` row in SQL.
4. Confirm dashboard consumes the new setup shape/payload fields.

## 12) Current limitations to be aware of

- Only Bybit exchange cycle is implemented.
- Telegram polling offset is process-local.
- No built-in retry/backoff orchestration beyond per-cycle failure handling.
- No deterministic test suite currently ships with this runner.
- Funding/listing tracker snapshots are persisted, but only strategy-internal state is stored (not order execution state).
