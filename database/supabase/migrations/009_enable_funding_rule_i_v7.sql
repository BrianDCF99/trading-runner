-- Re-enable Bybit Funding Rule I v7 alongside new-listing strategies.
-- Keeps old funding v1 disabled while allowing future expansion.

insert into public.strategy_configs (strategy_id, exchange, strategy_name, enabled, settings)
values
  ('bybit:funding-suite:v7', 'bybit', 'Funding Suite v7', true, '{}'::jsonb),
  ('bybit:funding:rule-i:v7', 'bybit', 'Funding Rule I v7', true, '{}'::jsonb)
on conflict (strategy_id) do update
set
  exchange = excluded.exchange,
  strategy_name = excluded.strategy_name,
  enabled = excluded.enabled,
  settings = excluded.settings,
  updated_at = now();

update public.strategy_configs
set enabled = true,
    updated_at = now()
where strategy_id in ('bybit:funding-suite:v7', 'bybit:funding:rule-i:v7');

update public.strategy_configs
set enabled = false,
    updated_at = now()
where strategy_id = 'bybit:funding-short:v1';
