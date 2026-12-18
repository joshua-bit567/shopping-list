-- Food at home: what people have told Claude, plus an estimate from buying rhythm.
-- Nobody has to log what gets eaten: anything not confirmed is assumed used up once its
-- usual gap between purchases has passed.

-- Same key for "Bananas", "banana " and "BANANA"
create or replace function private.item_key(name text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select regexp_replace(regexp_replace(lower(trim(name)), '\s+', ' ', 'g'), '(es|s)$', '');
$$;
grant execute on function private.item_key(text) to authenticated;

create table public.pantry_items (
  household_id  uuid not null references public.households (id) on delete cascade,
  name          text not null check (length(trim(name)) between 1 and 200),
  item_key      text generated always as (private.item_key(name)) stored,
  category      text check (length(category) <= 50),
  status        text not null check (status in ('have', 'low', 'out')),
  quantity      text check (length(quantity) <= 50),
  note          text check (length(note) <= 500),
  source        text not null default 'claude' check (source in ('claude', 'photo', 'app')),
  updated_at    timestamptz not null default now(),
  updated_by    uuid references auth.users (id) on delete set null default auth.uid(),
  primary key (household_id, item_key)
);
comment on table public.pantry_items is
  'What people have said is at home. status: have, low or out. One row per item (item_key is derived from name). '
  'Upsert on (household_id, item_key) with updated_at = now() whenever someone says what they have or have run out of, '
  'or after reading a fridge/cupboard photo (source = photo). Purchases do not need rows here: they are counted automatically.';

alter table public.pantry_items enable row level security;
revoke all on public.pantry_items from anon, authenticated;
grant select, insert, update, delete on public.pantry_items to authenticated;
create policy "members read pantry" on public.pantry_items
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members add pantry" on public.pantry_items
  for insert to authenticated with check ((select private.is_member(household_id)));
create policy "members change pantry" on public.pantry_items
  for update to authenticated
  using ((select private.is_member(household_id))) with check ((select private.is_member(household_id)));
create policy "members delete pantry" on public.pantry_items
  for delete to authenticated using ((select private.is_member(household_id)));

-- Every purchase: items ticked off in the app (minus mis-taps) and receipt lines
create view public.purchases
with (security_invoker = true)
as
select h.household_id, private.item_key(h.item_name) as item_key, h.item_name as name, h.category,
       h.at as purchased_at, 'list'::text as source
from public.shopping_history h
where h.action = 'bought' and not h.undone
union all
select s.household_id, private.item_key(s.item_name), s.item_name, s.category, s.purchased_at, 'receipt'
from public.spending s
where s.line_total > 0;
grant select on public.purchases to authenticated;
revoke all on public.purchases from anon;

-- How often each item is bought (one purchase per item per day)
create view public.item_rhythm
with (security_invoker = true)
as
with days as (
  select household_id, item_key, max(name) as name, max(category) as category,
         (purchased_at at time zone 'Europe/London')::date as d
  from public.purchases
  group by household_id, item_key, (purchased_at at time zone 'Europe/London')::date
), gaps as (
  select *, d - lag(d) over (partition by household_id, item_key order by d) as gap
  from days
)
select household_id, item_key, max(name) as name, max(category) as category,
       count(*)::int as times_bought,
       count(*) filter (where d >= (now() at time zone 'Europe/London')::date - 120)::int as times_last_120_days,
       max(d) as last_bought,
       (percentile_cont(0.5) within group (order by gap) filter (where gap is not null))::numeric(6, 1) as usual_gap_days
from gaps
group by household_id, item_key;
grant select on public.item_rhythm to authenticated;
revoke all on public.item_rhythm from anon;

-- Best guess of what's at home. likely_status: have, low or out.
create view public.pantry_estimate
with (security_invoker = true)
as
with j as (
  select coalesce(r.household_id, p.household_id) as household_id,
         coalesce(r.item_key, p.item_key) as item_key,
         coalesce(p.name, r.name) as name,
         coalesce(p.category, r.category) as category,
         r.times_bought, r.times_last_120_days, r.last_bought, r.usual_gap_days,
         p.status as told_status, p.updated_at as told_at,
         greatest(coalesce(r.usual_gap_days, 7), 2) as gap,
         (now() at time zone 'Europe/London')::date as today
  from public.item_rhythm r
  full join public.pantry_items p on p.household_id = r.household_id and p.item_key = r.item_key
)
select household_id, item_key, name, category, times_bought, last_bought, usual_gap_days,
       told_status, told_at,
       coalesce(times_last_120_days, 0) >= 3 as staple,
       case
         -- What someone said wins if it's newer than the last purchase
         when told_status is not null and (last_bought is null or (told_at at time zone 'Europe/London')::date >= last_bought) then
           case
             when told_status in ('out', 'low') then told_status
             when told_at > now() - make_interval(days => greatest(coalesce(usual_gap_days, 30), 3)::int) then 'have'
             else 'out'
           end
         when last_bought is not null and today - last_bought < gap then 'have'
         else 'out'
       end as likely_status,
       case when last_bought is not null then last_bought + gap::int end as likely_runs_out_on
from j;
grant select on public.pantry_estimate to authenticated;
revoke all on public.pantry_estimate from anon;
comment on view public.pantry_estimate is
  'Best guess of what is at home. staple = bought 3+ times in 120 days. likely_status = have / low / out. '
  'Use for "do we have X?", "what are we low on?" and suggestions of usual items missing from the list.';
