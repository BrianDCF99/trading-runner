# Operations Runbook

Date: February 10, 2026

## 1. Architecture

- `apps/runner`: 24/7 strategy service (market scans, signal generation, DB writes, Telegram alerts)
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
4. `database/supabase/scripts/seed.sql`

If policies were already applied before this update, run:

1. `database/supabase/migrations/003_harden_read_policies_authenticated.sql`

## 4. Environment Setup

Runner:

```bash
cp apps/runner/.env.example apps/runner/.env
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
cp apps/web/.env.example apps/web/.env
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

Examples:

Disable funding strategy:

```sql
update public.strategy_configs
set enabled = false
where strategy_id = 'bybit:funding-short:v1';
```

Disable only RED new-listing variant:

```sql
update public.strategy_configs
set enabled = false
where strategy_id = 'bybit:new-listing:red_12h:v1';
```

Enable whole new-listing suite (global):

```sql
update public.strategy_configs
set enabled = true
where strategy_id = 'bybit:new-listing-suite:v1';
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

## 12. Manual Tasks Still Required

- Create Supabase project and run SQL migrations.
- Create at least one Supabase Auth user for dashboard login.
- Provide real `.env` values.
- Deploy runner service to server/VPS.
- Deploy web app static bundle to hosting platform.
