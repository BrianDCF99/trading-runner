# Funding Rule I v7 Implementation Digest

## Scope
- Strategy document source: `FUNDING_STRATEGY_FINAL_v7.md`.
- Implemented strategy id: `bybit:funding:rule-i:v7`.
- Runner suite id: `bybit:funding-suite:v7`.
- Exchange scope: Bybit linear USDT/USDC perpetuals only.

## Rule-to-Code Checklist
- `Extreme detection`: funding rate `<= -0.5%/h` (`-0.005`).
- `Normalization event`: first non-extreme funding point after an extreme episode while rate is moving toward `0`.
- `Rule I condition A`: `pump_before_extreme < 3%`.
- `Rule I condition B`: `time_since_prev_signal < 4h`.
- `Entry`: `READY` phase emitted at normalization timestamp when both A and B are true.
- `Hold`: fixed 8h hold lifecycle (`READY -> HOLDING -> READY_CLOSE -> CLOSED`).
- `Exit`: `READY_CLOSE` emitted at 8h checkpoint.
- `Skip`: if A or B fail, phase becomes `SKIPPED` with explicit `disqualificationReason`.

## Runtime Data Used
- Current funding rate and last price from `Bybit /v5/market/tickers`.
- Instrument filters from `Bybit /v5/market/instruments-info`.
- No dependency on new-listing candle/LS ratio methods.

## Tracking Model
- Funding tracker state is isolated in:
  - `src/strategies/funding/bybitFundingRuleI.ts`
- Tracker persistence key:
  - `bybit:funding:rule-i:v7:trackers`
- New-listing tracker persistence key:
  - `bybit:new-listing:v2:trackers`
- Orchestrator now hydrates/persists tracker state per plugin, not one shared global blob.

## Notifications
- Funding-specific message formatter file:
  - `src/notifications/messages/fundingTelegramMessages.ts`
- New-listing-specific message formatter file:
  - `src/notifications/messages/newListingTelegramMessages.ts`
- Dispatcher:
  - `src/notifications/strategyTelegramMessages.ts`

## Watching Command Support
- `/watching funding` now resolves to funding stage catalog.
- Funding watch sections:
  - `WATCHING`, `READY`, `HOLDING`, `CLOSE`, `CLOSED`
- New-listing watch sections remain separate:
  - `WATCHING`, `LEG1`, `LEG2`, `S7`, `CLOSED`

## Testing + Mocking
- Runner funding mock command:
  - `npm run telegram:mock-funding-triggers -- --dry-run`
- Tester funding strategy unit tests:
  - `trading-tester/test/fundingRuleIStrategy.test.ts`
- Tester simulation strategy switch:
  - `npm run simulate -- --strategy funding-rule-i`

## DB Enablement
- New migration to enable funding strategy ids:
  - `database/supabase/migrations/009_enable_funding_rule_i_v7.sql`
- Seed now includes both new-listing and funding v7 strategy config rows:
  - `database/supabase/scripts/seed.sql`

## Known Assumptions
- Entry confirmation is still button-driven and stored in `setup_execution_decisions`; lifecycle phase progression is strategy-time-driven.
- One active funding signal key per symbol (`bybit:funding:rule-i:<symbol>`), not multi-position-per-symbol ledgering.
