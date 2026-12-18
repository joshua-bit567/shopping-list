-- Aisle categories with a per-household walk order (default: a typical UK Aldi).
-- The app and Claude both read this table, so reordering here changes the list everywhere.

create table public.shopping_categories (
  household_id  uuid not null references public.households (id) on delete cascade,
  name          text not null check (length(trim(name)) between 1 and 50),
  emoji         text check (length(emoji) <= 16),
  sort_order    integer not null,
  primary key (household_id, name)
);
comment on table public.shopping_categories is
  'Aisle categories for each household, in the order the shop is walked (sort_order ascending). '
  'shopping_items.category should be one of these names; anything else shows under Other.';

alter table public.shopping_categories enable row level security;
revoke all on public.shopping_categories from anon, authenticated;
grant select, insert, update, delete on public.shopping_categories to authenticated;

create policy "members read categories" on public.shopping_categories
  for select to authenticated using ((select private.is_member(household_id)));
create policy "members add categories" on public.shopping_categories
  for insert to authenticated with check ((select private.is_member(household_id)));
create policy "members change categories" on public.shopping_categories
  for update to authenticated
  using ((select private.is_member(household_id)))
  with check ((select private.is_member(household_id)));
create policy "members delete categories" on public.shopping_categories
  for delete to authenticated using ((select private.is_member(household_id)));

-- Default categories and order (a guess at a typical UK Aldi walk)
create or replace function private.seed_categories(hid uuid)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.shopping_categories (household_id, name, emoji, sort_order)
  select hid, v.name, v.emoji, v.ord
  from (values
    ('Fruits & Vegetables',   '🥦', 1),
    ('Bread & Pastries',      '🥖', 2),
    ('Meat & Fish',           '🥩', 3),
    ('Milk & Cheese',         '🧀', 4),
    ('Chilled & Convenience', '🥗', 5),
    ('Grain Products',        '🍝', 6),
    ('Ingredients & Spices',  '🧂', 7),
    ('Snacks & Sweets',       '🍫', 8),
    ('Beverages',             '🥤', 9),
    ('Household',             '🧻', 10),
    ('Personal Care',         '🧴', 11),
    ('Pet Supplies',          '🐾', 12),
    ('Home & Garden',         '🪴', 13),
    ('Frozen',                '🧊', 14),
    ('Other',                 '📦', 15)
  ) as v(name, emoji, ord)
  on conflict (household_id, name) do nothing;
$$;
revoke all on function private.seed_categories(uuid) from public, anon, authenticated;

create or replace function private.households_seed_categories()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.seed_categories(new.id);
  return null;
end;
$$;

create trigger households_seed_categories
after insert on public.households
for each row execute function private.households_seed_categories();

select private.seed_categories(id) from public.households;

-- Move existing items to the new names without cluttering the history
alter table public.shopping_items disable trigger shopping_items_log;
update public.shopping_items set category = case category
    when 'Fruit & veg'  then 'Fruits & Vegetables'
    when 'Bakery'       then 'Bread & Pastries'
    when 'Meat & fish'  then 'Meat & Fish'
    when 'Dairy & eggs' then 'Milk & Cheese'
    when 'Chilled'      then 'Chilled & Convenience'
    when 'Cupboard'     then 'Ingredients & Spices'
    when 'Drinks'       then 'Beverages'
    when 'Snacks'       then 'Snacks & Sweets'
    when 'Toiletries'   then 'Personal Care'
    else category
  end
where category in ('Fruit & veg', 'Bakery', 'Meat & fish', 'Dairy & eggs', 'Chilled',
                   'Cupboard', 'Drinks', 'Snacks', 'Toiletries');
alter table public.shopping_items enable trigger shopping_items_log;

alter publication supabase_realtime add table public.shopping_categories;
