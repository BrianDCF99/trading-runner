do $$
declare
  role_name text;
begin
  begin
    execute format('alter database %I set timezone to %L', current_database(), 'America/Los_Angeles');
  exception
    when others then
      raise notice 'Unable to set database timezone: %', sqlerrm;
  end;

  foreach role_name in array array['anon', 'authenticated', 'service_role', 'authenticator', 'postgres']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      begin
        execute format('alter role %I set timezone to %L', role_name, 'America/Los_Angeles');
      exception
        when others then
          raise notice 'Unable to set timezone for role %: %', role_name, sqlerrm;
      end;
    end if;
  end loop;
end
$$;
