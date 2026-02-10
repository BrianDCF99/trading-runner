alter table public.strategy_configs enable row level security;
alter table public.scanner_runs enable row level security;
alter table public.signals enable row level security;
alter table public.signal_events enable row level security;
alter table public.market_state enable row level security;
alter table public.engine_status enable row level security;

-- Authenticated read-only policies for dashboard users.
drop policy if exists strategy_configs_read_all on public.strategy_configs;
create policy strategy_configs_read_all
on public.strategy_configs
for select
to authenticated
using (true);

drop policy if exists scanner_runs_read_all on public.scanner_runs;
create policy scanner_runs_read_all
on public.scanner_runs
for select
to authenticated
using (true);

drop policy if exists signals_read_all on public.signals;
create policy signals_read_all
on public.signals
for select
to authenticated
using (true);

drop policy if exists signal_events_read_all on public.signal_events;
create policy signal_events_read_all
on public.signal_events
for select
to authenticated
using (true);

drop policy if exists market_state_read_all on public.market_state;
create policy market_state_read_all
on public.market_state
for select
to authenticated
using (true);

drop policy if exists engine_status_read_all on public.engine_status;
create policy engine_status_read_all
on public.engine_status
for select
to authenticated
using (true);

-- No insert/update/delete policies for anon or authenticated users.
-- Service-role key (runner) bypasses RLS and can write.
