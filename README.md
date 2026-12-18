# Shopping

A shared shopping list for a household. Changes appear on everyone's phone within a second or two, work with no signal (they sync when the phone reconnects), and every add, tick, edit and delete is kept as history.

- `web/` is the app: plain HTML, CSS and JavaScript with no build step. It's installed on an iPhone from Safari with Share → Add to Home Screen
- `supabase/migrations/` creates the database: tables, history trigger and security rules
- `supabase/setup/` holds one-off setup scripts (creating the household and invites)

## How the data is organised

| Table | What it holds |
|---|---|
| `households` | A group of people sharing data. Reusable by future apps |
| `household_members` | Who is in which household, with display names |
| `household_invites` | Emails allowed to join a household. People join on first sign-in |
| `shopping_items` | One row each time something goes on the list. `status` is `needed`, `bought` or `removed` |
| `shopping_item_events` | Every change, written automatically. Never edited |
| `shopping_history` (view) | The events with people's names. Real purchases: `action = 'bought' and not undone` |

Rows are never hard-deleted, so history is complete. Changes made directly in the database (for example by Claude) show as "Claude".

## Security

- Accounts are created by the owner in the Supabase dashboard; public sign-up is switched off
- Row level security limits every signed-in person to their own household's data. Signed-out visitors can read nothing
- `web/config.js` holds only the project URL and the publishable key, which are designed to be public

## Adding someone

1. Supabase dashboard → Authentication → Users → Add user → Create new user (tick auto-confirm), and give them the password
2. Add their email to `household_invites` (ask Claude, or use the SQL editor)

## Releasing a change

Edit files in `web/`, bump `VERSION` in `web/sw.js`, and push to `main`. The host redeploys automatically.

## Moving to a native iPhone app later

The database stays as it is. A Swift app would use the `supabase-swift` library with the same tables, sign-in and live updates.
