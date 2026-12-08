# Tidy game chat

While a guessing game runs, old guess messages are removed so the group stays readable. Normal chat messages are never
touched, only the guesses that a game accepted.

## Modes (per group, per game)

| Mode    | What stays in the group                                                               |
| ------- | ------------------------------------------------------------------------------------- |
| `best3` | **default.** The 3 latest guesses + the best guess so far (always 4 messages)         |
| `last5` | The 5 latest guesses                                                                  |
| `off`   | Nothing is removed early (typed numbers still go after 5 minutes, as they always did) |

"Best guess" = most 🟩, then most 🟨 (🟩 counts 3, 🟨 counts 1), the latest on a tie: the same pick as the card's «📌
بهترین سرنخ». If the best guess's message is already gone, the 4 latest stay.

Games: the 4-digit code (`number`) and Wordle (`wordle`, which used to always keep the 5 latest).

### Who can change it

- **Group admins** (creator / administrators, or an anonymous admin) with **`/clean`** in the group: a card with one
  button row per game. Members who try get a short refusal.
- **Bot admins** (`TELEGRAM_ADMIN_IDS`): the same `/clean` buttons, or the admin panel → 🛡 مدیریت → 🧹 مرتب نگه داشتن
  گروه.

Every change is written to the panel's audit log (`action = 'clean'`) and can be undone there.

## 4-digit code game

Each typed guess gets a reaction on the player's own message:

| Reaction | When                                                                    |
| -------- | ----------------------------------------------------------------------- |
| 🏆 (big) | found the code                                                          |
| 🤯       | three 🟩                                                                |
| 🔥       | a new best clue for this round                                          |
| ⚡       | at least one 🟩 or 🟨                                                   |
| 🗿       | nothing                                                                 |
| 👀       | this code was already tried: not counted, removed in ~8s (not in `off`) |

- The card is the game log (last 9 guesses + the best clue). When more than 8 messages are under it, it is sent again at
  the bottom and the old one is deleted.
- Kept guesses stay until the round ends (not just the usual 5 minutes).
- When someone wins: every other guess is removed, the winning guess and the card stay 15 minutes.

## How it works

- `uhm_clean_number_guess` (SQL) wraps the unchanged scoring `uhm_fun_guess`. It locks the round row, stores the
  player's message id on the guess, and returns `reaction`, `delete` (message ids), `card` and `relocate`. Two guesses
  at the same moment never pick the same messages.
- The bot deletes the returned ids at once (`deleteMessages`). They are also queued for the cleanup worker in 60s, so a
  failed delete is retried ("already deleted" counts as done).
- `uhm_clean_number_move` points the round at the re-sent card. If another guess moved it first, it returns false and
  the extra copy is deleted.
- Speed: a typed number makes one database call, `uhm_fun_number_input` (member sync, custom duel stake, duel guess,
  the open round, the clean-up queue, the panel ban and `uhm_clean_number_guess`, in that order). The reaction is sent
  right after it; deleting old guesses, Code IQ and the card update run after the webhook has answered
  (`EdgeRuntime.waitUntil`), and so does the dashboard record of plain group messages. While the function is missing
  (migration `20261213090000_uhm_number_fast.sql` not applied) the bot falls back to the old call-per-step path.
- Wordle: `uhm_wd_guess` asks `uhm_clean_wordle_prune` which messages go.
- Setting: `uhm_panel_settings.clean` (jsonb `{game: mode}`), written by `uhm_panel_set_clean`, read by `uhm_clean_mode`
  / `uhm_panel_settings_get` (`clean` key, also in the live panel stream).

Migration: `supabase/migrations/20261209090000_uhm_tidy_games.sql`. Tests: `tests/db/tidy_games_db_test.ts` (real rounds
on PGlite), `tests/functions/tidy_games_test.ts`.

## Later

The same idea for the other games: chain (3 latest accepted words), race (only each stage's winner), number duel (2
latest + best per player), word (wrong full-word guesses 🗿 and removed), and quiz / either / dooz (the result is edited
into the card instead of a new message).
