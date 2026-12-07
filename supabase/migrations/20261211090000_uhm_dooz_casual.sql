-- Unrated dooz games of uhm-dooz-gateway (docs/DOOZ_BOT.md):
--   * "👹 غول UHM" — a member against the bot in a group (3×3, or 5×5 four in a row), started with
--     «/dooz bot», «🤖 با ربات» under an invitation, or /dooz as a reply to the bot;
--   * inline dooz (@UHM009_BOT in any private chat) — with a friend or against the bot.
-- These games never touch the league, the Elo rating, stakes or the group rank: only a personal
-- record ("🤖 مقابل غول" in /mystats) and the series score of one message.
--
-- The engine runs in the Edge Function; the database is the referee: a move is saved together with
-- the bot's reply in one call, only on the board the player saw (p_expect), and the result is
-- checked again here. Games expire after 10 minutes idle (bot) / 24 hours (inline friends).
--
-- Kill switches: uhm_dooz_casual_settings (bot_enabled, bot5_enabled, inline_enabled, daily_cap).
-- In groups the admin panel's "dooz" switch, quiet mode and bans apply as well (checked by the function).

-- ─── settings ────────────────────────────────────────────────────────────────────────
create table public.uhm_dooz_casual_settings (
  id boolean primary key default true check (id),
  bot_enabled boolean not null default true,
  bot5_enabled boolean not null default true,
  inline_enabled boolean not null default true,
  daily_cap integer not null default 30 check (daily_cap between 0 and 1000),
  updated_at timestamptz not null default now()
);
insert into public.uhm_dooz_casual_settings (id) values (true);

-- ─── games ───────────────────────────────────────────────────────────────────────────
-- A bot game has exactly one human side (the other user column is null = the bot).
-- Rematches are new rows on the same message (chat_id + message_id, or inline_id).
create table public.uhm_dooz_casual_games (
  id bigint generated always as identity primary key,
  mode text not null check (mode in ('bot', 'friend')),
  size smallint not null check (size in (3, 5)),
  chat_id bigint check (chat_id < 0),
  message_id bigint check (message_id > 0),
  inline_id text check (length(inline_id) between 1 and 200),
  x_user bigint,
  x_name text check (length(x_name) <= 80),
  o_user bigint,
  o_name text check (length(o_name) <= 80),
  board text not null check (board ~ '^[XO.]+$'),
  turn text not null default 'X' check (turn in ('X', 'O')),
  status text not null default 'playing' check (status in ('playing', 'won', 'draw', 'resigned', 'expired')),
  winner text check (winner in ('X', 'O')),
  line smallint[],
  last_cell smallint,
  moves smallint not null default 0,
  created_by bigint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (length(board) = size * size),
  check ((chat_id is not null and message_id is not null) or inline_id is not null),
  check (case when mode = 'bot' then (x_user is null) <> (o_user is null)
              else x_user is not null and o_user is not null and x_user <> o_user end)
);
create index uhm_dooz_casual_msg on public.uhm_dooz_casual_games (chat_id, message_id, id desc)
  where chat_id is not null;
create index uhm_dooz_casual_inline on public.uhm_dooz_casual_games (inline_id, id desc) where inline_id is not null;
create index uhm_dooz_casual_by on public.uhm_dooz_casual_games (created_by, created_at);
create index uhm_dooz_casual_x on public.uhm_dooz_casual_games (x_user) where x_user is not null;
create index uhm_dooz_casual_o on public.uhm_dooz_casual_games (o_user) where o_user is not null;
-- one game in play per message
create unique index uhm_dooz_casual_live_msg on public.uhm_dooz_casual_games (chat_id, message_id)
  where status = 'playing' and chat_id is not null;
create unique index uhm_dooz_casual_live_inline on public.uhm_dooz_casual_games (inline_id)
  where status = 'playing' and inline_id is not null;

-- Display names of inline inviters (an inline button cannot carry the name; stored per inline query).
create table public.uhm_dooz_casual_names (
  user_id bigint primary key,
  name text not null check (length(name) <= 80),
  updated_at timestamptz not null default now()
);

