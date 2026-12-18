-- Product details (unit, brand, photo), receipts and spending.

------------------------------------------------------------------------------
-- Product details
------------------------------------------------------------------------------

alter table public.shopping_items
  add column unit       text check (length(unit) <= 20),
  add column brand      text check (length(brand) <= 80),
  add column photo_path text check (length(photo_path) <= 300);

comment on column public.shopping_items.quantity is 'Amount, e.g. 2 or 500 (free text)';
comment on column public.shopping_items.unit is 'Unit for quantity, e.g. g, kg, ml, l, pack, tin, bottle';
comment on column public.shopping_items.photo_path is
  'Path in the private storage bucket shopping-photos: <household_id>/<item_id>/<file>.jpg';

grant insert (unit, brand, photo_path) on public.shopping_items to authenticated;
grant update (unit, brand, photo_path) on public.shopping_items to authenticated;

-- History now also records changes to unit, brand and photo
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
    from unnest(array['name', 'quantity', 'unit', 'brand', 'note', 'category', 'photo_path']) as k
    where (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k);
    if diff is null then
      return null;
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

-- Private photo bucket; files live under <household_id>/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shopping-photos', 'shopping-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create or replace function private.photo_household(object_name text)
returns uuid
language plpgsql immutable set search_path = ''
as $$
begin
  return split_part(object_name, '/', 1)::uuid;
exception when others then
  return null;
end;
$$;
revoke all on function private.photo_household(text) from public, anon;
grant execute on function private.photo_household(text) to authenticated;

create policy "members read household photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'shopping-photos' and (select private.is_member(private.photo_household(name))));
create policy "members upload household photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'shopping-photos' and (select private.is_member(private.photo_household(name))));
create policy "members delete household photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'shopping-photos' and (select private.is_member(private.photo_household(name))));

------------------------------------------------------------------------------
-- Receipts
------------------------------------------------------------------------------

create table public.receipts (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  retailer      text not null check (length(trim(retailer)) between 1 and 80),
  store         text check (length(store) <= 120),
  purchased_at  timestamptz not null,
  total         numeric(10, 2),
  currency      text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  photo_path    text check (length(photo_path) <= 300),
  source        text not null default 'claude' check (source in ('claude', 'app', 'manual')),
  note          text check (length(note) <= 500),
  created_at    timestamptz not null default now(),
  created_by    uuid references auth.users (id) on delete set null default auth.uid()
);
create index receipts_household_date_idx on public.receipts (household_id, purchased_at desc);
comment on table public.receipts is
  'One row per till receipt. retailer is the shop name as people say it (e.g. Aldi, Tesco). '
  'total is what was paid after discounts. photo_path is in storage bucket shopping-photos.';

create table public.receipt_lines (
  id            uuid primary key default gen_random_uuid(),
  receipt_id    uuid not null references public.receipts (id) on delete cascade,
  household_id  uuid not null references public.households (id) on delete cascade,
  line_no       integer not null,
  receipt_text  text check (length(receipt_text) <= 200),
  item_name     text not null check (length(trim(item_name)) between 1 and 200),
  brand         text check (length(brand) <= 80),
  category      text check (length(category) <= 50),
  quantity      numeric(10, 3) not null default 1,
  unit          text check (length(unit) <= 20),
  unit_price    numeric(10, 2),
  line_total    numeric(10, 2) not null,
  item_id       uuid references public.shopping_items (id) on delete set null,
  unique (receipt_id, line_no)
);
create index receipt_lines_household_idx on public.receipt_lines (household_id);
create index receipt_lines_item_idx on public.receipt_lines (item_id);
comment on table public.receipt_lines is
  'One row per line on a receipt. receipt_text is exactly as printed; item_name is the plain name '
  '(matching shopping_items.name where possible). line_total is after any line discount; a '
  'multibuy or loyalty discount printed on its own line is a line with a negative line_total. '
  'category uses shopping_categories names. item_id links to the shopping_items row ticked off '
  'for this purchase, if there was one.';

alter table public.receipts      enable row level security;
alter table public.receipt_lines enable row level security;
revoke all on public.receipts, public.receipt_lines from anon, authenticated;
grant select, insert, update, delete on public.receipts, public.receipt_lines to authenticated;

create policy "members read receipts" on public.receipts
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members add receipts" on public.receipts
  for insert to authenticated with check ((select private.is_member(household_id)));
create policy "members change receipts" on public.receipts
  for update to authenticated
  using ((select private.is_member(household_id))) with check ((select private.is_member(household_id)));
create policy "members delete receipts" on public.receipts
  for delete to authenticated using ((select private.is_member(household_id)));

create policy "members read receipt lines" on public.receipt_lines
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members add receipt lines" on public.receipt_lines
  for insert to authenticated with check ((select private.is_member(household_id)));
create policy "members change receipt lines" on public.receipt_lines
  for update to authenticated
  using ((select private.is_member(household_id))) with check ((select private.is_member(household_id)));
create policy "members delete receipt lines" on public.receipt_lines
  for delete to authenticated using ((select private.is_member(household_id)));

-- A line must belong to the same household as its receipt
create or replace function private.receipt_lines_check()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not exists (select 1 from public.receipts r where r.id = new.receipt_id and r.household_id = new.household_id) then
    raise exception 'receipt line household does not match its receipt';
  end if;
  return new;
end;
$$;
create trigger receipt_lines_check
before insert or update on public.receipt_lines
for each row execute function private.receipt_lines_check();

------------------------------------------------------------------------------
-- Spending: one row per purchased line, with the shop and date
------------------------------------------------------------------------------

create view public.spending
with (security_invoker = true)
as
select
  l.household_id,
  r.purchased_at,
  r.retailer,
  r.store,
  r.currency,
  coalesce(nullif(l.category, ''), 'Other') as category,
  l.item_name,
  l.brand,
  l.quantity,
  l.unit,
  l.unit_price,
  l.line_total,
  l.receipt_id,
  l.id as line_id
from public.receipt_lines l
join public.receipts r on r.id = l.receipt_id;

revoke all on public.spending from anon;
grant select on public.spending to authenticated;
comment on view public.spending is
  'Every purchased line with its shop and date. Sum line_total for spend by retailer, category, item or period.';
