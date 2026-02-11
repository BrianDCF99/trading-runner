# Runner Terminology and Definitions

This glossary defines the terms used across `trading-runner`, the database schema, and the dashboard.

## 1) Core Runner Terms

| Term | Definition |
|---|---|
| Runner | The long-running service process that scans markets, evaluates strategies, writes to DB, and sends Telegram updates. |
| Scan cycle | One full execution loop: fetch market data, run plugins, persist results, emit ready notifications. |
| Trigger | Why a cycle started: `startup`, `interval`, or `manual`. |
| Orchestrator | The component that coordinates one cycle end-to-end (`src/engine/orchestrator.ts`). |
| Plugin | A strategy adapter that returns normalized setup objects for a specific exchange. |
| Strategy | A concrete trading logic implementation (for example Funding Rule I v7, new listing variant). |
| Strategy suite | A plugin that can expose multiple strategy IDs under one parent plugin ID. |

## 2) Setup Terms (Current Naming)

| Term | Definition |
|---|---|
| Setup | A tracked opportunity candidate produced by strategy logic. |
| Normalized setup | Standardized setup shape used by orchestrator and storage (`NormalizedSetup`). |
| Setup key | Unique identifier for one setup instance (`key` in code, `signal_key` in DB). |
| Setup phase | State label describing where the setup is in its lifecycle. |
| Ready setup | A setup with `isReady = true`; eligible for "READY" Telegram alerts and `/ready` output. |
| Active setup | A setup row currently marked `active = true` in DB. |
| Stale setup | A previously active setup not seen in current cycle; it is deactivated. |
| Setup event | Lifecycle event row written to event log (`NEW`, `PHASE_CHANGE`, `READY`). |
| Setup count | Number of setups produced in a cycle (`setupCount`). |
| Ready setup count | Number of setups with `isReady = true` in a cycle (`readySetupCount`). |

## 3) Legacy Naming (Still Present in DB Schema)

The code now uses "setup" terminology, but DB table and column names remain on legacy "signal" names for compatibility.

| Legacy DB Name | Current Meaning |
|---|---|
| `signals` table | Current setup state table |
| `signal_events` table | Setup event log table |
| `signal_key` | Setup key |
| `signal_count` | Setup count per run |
| `ready_count` | Ready setup count per run |

## 4) Strategy State and Memory Terms

| Term | Definition |
|---|---|
| Strategy tracker | Persisted JSON state used to restore in-progress strategy memory after restart. |
| Funding tracker | Per-symbol memory for funding Rule I phases, normalization events, and hold lifecycle timing. |
| Listing position tracker | Per-symbol memory for listing strategy legs and hold state. |
| Hydration | Loading persisted tracker JSON from DB into in-memory maps on startup. |
| Snapshot | Persisting current in-memory tracker state back to DB at cycle end. |

## 5) Funding Strategy Terms (Rule I v7)

| Term | Definition |
|---|---|
| `WATCHING` | Monitoring funding for an extreme episode and waiting for normalization event. |
| `READY` | Normalization event matched Rule I checks and entry is ready now. |
| `HOLDING` | Entry window elapsed and funding short is assumed to be in hold state. |
| `READY_CLOSE` | Fixed hold duration completed; close should be executed now. |
| `CLOSED` | Close window elapsed and lifecycle is finished. |
| `SKIPPED` | Normalization happened but Rule I checks failed; no trade. |
| `pump_before_extreme` | Max price run-up from episode start to extreme point; must stay below 3%. |
| `prev_signal_gap` | Time since previous normalization signal for same token; must be below 4h. |

## 6) New Listing Strategy Terms

| Term | Definition |
|---|---|
| `RED4H_HIVOL` | New listing strategy variant using 4h red condition with high early turnover filter. |
| `S7_PUMPDUMP` | New listing strategy variant based on pump then dump behavior at defined window. |
| `READY_LEG1` | First entry leg is ready. |
| `HOLDING_LEG1` | First leg is open and being held. |
| `READY_LEG2` | Add-on leg is ready based on follow-up condition. |
| `HOLDING_LEG1_LEG2` | Both first and second legs are open and being held. |
| `READY_S7` | S7 entry condition met and ready. |
| `READY_CLOSE` | Exit condition met (14-day max hold reached), close position now. |
| `HOLDING_S7` | S7 position is open and being held. |
| `SKIPPED` | Listing candidate evaluated but not actionable under rules. |

## 7) Operational and Database Terms

| Term | Definition |
|---|---|
| `scanner_runs` | Run history table: timing, status, and setup counts per cycle. |
| `engine_status` | Latest heartbeat/status row for runner health and last error state. |
| `market_state` | Latest market snapshot per symbol (price, funding, OI, volume). |
| `strategy_configs` | Runtime strategy enable/disable table. |
| RLS | Row Level Security policy enforcement on Supabase tables. |
| Service role key | Supabase key used by runner for privileged DB writes. |

## 8) Telegram and Dashboard Terms

| Term | Definition |
|---|---|
| Ready notification | Telegram message sent when setup is newly ready or becomes ready. |
| `/status` | Telegram command showing runner state, last run timing, and setup counts. |
| `/ready` | Telegram command listing top ready setups. |
| `/scan` | Telegram command forcing immediate manual cycle. |
| Setups tracked | Dashboard card showing active setup count. |
| Setups ready | Dashboard card showing ready setup count. |
| Setups monitoring | Dashboard card showing tracked minus ready setups. |

## 9) Time and Timezone Terms

| Term | Definition |
|---|---|
| PT / Pacific Time | Canonical display timezone for runner logs and dashboard timestamps. |
| `America/Los_Angeles` | IANA timezone used for Pacific normalization in DB/session defaults. |
| Heartbeat time | Latest engine status timestamp from last successful status upsert. |

## 10) Naming Rules to Keep Consistent

1. Use "setup" for code-level naming in runner and web.
2. Keep existing DB schema names (`signals`, `signal_events`, `signal_key`, `signal_count`) unless a formal migration is planned.
3. Use "Signal 1 / Signal 2" only when referencing the strategy specification terms, not generic runner objects.
4. Keep user-facing wording consistent: "Setups tracked", "Setups ready", "Ready setups".
