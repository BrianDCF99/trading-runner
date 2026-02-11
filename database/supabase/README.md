# Supabase Setup Guide

## 1. Create Project

1. Create a Supabase project.
2. Open SQL Editor.

## 2. Apply SQL Files

Run in order:

1. `database/supabase/migrations/001_init.sql`
2. `database/supabase/migrations/002_policies.sql`
3. `database/supabase/migrations/003_harden_read_policies_authenticated.sql`
4. `database/supabase/migrations/004_strategy_trackers.sql`
5. `database/supabase/migrations/005_set_pacific_timezone.sql`
6. `database/supabase/migrations/006_setup_execution_decisions.sql`
7. `database/supabase/scripts/seed.sql`

Migration `005_set_pacific_timezone.sql` sets database/session timezone defaults to `America/Los_Angeles` (PT).

If you already ran `002_policies.sql` before this update, run only:

1. `database/supabase/migrations/003_harden_read_policies_authenticated.sql`
2. `database/supabase/migrations/004_strategy_trackers.sql`
3. `database/supabase/migrations/005_set_pacific_timezone.sql`
4. `database/supabase/migrations/006_setup_execution_decisions.sql`

## 3. Collect Keys

From Supabase project settings:

- `Project URL`
- `anon public key`
- `service_role key` (runner only, never expose in browser)

## 4. Configure Apps

### Runner

Copy:

```bash
cp .env.example .env
```

Set:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- Optional Telegram bot values

### Web

Copy:

```bash
cp ../trading-web/.env.example ../trading-web/.env
```

Set:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

## 5. Create Dashboard Login User

The web app now requires Supabase Auth login before showing any dashboard data.

1. In Supabase dashboard, go to `Authentication -> Users`.
2. Click `Add user`.
3. Create an email/password user.
4. Use that email/password to sign in on the web app.

## 6. Verify

1. Start runner:

```bash
npm run dev:runner
```

2. Confirm rows appear in `scanner_runs`, `signals`, `market_state`, `engine_status`.

3. Start web:

```bash
npm run dev:web
```

4. Confirm dashboard shows live DB data.

## 7. Production 24/7

Use a process manager on your server/VPS:

- `pm2`
- `systemd`
- Docker container with restart policy

Minimum:

- restart on crash
- logs persisted
- runner health check (engine_status heartbeat)

## 8. Strategy Toggles

Strategy enable/disable is controlled in `strategy_configs`.

Examples:

```sql
update public.strategy_configs set enabled = false where strategy_id = 'bybit:funding:rule-i:v7';
update public.strategy_configs set enabled = false where strategy_id = 'bybit:new-listing:red4h-hivol:v2';
update public.strategy_configs set enabled = false where strategy_id = 'bybit:new-listing:s7-pumpdump:v2';
```

The runner supports both suite-level and variant-level toggles.

## 9. Security

- Never put service-role key in the web app.
- Keep runner `.env` on server only.
- Rotate keys if leaked.
