create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.strategy_configs (
  strategy_id text primary key,
  exchange text not null,
  strategy_name text not null,
  enabled boolean not null default true,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.scanner_runs (
  id uuid primary key default gen_random_uuid(),
  exchange text not null,
  runner_name text not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  duration_ms integer,
  status text not null,
  error text,
  signal_count integer not null default 0,
  ready_count integer not null default 0,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.signals (
  id uuid primary key default gen_random_uuid(),
  signal_key text not null unique,
  exchange text not null,
  strategy_id text not null,
  strategy_name text not null,
  symbol text not null,
  direction text not null,
  phase text not null,
  score numeric(10,2) not null default 0,
  is_ready boolean not null default false,
  active boolean not null default true,
  payload jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.signal_events (
  id uuid primary key default gen_random_uuid(),
  exchange text not null,
  signal_key text not null,
  strategy_id text not null,
  event_type text not null,
  message text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.market_state (
  exchange text not null,
  symbol text not null,
  price numeric(28,10) not null default 0,
  change_24h numeric(16,6) not null default 0,
  funding_rate numeric(16,8) not null default 0,
  next_funding_time bigint not null default 0,
  open_interest numeric(28,10) not null default 0,
  volume_24h numeric(28,10) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (exchange, symbol)
);

create table if not exists public.engine_status (
  exchange text primary key,
  runner_name text not null,
  status text not null,
  last_error text,
  last_heartbeat timestamptz,
  meta jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_scanner_runs_exchange_started
  on public.scanner_runs (exchange, started_at desc);

create index if not exists idx_signals_exchange_active
  on public.signals (exchange, active, is_ready);

create index if not exists idx_signals_symbol
  on public.signals (symbol);

create index if not exists idx_signal_events_created
  on public.signal_events (created_at desc);

create trigger trg_strategy_configs_updated_at
before update on public.strategy_configs
for each row execute function public.set_updated_at();

create trigger trg_signals_updated_at
before update on public.signals
for each row execute function public.set_updated_at();

create trigger trg_market_state_updated_at
before update on public.market_state
for each row execute function public.set_updated_at();

create trigger trg_engine_status_updated_at
before update on public.engine_status
for each row execute function public.set_updated_at();
