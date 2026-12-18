-- Fixes from Supabase's security advisor.

-- Pin the search path of the timestamp helper (lint 0011).
alter function private.plausible_time(timestamptz) set search_path = '';

-- rls_auto_enable() comes from the "enable RLS on new tables automatically" project setting.
-- It runs as an event trigger, so nobody needs to call it directly through the API.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end;
$$;
