insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values
  ('bybit:funding-short:v1', 'bybit', 'Funding Short', true, '{}'::jsonb),
  ('bybit:new-listing-suite:v1', 'bybit', 'New Listing Suite', true, '{}'::jsonb),
  ('bybit:new-listing:ls25_8h:v1', 'bybit', 'New Listing LS25', true, '{}'::jsonb),
  ('bybit:new-listing:red_12h:v1', 'bybit', 'New Listing RED', true, '{}'::jsonb),
  ('bybit:new-listing:green_24h:v1', 'bybit', 'New Listing GREEN', true, '{}'::jsonb),
  ('binance:placeholder:v1', 'binance', 'Placeholder', false, '{}'::jsonb),
  ('okx:placeholder:v1', 'okx', 'Placeholder', false, '{}'::jsonb)
on conflict (strategy_id) do update
set
  exchange = excluded.exchange,
  strategy_name = excluded.strategy_name,
  enabled = excluded.enabled,
  settings = excluded.settings;
