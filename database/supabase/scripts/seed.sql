insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values
  ('bybit:new-listing-suite:v2', 'bybit', 'New Listing Suite v2', true, '{}'::jsonb),
  ('bybit:new-listing:red4h-hivol:v2', 'bybit', 'New Listing Red4h+HiVol', true, '{}'::jsonb),
  ('bybit:new-listing:s7-pumpdump:v2', 'bybit', 'New Listing S7 PumpDump', true, '{}'::jsonb),
  ('bybit:funding-suite:v7', 'bybit', 'Funding Suite v7', true, '{}'::jsonb),
  ('bybit:funding:rule-i:v7', 'bybit', 'Funding Rule I v7', true, '{}'::jsonb),
  ('binance:placeholder:v1', 'binance', 'Placeholder', false, '{}'::jsonb),
  ('okx:placeholder:v1', 'okx', 'Placeholder', false, '{}'::jsonb)
on conflict (strategy_id) do update
set
  exchange = excluded.exchange,
  strategy_name = excluded.strategy_name,
  enabled = excluded.enabled,
  settings = excluded.settings;
