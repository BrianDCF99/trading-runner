# Strategy Interference Scenarios (Exhaustive Checklist)

This document lists where funding and new-listing strategies can interfere and how the current code mitigates each case.

## 1) Strategy Config Collisions
- Scenario: DB enables/disables wrong ids, causing one strategy to suppress another.
- Risk: Funding or new-listing silently does not run.
- Mitigation:
  - Separate ids in `src/strategies/ids.ts`.
  - Plugin filtering uses `strategyIds` membership in orchestrator.
  - Migration `009_enable_funding_rule_i_v7.sql` explicitly enables funding v7 ids.

## 2) Tracker State Collisions
- Scenario: Two strategies write into the same tracker state key.
- Risk: Corrupt lifecycle transitions.
- Mitigation:
  - New-listing key: `bybit:new-listing:v2:trackers`.
  - Funding key: `bybit:funding:rule-i:v7:trackers`.
  - Orchestrator persists trackers per plugin key.

## 3) Signal Key Collisions
- Scenario: Same `signal_key` format for different strategies.
- Risk: UPSERT overwrites unrelated strategy row.
- Mitigation:
  - New-listing key prefix: `bybit:new-listing:...`.
  - Funding key prefix: `bybit:funding:rule-i:...`.

## 4) Phase Namespace Collisions
- Scenario: `/watching` section logic assumes one strategy phase set.
- Risk: Funding phases appear as unknown/hidden.
- Mitigation:
  - Strategy stage catalogs now define watch sections per strategy.
  - `/watching` maps phase->section via selected catalog.

## 5) Notification Formatter Collisions
- Scenario: Shared formatter assumes new-listing payload fields.
- Risk: Missing/incorrect funding alert content.
- Mitigation:
  - Funding formatter isolated in `messages/fundingTelegramMessages.ts`.
  - New-listing formatter isolated in `messages/newListingTelegramMessages.ts`.
  - Dispatcher routes by strategy id.

## 6) Positions Command Cross-Talk
- Scenario: positions query phase list omits funding holding phases.
- Risk: Member sees incomplete holdings.
- Mitigation:
  - `getPositionsForMember` includes funding phases (`READY`, `HOLDING`, `READY_CLOSE`, `CLOSED`).

## 7) Market Data API Contention
- Scenario: Additional strategy API calls push scan cycles longer.
- Risk: stale scans, delayed alerts.
- Current status:
  - Funding v7 uses ticker + instrument feeds already fetched by orchestrator.
  - No extra Bybit calls per symbol for funding v7.

## 8) Telegram Rate Limit Contention
- Scenario: Both strategies emit bursts of alerts.
- Risk: Telegram 429 drops/defers alerts.
- Mitigation:
  - `TelegramBot.sendMessage` retries on 429 using `retry_after`.
  - Residual risk remains on very large bursts.

## 9) DB Event Volume Contention
- Scenario: Multiple strategies increase `signal_events` write volume.
- Risk: dashboard lag, larger query cost.
- Mitigation:
  - Event writes remain batched per cycle.
  - Current schema indexes still valid (`exchange`, `active`, `is_ready`).

## 10) Lifecycle Timing Conflicts
- Scenario: A symbol has simultaneous strategy opportunities.
- Risk: ambiguous action priority.
- Current status:
  - Strategies remain independent by `signal_key` and `strategy_id`.
  - No global “one-position-per-symbol-across-strategies” lock exists yet.

## 11) Manual Decision Semantics
- Scenario: Default no-reply decision (`not_filled`) conflicts with strategy lifecycle transitions.
- Risk: signal phase advances despite no manual fill confirmation.
- Current status:
  - Decisions are stored per setup/member.
  - Lifecycle transitions are strategy-time-driven.
  - Future improvement: execution-confirmed lifecycle gating.

## 12) Command Ambiguity
- Scenario: User runs `/watching` without strategy arg when multiple strategies enabled.
- Risk: wrong mental model of what is being displayed.
- Mitigation:
  - Command supports explicit strategy aliases (`/watching new-listing`, `/watching funding`).
  - Default remains first catalog for backward compatibility.

## 13) Migration Ordering Conflict
- Scenario: Database stuck in "new-listing-only" scope from migration `008`.
- Risk: funding never appears even though runner code supports it.
- Mitigation:
  - Apply migration `009_enable_funding_rule_i_v7.sql`.
  - Re-run seed if needed.

## 14) Tester Strategy Drift
- Scenario: Runner strategy behavior evolves but tester stays old.
- Risk: backtests stop representing live logic.
- Mitigation:
  - Added funding strategy module in `trading-tester`.
  - Added dedicated funding tests and CLI strategy switch.

## 15) Mock Coverage Gaps
- Scenario: new-listing mocks pass but funding alert flow untested.
- Risk: first live funding alert path is unverified.
- Mitigation:
  - Added funding mock trigger script:
    - `npm run telegram:mock-funding-triggers`
