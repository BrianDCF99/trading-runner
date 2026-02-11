drop view if exists public.current_setup_stages;

create view public.current_setup_stages
with (security_invoker = true)
as
with candidate_setups as (
  select
    s.exchange,
    s.symbol as ticker,
    s.phase as current_stage,
    s.updated_at as stage_timestamp,
    s.signal_key,
    s.strategy_id,
    s.is_ready,
    s.active
  from public.signals s
  where
    (
      s.active = true
      and s.phase <> 'SKIPPED'
    )
    or (
      s.phase = 'READY_CLOSE'
      and s.updated_at >= now() - interval '24 hours'
    )
),
ranked as (
  select
    c.exchange,
    c.ticker,
    c.current_stage,
    c.stage_timestamp,
    c.signal_key,
    c.strategy_id,
    row_number() over (
      partition by c.exchange, c.ticker
      order by
        case when c.active then 0 else 1 end,
        case when c.is_ready then 0 else 1 end,
        c.stage_timestamp desc,
        c.signal_key asc
    ) as row_number_for_ticker
  from candidate_setups c
)
select
  exchange,
  ticker,
  current_stage,
  stage_timestamp,
  signal_key,
  strategy_id
from ranked
where row_number_for_ticker = 1
order by stage_timestamp desc, ticker asc;

grant select on public.current_setup_stages to authenticated;
