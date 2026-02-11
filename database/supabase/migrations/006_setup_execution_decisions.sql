create table if not exists public.setup_execution_decisions (
  id uuid primary key default gen_random_uuid(),
  exchange text not null,
  setup_key text not null,
  strategy_id text not null,
  symbol text not null,
  phase text not null,
  runner_name text not null,
  decision text not null check (decision in ('filled', 'not_filled')),
  decision_source text not null check (decision_source in ('default_no_reply', 'telegram_button')),
  decision_reason text,
  telegram_chat_id text,
  telegram_message_id bigint,
  telegram_user_id bigint,
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_setup_execution_decisions_exchange_decision
  on public.setup_execution_decisions (exchange, decision);

create index if not exists idx_setup_execution_decisions_setup_key
  on public.setup_execution_decisions (setup_key);

create index if not exists idx_setup_execution_decisions_created_at
  on public.setup_execution_decisions (created_at desc);

alter table public.setup_execution_decisions enable row level security;

drop policy if exists setup_execution_decisions_read_all on public.setup_execution_decisions;
create policy setup_execution_decisions_read_all
on public.setup_execution_decisions
for select
to authenticated
using (true);

drop trigger if exists trg_setup_execution_decisions_updated_at on public.setup_execution_decisions;
create trigger trg_setup_execution_decisions_updated_at
before update on public.setup_execution_decisions
for each row execute function public.set_updated_at();