alter table public.uhm_dooz_casual_settings enable row level security;
alter table public.uhm_dooz_casual_games enable row level security;
alter table public.uhm_dooz_casual_names enable row level security;
revoke all on table public.uhm_dooz_casual_settings, public.uhm_dooz_casual_games, public.uhm_dooz_casual_names
  from anon, authenticated;

create or replace function public.uhm_dooz_casual_name_put(p_user bigint, p_name text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_dooz_casual_names (user_id, name) values (p_user, left(coalesce(nullif(p_name, ''), 'بازیکن'), 80))
  on conflict (user_id) do update set name = excluded.name, updated_at = now()
  where uhm_dooz_casual_names.name is distinct from excluded.name $$;

-- ─── referee ─────────────────────────────────────────────────────────────────────────
-- The winning line (cell indexes) of a board: 3 in a row on 3×3, 4 in a row on 5×5; null if none.
create or replace function public.uhm_dooz_casual_line(p_board text, p_size integer) returns smallint[]
  language plpgsql immutable set search_path = public, pg_temp
  as $$
declare
  k int := case when p_size = 3 then 3 else 4 end;
  dr int[] := array[0, 1, 1, 1];
  dc int[] := array[1, 0, 1, -1];
  r int; c int; d int; i int;
  ch text;
  ok boolean;
  cells smallint[];
begin
  for r in 0 .. p_size - 1 loop
    for c in 0 .. p_size - 1 loop
      ch := substr(p_board, r * p_size + c + 1, 1);
      continue when ch = '.';
      for d in 1 .. 4 loop
        continue when r + dr[d] * (k - 1) not between 0 and p_size - 1
                   or c + dc[d] * (k - 1) not between 0 and p_size - 1;
        ok := true;
        cells := '{}';
        for i in 0 .. k - 1 loop
          if substr(p_board, (r + dr[d] * i) * p_size + c + dc[d] * i + 1, 1) <> ch then
            ok := false;
            exit;
          end if;
          cells := cells || ((r + dr[d] * i) * p_size + c + dc[d] * i)::smallint;
        end loop;
        if ok then return cells; end if;
      end loop;
    end loop;
  end loop;
  return null;
end $$;

-- Start of the current day in Tehran (daily cap).
create or replace function public.uhm_dooz_casual_day() returns timestamptz
  language sql stable set search_path = public, pg_temp
  as $$ select (date_trunc('day', now() at time zone 'Asia/Tehran')) at time zone 'Asia/Tehran' $$;

-- A game as JSON + the score of all games on the same message ("series").
create or replace function public.uhm_dooz_casual_json(g public.uhm_dooz_casual_games) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select to_jsonb(g) || jsonb_build_object('series', (
    select jsonb_build_object(
      'games', count(*),
      'x', count(*) filter (where (case s.winner when 'X' then s.x_user else s.o_user end) is not distinct from g.x_user
                              and s.winner is not null),
      'o', count(*) filter (where (case s.winner when 'X' then s.x_user else s.o_user end) is not distinct from g.o_user
                              and s.winner is not null),
      'draws', count(*) filter (where s.status = 'draw'))
    from uhm_dooz_casual_games s
    where s.status in ('won', 'draw', 'resigned')
      and ((g.inline_id is not null and s.inline_id = g.inline_id)
           or (g.inline_id is null and s.chat_id = g.chat_id and s.message_id = g.message_id))
      and s.mode = g.mode
      and (s.x_user in (g.x_user, g.o_user) or s.o_user in (g.x_user, g.o_user))))
$$;

-- Applies one move to a board; returns (board, line, status, winner, next turn).
create or replace function public.uhm_dooz_casual_apply(p_board text, p_size integer, p_side text, p_cell integer,
  out board text, out line smallint[], out status text, out winner text, out turn text)
  language plpgsql immutable set search_path = public, pg_temp
  as $$
begin
  board := overlay(p_board placing p_side from p_cell + 1 for 1);
  line := uhm_dooz_casual_line(board, p_size);
  if line is not null then
    status := 'won';
    winner := p_side;
  elsif position('.' in board) = 0 then
    status := 'draw';
  else
    status := 'playing';
  end if;
  turn := case when p_side = 'X' then 'O' else 'X' end;
end $$;

-- ─── start / rematch ─────────────────────────────────────────────────────────────────
-- p_first: the bot's first cell when the bot plays ✕ (it always starts as ✕).
-- Errors: off · daily_cap · already_active (+ message_id) · started (+ game) · bad_move.
create or replace function public.uhm_dooz_casual_start(
  p_mode text, p_size integer, p_chat bigint, p_message bigint, p_inline text, p_by bigint,
  p_x bigint, p_x_name text, p_o bigint, p_o_name text, p_first integer default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s uhm_dooz_casual_settings;
  g uhm_dooz_casual_games;
  v_board text := repeat('.', p_size * p_size);
  v_turn text := 'X';
  v_moves int := 0;
  v_live record;
  v_cap int;
  v_today int;
begin
  select * into s from uhm_dooz_casual_settings where id;
  if p_x is not null then
    p_x_name := coalesce(nullif(p_x_name, ''), (select name from uhm_dooz_casual_names where user_id = p_x), 'بازیکن');
  end if;
  if p_o is not null then
    p_o_name := coalesce(nullif(p_o_name, ''), (select name from uhm_dooz_casual_names where user_id = p_o), 'بازیکن');
  end if;
  if p_mode not in ('bot', 'friend') or p_size not in (3, 5) or p_by is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_mode = 'bot' and (not coalesce(s.bot_enabled, true) or (p_size = 5 and not coalesce(s.bot5_enabled, true)))
     or p_inline is not null and not coalesce(s.inline_enabled, true) then
    return jsonb_build_object('error', 'off');
  end if;
  -- idle games end here (no worker needed)
  update uhm_dooz_casual_games set status = 'expired', updated_at = now()
  where status = 'playing' and expires_at < now()
    and (created_by = p_by or inline_id = p_inline or (chat_id = p_chat and message_id = p_message));
  if p_inline is not null then
    select * into g from uhm_dooz_casual_games where inline_id = p_inline and status = 'playing';
    if found then return jsonb_build_object('error', 'started', 'game', uhm_dooz_casual_json(g)); end if;
  elsif p_chat is not null then
    select * into g from uhm_dooz_casual_games where chat_id = p_chat and message_id = p_message and status = 'playing';
    if found then return jsonb_build_object('error', 'started', 'game', uhm_dooz_casual_json(g)); end if;
    if p_mode = 'bot' then
      select id, message_id into v_live from uhm_dooz_casual_games
      where chat_id = p_chat and created_by = p_by and mode = 'bot' and status = 'playing' limit 1;
      if found then
        return jsonb_build_object('error', 'already_active', 'message_id', v_live.message_id, 'id', v_live.id);
      end if;
    end if;
  else
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_cap := case when p_mode = 'bot' then coalesce(s.daily_cap, 30) else 100 end;
  select count(*) into v_today from uhm_dooz_casual_games
  where created_by = p_by and mode = p_mode and created_at >= uhm_dooz_casual_day();
  if v_today >= v_cap then
    return jsonb_build_object('error', 'daily_cap', 'cap', v_cap);
  end if;
  if p_mode = 'bot' and p_x is null then
    if p_first is null or p_first not between 0 and p_size * p_size - 1 then
      return jsonb_build_object('error', 'bad_move');
    end if;
    v_board := overlay(v_board placing 'X' from p_first + 1 for 1);
    v_turn := 'O';
    v_moves := 1;
  end if;
  insert into uhm_dooz_casual_games (mode, size, chat_id, message_id, inline_id, x_user, x_name, o_user, o_name,
                                     board, turn, moves, last_cell, created_by, expires_at)
  values (p_mode, p_size, p_chat, p_message, p_inline, p_x, left(p_x_name, 80), p_o, left(p_o_name, 80),
          v_board, v_turn, v_moves, case when v_moves = 1 then p_first end, p_by,
          now() + case when p_mode = 'bot' then interval '10 minutes' else interval '24 hours' end)
  returning * into g;
  if p_chat is not null and p_message is not null then perform uhm_cleanup_extend(p_chat, p_message, 15); end if;
  -- old games: keep 120 days (records), cheaply now and then
  if random() < 0.02 then
    delete from uhm_dooz_casual_games where updated_at < now() - interval '120 days';
  end if;
  return jsonb_build_object('game', uhm_dooz_casual_json(g));
exception when unique_violation then
  return jsonb_build_object('error', 'started');
end $$;

-- ─── a move (+ the bot's reply) ──────────────────────────────────────────────────────
-- Errors: not_found · not_playing · expired · stale (the board changed) · not_player · not_turn ·
-- occupied · bad_move (the bot's reply). Every error with a game carries it for a refresh.
create or replace function public.uhm_dooz_casual_move(
  p_id bigint, p_user bigint, p_expect text, p_cell integer, p_bot integer default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  g uhm_dooz_casual_games;
  side text;
  a record;
  v_last int;
  v_moves int;
begin
  select * into g from uhm_dooz_casual_games where id = p_id for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if g.status <> 'playing' then
    return jsonb_build_object('error', 'not_playing', 'game', uhm_dooz_casual_json(g));
  end if;
  if g.expires_at < now() then
    update uhm_dooz_casual_games set status = 'expired', updated_at = now() where id = g.id returning * into g;
    return jsonb_build_object('error', 'expired', 'game', uhm_dooz_casual_json(g));
  end if;
  if p_user is distinct from g.x_user and p_user is distinct from g.o_user then
    return jsonb_build_object('error', 'not_player');
  end if;
  side := g.turn;
  if p_user is distinct from (case side when 'X' then g.x_user else g.o_user end) then
    return jsonb_build_object('error', 'not_turn', 'game', uhm_dooz_casual_json(g));
  end if;
  if p_expect is distinct from g.board then
    return jsonb_build_object('error', 'stale', 'game', uhm_dooz_casual_json(g));
  end if;
  if p_cell is null or p_cell not between 0 and g.size * g.size - 1 or substr(g.board, p_cell + 1, 1) <> '.' then
    return jsonb_build_object('error', 'occupied', 'game', uhm_dooz_casual_json(g));
  end if;
  select * into a from uhm_dooz_casual_apply(g.board, g.size, side, p_cell);
  v_last := p_cell;
  v_moves := g.moves + 1;
  if a.status = 'playing' and g.mode = 'bot' then
    if p_bot is null or p_bot not between 0 and g.size * g.size - 1 or substr(a.board, p_bot + 1, 1) <> '.' then
      return jsonb_build_object('error', 'bad_move', 'game', uhm_dooz_casual_json(g));
    end if;
    select * into a from uhm_dooz_casual_apply(a.board, g.size, a.turn, p_bot);
    v_last := p_bot;
    v_moves := v_moves + 1;
  end if;
  update uhm_dooz_casual_games set
    board = a.board, line = a.line, status = a.status, winner = a.winner, turn = a.turn,
    last_cell = v_last, moves = v_moves, updated_at = now(),
    expires_at = now() + case when mode = 'bot' then interval '10 minutes' else interval '24 hours' end
  where id = g.id returning * into g;
  if g.chat_id is not null then perform uhm_cleanup_extend(g.chat_id, g.message_id, 15); end if;
  return jsonb_build_object('game', uhm_dooz_casual_json(g));
end $$;

-- A player gives up (bot game: the bot wins; friends: the other player wins).
create or replace function public.uhm_dooz_casual_resign(p_id bigint, p_user bigint) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  g uhm_dooz_casual_games;
begin
  select * into g from uhm_dooz_casual_games where id = p_id for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if p_user is distinct from g.x_user and p_user is distinct from g.o_user then
    return jsonb_build_object('error', 'not_player');
  end if;
  if g.status <> 'playing' then
    return jsonb_build_object('error', 'not_playing', 'game', uhm_dooz_casual_json(g));
  end if;
  update uhm_dooz_casual_games set status = 'resigned', updated_at = now(),
    winner = case when p_user is not distinct from x_user then 'O' else 'X' end
  where id = g.id returning * into g;
  if g.chat_id is not null then perform uhm_cleanup_extend(g.chat_id, g.message_id, 15); end if;
  return jsonb_build_object('game', uhm_dooz_casual_json(g));
end $$;

-- The latest game of a message (inline id, or group chat + message); expires an idle one.
create or replace function public.uhm_dooz_casual_get(p_id bigint default null, p_inline text default null)
  returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  g uhm_dooz_casual_games;
begin
  if p_id is not null then
    select * into g from uhm_dooz_casual_games where id = p_id;
  else
    select * into g from uhm_dooz_casual_games where inline_id = p_inline order by id desc limit 1;
  end if;
  if not found then return null; end if;
  if g.status = 'playing' and g.expires_at < now() then
    update uhm_dooz_casual_games set status = 'expired', updated_at = now() where id = g.id returning * into g;
  end if;
  return uhm_dooz_casual_json(g);
end $$;

-- A member's record against the bot (all groups + inline) and in inline friend games.
create or replace function public.uhm_dooz_casual_record(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with mine as (
    select g.mode, g.size, g.status,
           case when g.x_user is not distinct from p_user then 'X' else 'O' end as me, g.winner
    from uhm_dooz_casual_games g
    where (g.x_user = p_user or g.o_user = p_user) and g.status in ('won', 'draw', 'resigned')
  ), agg as (
    select mode, size,
           count(*) filter (where winner = me) as w,
           count(*) filter (where status = 'draw') as d,
           count(*) filter (where winner is not null and winner <> me) as l
    from mine group by mode, size
  )
  select jsonb_build_object(
    'bot3', coalesce((select jsonb_build_object('w', w, 'd', d, 'l', l) from agg where mode = 'bot' and size = 3),
                     '{"w":0,"d":0,"l":0}'::jsonb),
    'bot5', coalesce((select jsonb_build_object('w', w, 'd', d, 'l', l) from agg where mode = 'bot' and size = 5),
                     '{"w":0,"d":0,"l":0}'::jsonb),
    'friend', jsonb_build_object('w', coalesce((select sum(w) from agg where mode = 'friend'), 0),
                                 'd', coalesce((select sum(d) from agg where mode = 'friend'), 0),
                                 'l', coalesce((select sum(l) from agg where mode = 'friend'), 0)))
$$;

-- ─── grants ──────────────────────────────────────────────────────────────────────────
revoke all on function public.uhm_dooz_casual_line(text, integer) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_day() from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_json(public.uhm_dooz_casual_games) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_apply(text, integer, text, integer) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_start(text, integer, bigint, bigint, text, bigint, bigint, text, bigint,
  text, integer) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_move(bigint, bigint, text, integer, integer) from public, anon,
  authenticated;
revoke all on function public.uhm_dooz_casual_resign(bigint, bigint) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_get(bigint, text) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_record(bigint) from public, anon, authenticated;
revoke all on function public.uhm_dooz_casual_name_put(bigint, text) from public, anon, authenticated;
grant execute on function public.uhm_dooz_casual_name_put(bigint, text) to service_role;
grant execute on function public.uhm_dooz_casual_start(text, integer, bigint, bigint, text, bigint, bigint, text,
  bigint, text, integer) to service_role;
grant execute on function public.uhm_dooz_casual_move(bigint, bigint, text, integer, integer) to service_role;
grant execute on function public.uhm_dooz_casual_resign(bigint, bigint) to service_role;
grant execute on function public.uhm_dooz_casual_get(bigint, text) to service_role;
grant execute on function public.uhm_dooz_casual_record(bigint) to service_role;
grant execute on function public.uhm_dooz_casual_line(text, integer) to service_role;
grant select on table public.uhm_dooz_casual_settings to service_role;
grant select, insert, update, delete on table public.uhm_dooz_casual_games to service_role;
