# New Listing Strategy Code Checklist

This checklist digests `bybit_new_listing_short_strategy_FINAL.md` and verifies implementation in code.

Scope checked:
- `bybit_new_listing_short_strategy_FINAL.md`
- `src/engine/bybitStrategies.ts`
- `src/engine/plugins/bybitNewListingPlugin.ts`
- `src/engine/orchestrator.ts`
- `src/index.ts`

Legend:
- `[x]` Implemented
- `[~]` Partially implemented
- `[ ]` Missing

## 1) Signal Definitions and Inputs

- [x] **Universe restricted to new Bybit listings in watch window**
  - Code: `NEW_LISTING_WATCH_WINDOW_MS` and candidate filter in `src/engine/bybitStrategies.ts`.
- [x] **Requires trading status and ticker presence**
  - Code: `inst.status === "Trading"` and `tickerMap[inst.symbol]`.
- [x] **First-hour turnover filter (`turnover_1h > $1M`)**
  - Code: `NEW_LISTING_TURNOVER_MIN = 1_000_000`.
- [x] **Signal 1 (Red4h+HiVol): `ret_4h < 0` + turnover condition**
  - Code: Signal 1 condition in `src/engine/bybitStrategies.ts`.
- [x] **Signal 2 (S7 PumpDump): `max_pump_4h > 15%` and `ret_8h < 0`**
  - Code: `NEW_LISTING_SIGNAL2_PUMP_THRESHOLD = 0.15` and S7 condition block.
- [x] **Avoidance filter: `ret_4h > 10%`**
  - Code: `NEW_LISTING_AVOID_RET4H_THRESHOLD = 0.10`.
- [x] **Avoidance filter: extreme pump > 50%**
  - Code: `NEW_LISTING_AVOID_MAX_PUMP_THRESHOLD = 0.50` using `maxPump4h/maxPump8h`.
- [x] **Avoidance filter: shorts-heavy + rising-price squeeze (`ls_4h < 0.8` and `ret_4h > 0`)**
  - Code: `isShortsHeavyAndPriceRising`.

## 2) Timing and Entry Rules

- [x] **Signal 1 entry constrained to 4h checkpoint**
  - Code: `isWithinCheckpointWindow(hoursSince, 4)` with `NEW_LISTING_CHECKPOINT_TOLERANCE_MINUTES = 10`.
- [x] **Signal 2 entry constrained to 8h checkpoint**
  - Code: `isWithinCheckpointWindow(hoursSince, 8)` in S7 branch.
- [x] **Scale-in leg-2 decision constrained to 8h checkpoint**
  - Code: `isWithinCheckpointWindow(hoursSince, 8)` in leg-2 branch.
- [x] **Decision uses checkpoint close series (`ret_4h`, `ret_8h`)**
  - Code: `closeByHour(...)`, `pct(...)`, `ret4h`, `ret8h`.
- [x] **Entry alerts/records use checkpoint price reference**
  - Code: `checkpointPrice4h` / `checkpointPrice8h` used on READY entry phases.

## 3) Position Logic and Deduplication

- [x] **Signal priority / dedup (Signal 1 first, no double-open with S7)**
  - Code: internal position mode guards (`SIGNAL1_*` and `SIGNAL2_OPEN`).
- [x] **SI-C sizing implemented (`$5K + $7K` conditional add)**
  - Code: `NEW_LISTING_SIGNAL1_NOTIONAL`, `NEW_LISTING_SIGNAL1_ADD_NOTIONAL`.
- [x] **S7 uses one-shot size (`$12K`)**
  - Code: `NEW_LISTING_SIGNAL2_NOTIONAL`.
- [x] **2x leverage modeled in setup payload**
  - Code: `NEW_LISTING_LEVERAGE = 2`.
- [~] **Execution confirmation loop separated from screening**
  - Current: screener still mutates position modes directly.
  - Code: `position.mode = ...` inside `screenNewListings`.
  - Note: explicit marker helpers were added (`markListingLeg1Filled`, `markListingLeg2Filled`, `markListingS7Filled`) for future execution-layer integration.

## 4) Exit and Lifecycle

- [x] **14-day max hold implemented**
  - Code: `NEW_LISTING_MAX_HOLD_MS` and hold-time check.
- [x] **Explicit close-ready phase emitted**
  - Code: new phase `READY_CLOSE` returned before transition to `CLOSED`.
- [x] **Closed state persisted and pruned**
  - Code: `listingPositions` with `CLOSED` mode and pruning in `getStrategyTrackerSnapshot`.
- [x] **Restart-safe tracker persistence**
  - Code: `getStrategyTrackerSnapshot` + hydrate/save path via orchestrator + store.

## 5) Telegram Alerting

- [x] **Entry timing alerts exist for short entries**
  - Code: `formatReadySetupMessage` in `src/index.ts` with action `SELL / OPEN SHORT` (or leg2 add).
- [x] **Exit timing alerts exist for closing shorts**
  - Code: `formatCloseSetupMessage` in `src/index.ts` for `READY_CLOSE`, action `BUY / CLOSE SHORT`.
- [x] **Alert text includes PT timestamps**
  - Code: `formatPacificDateTime(...)` used in entry and exit alerts.
- [x] **Listing checkpoint/exit schedule shown when payload fields are present**
  - Code: `formatListingCheckpoint`, `formatListingExitTime`.

## 6) Strategy Doc Items Not Yet Automated in Runner

- [ ] **Phased capital deployment by account allocation buckets (Phase 1–4)**
  - Strategy sizing phases are documented but not dynamically enforced from account equity.
- [ ] **Live order execution and fill-confirmed state transitions**
  - Current runner is signal/setup generation + notifications, not exchange order placement.
- [ ] **Fee/funding/slippage accounting in live loop**
  - Backtest assumptions documented; live runner does not compute realized PnL components.

## 7) Validation of Other LLM Findings

- [x] **“Entries can happen at random times inside windows”**
  - Valid previously. Now fixed with explicit checkpoint window gating.
- [~] **“Screening and execution are mixed”**
  - Still true in current architecture; mitigated but not fully separated.
- [x] **“markListingEntered is wrong for two-signal flow”**
  - Valid previously. Explicit leg-specific marker helpers added.
- [x] **“Need explicit close instruction”**
  - Addressed with `READY_CLOSE` phase and Telegram exit alert.
- [x] **“Need Telegram alerts for buy/sell timing”**
  - Addressed with entry (`SELL / OPEN SHORT`) and exit (`BUY / CLOSE SHORT`) alerts.

## 8) Practical Interpretation

The implemented strategy now aligns with the core signal definitions, avoidance filters, checkpoint timing, scale-in logic, and 14-day exits from the strategy document. Remaining gaps are mostly around trading infrastructure (execution, portfolio-phase sizing, and realized PnL accounting), not the signal-generation math itself.
