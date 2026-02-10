# Major Refactor Delivery

Date: February 10, 2026

## Outcome

Project was split into two production-oriented apps with a database-first architecture:

- `apps/runner` (execution + ingestion)
- `apps/web` (read-only presentation)
- `database/` (schema + policies + seed)

## What Was Implemented

1. 24/7 runner loop
- Interval-based scan execution
- Strategy plugins run concurrently per cycle
- DB persistence for scanner runs, signals, signal events, market state, and engine status

2. Swappable strategy framework
- Plugin interface with exchange scoping
- DB-controlled enable/disable via `strategy_configs`
- Supports both suite-level and variant-level toggles

3. Exchange support model
- Exchange ID scaffold exists (`bybit`, `binance`, `okx`)
- Bybit adapter implemented now
- Dashboard has quick exchange filter

4. Web app re-platforming
- Frontend no longer depends on local browser runtime state for trading data
- Pulls all runtime information from Supabase tables

5. Telegram integration
- Ready-signal push alerts
- Bot command polling with operational commands

6. Database package
- SQL migration files
- RLS policies for public read-only dashboard access
- Seed strategy configuration rows

7. 24/7 deployment templates
- PM2 ecosystem config
- systemd service template

## Current Boundaries

- Bybit strategy logic currently reflects code implementation in runner plugins.
- Locked strategy document (`bybit_new_listing_short_strategy_FINAL.md`) was not modified.
- Multi-account support is intentionally deferred.

## Immediate Next Build Focus (when ready)

1. Replace/augment current new-listing plugin with exact locked-strategy parity implementation.
2. Add additional exchange adapters and plugins as needed.
3. Add deterministic unit tests for strategy decisions and state transitions.
