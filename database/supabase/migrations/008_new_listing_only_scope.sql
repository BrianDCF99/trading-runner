-- Lock Bybit runtime scope to Portfolio B v2 new-listing strategies only.
-- Expansion remains possible by inserting/enabling more strategy_ids later.

insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values
  ('bybit:new-listing-suite:v2', 'bybit', 'New Listing Suite v2', true, '{}'::jsonb),
  ('bybit:new-listing:red4h-hivol:v2', 'bybit', 'New Listing Red4h+HiVol', true, '{}'::jsonb),
  ('bybit:new-listing:s7-pumpdump:v2', 'bybit', 'New Listing S7 PumpDump', true, '{}'::jsonb)
on conflict (strategy_id) do update
set
  exchange = excluded.exchange,
  strategy_name = excluded.strategy_name,
  enabled = excluded.enabled,
  settings = excluded.settings,
  updated_at = now();

update public.strategy_configs
set enabled = false,
    updated_at = now()
where exchange = 'bybit'
  and strategy_id not in (
    'bybit:new-listing-suite:v2',
    'bybit:new-listing:red4h-hivol:v2',
    'bybit:new-listing:s7-pumpdump:v2'
  );

-- Remove non-new-listing historical rows so DB views/history align with this scope.
delete from public.signal_events
where exchange = 'bybit'
  and strategy_id not in (
    'bybit:new-listing:red4h-hivol:v2',
    'bybit:new-listing:s7-pumpdump:v2'
  );

delete from public.setup_execution_decisions
where exchange = 'bybit'
  and strategy_id not in (
    'bybit:new-listing:red4h-hivol:v2',
    'bybit:new-listing:s7-pumpdump:v2'
  );

update public.signals
set active = false,
    updated_at = now()
where exchange = 'bybit'
  and strategy_id not in (
    'bybit:new-listing:red4h-hivol:v2',
    'bybit:new-listing:s7-pumpdump:v2'
  );
