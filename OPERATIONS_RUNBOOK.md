# Operations Runbook

Date: February 10, 2026

## 1. Architecture

- `apps/runner`: 24/7 strategy service (market scans, setup generation, DB writes, Telegram alerts)
- `apps/web`: read-only dashboard that queries DB
- `database/supabase`: SQL schema + RLS + seed data

## 2. Prerequisites

- Node.js 20+
- npm 10+
- Supabase project

## 3. Database Bootstrap (Supabase)

Run in SQL editor, in order:

1. `database/supabase/migrations/001_init.sql`
2. `database/supabase/migrations/002_policies.sql`
3. `database/supabase/migrations/003_harden_read_policies_authenticated.sql`
4. `database/supabase/migrations/004_strategy_trackers.sql`
5. `database/supabase/migrations/005_set_pacific_timezone.sql`
6. `database/supabase/migrations/006_setup_execution_decisions.sql`
7. `database/supabase/migrations/007_current_setup_stages_view.sql`
8. `database/supabase/migrations/008_new_listing_only_scope.sql`
9. `database/supabase/scripts/seed.sql`

Timezone note: migration `005_set_pacific_timezone.sql` normalizes DB/session timezone to `America/Los_Angeles` (PT).

If policies were already applied before this update, run:

1. `database/supabase/migrations/003_harden_read_policies_authenticated.sql`
2. `database/supabase/migrations/004_strategy_trackers.sql`
3. `database/supabase/migrations/005_set_pacific_timezone.sql`
4. `database/supabase/migrations/006_setup_execution_decisions.sql`
5. `database/supabase/migrations/007_current_setup_stages_view.sql`
6. `database/supabase/migrations/008_new_listing_only_scope.sql`

## 4. Environment Setup

Runner:

```bash
cp .env.example .env
```

Required runner vars:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Optional runner vars:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `TELEGRAM_ENABLE_POLLING`

Web:

```bash
cp ../trading-web/.env.example ../trading-web/.env
```

Required web vars:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

## 5. Create Web Login User

1. Open Supabase dashboard.
2. Go to `Authentication -> Users`.
3. Create an email/password user.
4. Use that credential in the web login screen.

## 6. Local Development

Terminal 1:

```bash
npm run dev:runner
```

Terminal 2:

```bash
npm run dev:web
```

## 7. Production Build

```bash
npm run build
```

## 8. 24/7 Runner Deployment

Use one:

- PM2 template: `apps/runner/deploy/pm2.ecosystem.config.cjs`
- systemd template: `apps/runner/deploy/trading-runner.service`

Both templates are documented in `apps/runner/deploy/README.md`.

## 9. Strategy Toggles

Toggles are controlled by `strategy_configs.enabled`.

Current default scope (Bybit):

- `bybit:new-listing-suite:v2` enabled
- `bybit:new-listing:red4h-hivol:v2` enabled
- `bybit:new-listing:s7-pumpdump:v2` enabled
- Other Bybit strategy IDs disabled

Examples:

Disable funding strategy:

```sql
update public.strategy_configs
set enabled = false
where strategy_id in ('bybit:funding-suite:v7', 'bybit:funding:rule-i:v7');
```

Disable only RED new-listing variant:

```sql
update public.strategy_configs
set enabled = false
where strategy_id = 'bybit:new-listing:red4h-hivol:v2';
```

Enable whole new-listing suite (global):

```sql
update public.strategy_configs
set enabled = true
where strategy_id = 'bybit:new-listing-suite:v2';
```

Enable funding later (expansion):

```sql
insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values ('bybit:funding-suite:v7', 'bybit', 'Funding Suite v7', true, '{}'::jsonb)
on conflict (strategy_id) do update
set enabled = true, updated_at = now();

insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values ('bybit:funding:rule-i:v7', 'bybit', 'Funding Rule I v7', true, '{}'::jsonb)
on conflict (strategy_id) do update
set enabled = true, updated_at = now();
```

Variant-level disables take precedence over suite-level enable in runner filtering.

## 10. Running Multiple Exchanges Concurrently

The current exchange adapter implementation is Bybit-only, but the runner is structured for multi-exchange expansion.

To run multiple exchanges later:

1. Add adapter + plugins for target exchange.
2. Start one runner process per exchange with:
- unique `RUNNER_NAME`
- specific `RUNNER_EXCHANGE`

## 11. Telegram Bot Commands

When Telegram polling is enabled:

- `/ping`
- `/status`
- `/ready`
- `/scan`
- `/refresh` (re-send pending entry prompts still `READY` and still within entry window)

## 12. Manual Tasks Still Required

- Create Supabase project and run SQL migrations.
- Create at least one Supabase Auth user for dashboard login.
- Provide real `.env` values.
- Deploy runner service to server/VPS.
- Deploy web app static bundle to hosting platform.

## 13. Stage Snapshot View

`current_setup_stages` gives one latest row per `ticker` and `exchange`.

- Includes active potential setups (excludes `SKIPPED`).
- Keeps `READY_CLOSE` setups for 24 hours after closure.
- Hides expired/non-potential rows.

```sql
select ticker, current_stage, stage_timestamp
from public.current_setup_stages
where exchange = 'bybit'
order by stage_timestamp desc;
```
