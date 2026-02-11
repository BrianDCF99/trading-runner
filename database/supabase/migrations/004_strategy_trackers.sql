create table if not exists public.strategy_trackers (
  exchange text not null,
  tracker_key text not null,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (exchange, tracker_key)
);

alter table public.strategy_trackers enable row level security;

drop trigger if exists trg_strategy_trackers_updated_at on public.strategy_trackers;
create trigger trg_strategy_trackers_updated_at
before update on public.strategy_trackers
for each row execute function public.set_updated_at();
