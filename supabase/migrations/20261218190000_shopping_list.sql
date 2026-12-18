-- Shared shopping list: households, members, items and a full history of every change.
--
-- Design notes
-- * "Households" are groups of people who share data. Future apps can reuse them.
-- * Nothing is ever hard-deleted by the app. Removing an item sets status = 'removed',
--   and every add / buy / remove / restore / edit is written to shopping_item_events.
-- * Row level security means a signed-in person only ever sees their own household's data.
-- * Accounts are created by the owner in the Supabase dashboard (public sign-up is off).
--   A person joins a household by having a matching row in household_invites.

-- Helper functions live in a schema that the public API does not expose.
create schema if not exists private;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

create table public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 1 and 100),
  created_at  timestamptz not null default now()
);
comment on table public.households is
  'A group of people who share data (e.g. Josh and Ruth''s home). Reusable by other apps.';

create table public.household_members (
  household_id  uuid not null references public.households (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          text not null default 'member' check (role in ('owner', 'member')),
  display_name  text check (length(display_name) <= 50),
  joined_at     timestamptz not null default now(),
  primary key (household_id, user_id)
);
create index household_members_user_idx on public.household_members (user_id);
comment on table public.household_members is 'Who belongs to which household.';

create table public.household_invites (
  household_id  uuid not null references public.households (id) on delete cascade,
  email         text not null check (email = lower(trim(email)) and email like '%@%'),
  role          text not null default 'member' check (role in ('owner', 'member')),
  display_name  text check (length(display_name) <= 50),
  invited_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  primary key (household_id, email)
);
comment on table public.household_invites is
  'Email addresses allowed to join a household. Joining happens on first sign-in (accept_invites()).';

create table public.shopping_items (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  name          text not null check (length(trim(name)) between 1 and 200),
  quantity      text check (length(quantity) <= 50),
  note          text check (length(note) <= 500),
  category      text check (length(category) <= 50),
  status        text not null default 'needed' check (status in ('needed', 'bought', 'removed')),
  added_at      timestamptz not null default now(),
  added_by      uuid references auth.users (id) on delete set null,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references auth.users (id) on delete set null,
  bought_at     timestamptz,
  bought_by     uuid references auth.users (id) on delete set null
);
create index shopping_items_household_status_idx on public.shopping_items (household_id, status);
comment on table public.shopping_items is
  'One row per time an item goes on the list. status: needed (on the list), bought (ticked off), '
  'removed (deleted from the list). added_by / updated_by / bought_by are null when Claude made the change. '
  'To add an item: insert (household_id, name[, quantity, category]). To delete: set status = ''removed''. '
  'Never hard-delete rows: history depends on them.';

create table public.shopping_item_events (
  id            bigint generated always as identity primary key,
  item_id       uuid not null references public.shopping_items (id) on delete cascade,
  household_id  uuid not null references public.households (id) on delete cascade,
  action        text not null check (action in ('added', 'bought', 'removed', 'restored', 'edited')),
  item_name     text not null,
  quantity      text,
  category      text,
  actor         uuid references auth.users (id) on delete set null,
  at            timestamptz not null default now(),
  changes       jsonb
);
create index shopping_item_events_household_at_idx on public.shopping_item_events (household_id, at desc);
create index shopping_item_events_item_idx on public.shopping_item_events (item_id);
comment on table public.shopping_item_events is
  'Append-only history of every change to shopping_items, written automatically by a trigger. '
  'actor is null when Claude made the change. Purchases are rows with action = ''bought''.';

------------------------------------------------------------------------------
-- Membership helpers (security definer, so policies don't recurse)
------------------------------------------------------------------------------

create or replace function private.is_member(hid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = hid and m.user_id = (select auth.uid())
  );
$$;

create or replace function private.is_owner(hid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = hid and m.user_id = (select auth.uid()) and m.role = 'owner'
  );
$$;

grant usage on schema private to authenticated;
revoke all on function private.is_member(uuid), private.is_owner(uuid) from public, anon;
grant execute on function private.is_member(uuid), private.is_owner(uuid) to authenticated;

-- Called by the app after sign-in: joins every household that has invited this email.
create or replace function public.accept_invites()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  uid   uuid := auth.uid();
  mail  text := lower(auth.jwt() ->> 'email');
  n     integer;
begin
  if uid is null or mail is null then
    return 0;
  end if;

  insert into public.household_members (household_id, user_id, role, display_name)
  select i.household_id, uid, i.role, i.display_name
  from public.household_invites i
  where i.email = mail and i.accepted_at is null
  on conflict (household_id, user_id) do nothing;
  get diagnostics n = row_count;

  update public.household_invites
  set accepted_at = now()
  where email = mail and accepted_at is null;

  return n;
end;
$$;
revoke all on function public.accept_invites() from public, anon;
grant execute on function public.accept_invites() to authenticated;

------------------------------------------------------------------------------
-- Item triggers: stamp who/when, protect fixed columns, write history
------------------------------------------------------------------------------

-- Accept a client-supplied time (for changes made offline) only if it's plausible.
create or replace function private.plausible_time(t timestamptz)
returns timestamptz
language sql immutable
as $$
  select case
    when t is null then now()
    when t > now() + interval '5 minutes' then now()
    when t < now() - interval '7 days' then now()
    else t
  end;
$$;

revoke all on function private.plausible_time(timestamptz) from public, anon;
grant execute on function private.plausible_time(timestamptz) to authenticated;

create or replace function private.shopping_items_before_write()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.added_by   := auth.uid();
    new.added_at   := private.plausible_time(new.added_at);
    new.updated_at := new.added_at;
    new.updated_by := auth.uid();
    new.name       := trim(new.name);
    if new.status = 'bought' then
      new.bought_at := private.plausible_time(new.bought_at);
      new.bought_by := auth.uid();
    else
      new.bought_at := null;
      new.bought_by := null;
    end if;
    return new;
  end if;

  -- UPDATE: these never change after creation
  new.id           := old.id;
  new.household_id := old.household_id;
  new.added_at     := old.added_at;
  new.added_by     := old.added_by;
  new.name         := trim(new.name);
  new.updated_by   := auth.uid();
  new.updated_at   := case when new.updated_at is distinct from old.updated_at
                           then private.plausible_time(new.updated_at) else now() end;

  if new.status = 'bought' and old.status is distinct from 'bought' then
    new.bought_at := case when new.bought_at is distinct from old.bought_at
                          then private.plausible_time(new.bought_at) else now() end;
    new.bought_by := auth.uid();
  elsif new.status <> 'bought' then
    new.bought_at := null;
    new.bought_by := null;
  else
    new.bought_at := old.bought_at;
    new.bought_by := old.bought_by;
  end if;

  return new;
end;
$$;

create trigger shopping_items_before_write
before insert or update on public.shopping_items
for each row execute function private.shopping_items_before_write();

create or replace function private.shopping_items_log()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  act   text;
  diff  jsonb := null;
  ts    timestamptz;
begin
  if tg_op = 'INSERT' then
    act := case when new.status = 'bought' then 'bought' else 'added' end;
    ts  := coalesce(new.bought_at, new.added_at);
  elsif new.status is distinct from old.status then
    act := case new.status
             when 'bought'  then 'bought'
             when 'removed' then 'removed'
             else 'restored'
           end;
    ts  := coalesce(new.bought_at, new.updated_at);
  else
    select jsonb_object_agg(k, jsonb_build_object('from', to_jsonb(old) -> k, 'to', to_jsonb(new) -> k))
    into diff
    from unnest(array['name', 'quantity', 'note', 'category']) as k
    where (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k);
    if diff is null then
      return null;  -- nothing meaningful changed
    end if;
    act := 'edited';
    ts  := new.updated_at;
  end if;

  insert into public.shopping_item_events
    (item_id, household_id, action, item_name, quantity, category, actor, at, changes)
  values
    (new.id, new.household_id, act, new.name, new.quantity, new.category, auth.uid(), ts, diff);
  return null;
end;
$$;

create trigger shopping_items_log
after insert or update on public.shopping_items
for each row execute function private.shopping_items_log();

------------------------------------------------------------------------------
-- Row level security
------------------------------------------------------------------------------

alter table public.households            enable row level security;
alter table public.household_members     enable row level security;
alter table public.household_invites     enable row level security;
alter table public.shopping_items        enable row level security;
alter table public.shopping_item_events  enable row level security;

-- The anonymous (signed-out) role gets nothing at all.
revoke all on public.households, public.household_members, public.household_invites,
              public.shopping_items, public.shopping_item_events from anon;
revoke all on public.households, public.household_members, public.household_invites,
              public.shopping_items, public.shopping_item_events from authenticated;

grant select                          on public.households           to authenticated;
grant update (name)                   on public.households           to authenticated;
grant select, delete                  on public.household_members    to authenticated;
grant update (display_name)           on public.household_members    to authenticated;
grant select, insert, delete          on public.household_invites    to authenticated;
grant select                          on public.shopping_items       to authenticated;
grant insert (id, household_id, name, quantity, note, category, status, added_at, bought_at)
                                      on public.shopping_items       to authenticated;
grant update (name, quantity, note, category, status, updated_at, bought_at)
                                      on public.shopping_items       to authenticated;
grant select                          on public.shopping_item_events to authenticated;

create policy "members read their household" on public.households
  for select to authenticated using ((select private.is_member(id)));
create policy "owners rename their household" on public.households
  for update to authenticated using ((select private.is_owner(id))) with check ((select private.is_owner(id)));

create policy "members see fellow members" on public.household_members
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members edit their own name" on public.household_members
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "owners remove other members" on public.household_members
  for delete to authenticated using ((select private.is_owner(household_id)) and user_id <> (select auth.uid()));

create policy "owners see invites" on public.household_invites
  for select to authenticated using ((select private.is_owner(household_id)));
create policy "owners create invites" on public.household_invites
  for insert to authenticated with check ((select private.is_owner(household_id)));
create policy "owners cancel invites" on public.household_invites
  for delete to authenticated using ((select private.is_owner(household_id)));

create policy "members read items" on public.shopping_items
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members add items" on public.shopping_items
  for insert to authenticated with check ((select private.is_member(household_id)));
create policy "members change items" on public.shopping_items
  for update to authenticated
  using ((select private.is_member(household_id)))
  with check ((select private.is_member(household_id)));

create policy "members read history" on public.shopping_item_events
  for select to authenticated using ((select private.is_member(household_id)));

------------------------------------------------------------------------------
-- A readable history view (for the app and for asking Claude questions)
------------------------------------------------------------------------------

create view public.shopping_history
with (security_invoker = true)
as
select
  e.at,
  e.action,
  e.item_name,
  e.quantity,
  e.category,
  coalesce(m.display_name, case when e.actor is null then 'Claude' else 'Someone' end) as who,
  e.household_id,
  e.item_id,
  e.changes,
  -- true for a tick that was reversed within 15 minutes (a mis-tap), so it wasn't really bought
  (e.action = 'bought' and exists (
     select 1 from public.shopping_item_events r
     where r.item_id = e.item_id and r.action = 'restored'
       and r.at >= e.at and r.at < e.at + interval '15 minutes'
  )) as undone
from public.shopping_item_events e
left join public.household_members m
  on m.household_id = e.household_id and m.user_id = e.actor;

revoke all on public.shopping_history from anon;
grant select on public.shopping_history to authenticated;
comment on view public.shopping_history is
  'Every change to the shopping list with the person''s name. Real purchases: where action = ''bought'' and not undone.';

------------------------------------------------------------------------------
-- Live updates
------------------------------------------------------------------------------

alter publication supabase_realtime add table public.shopping_items;
