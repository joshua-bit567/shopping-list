-- One-off: create Josh and Ruth's household and invite their emails.
-- Each person joins automatically the first time they sign in to the app.
with h as (
  insert into public.households (name) values ('Josh & Ruth') returning id
)
insert into public.household_invites (household_id, email, role, display_name)
select h.id, v.email, v.role, v.display_name
from h, (values
  ('joshuajbarbour@gmail.com',  'owner',  'Josh'),
  ('sherringtonruth@gmail.com', 'member', 'Ruth')
) as v(email, role, display_name);
