-- Code IQ for the group 4-digit code game (docs/NUMBER_IQ.md).
--
-- uhm-group-fun replays every finished round with the Code IQ engine (fun/code_iq.ts) and sends here,
-- once per round, each player's decision quality (perf 0..1, luck-free), how much the round says
-- about them (weight), their clue share and the winning position (how many codes were still possible).
-- This file keeps the "brain rating" (Elo against the puzzle, per group) and pays the skill bonuses:
--   🧠 deduction    — the winner found the code when it was the only one left, and played well: +2
--   🎯 smart_solve  — the winner picked it from 2–5 possible codes, and played well:            +1
--   🤝 clue_master  — the other player with the biggest clue share (≥30%) who played well:      +1
-- (×2 in golden rounds). The old guess-count bonuses (sharpshooter / fast_solve) rewarded luck and
-- are removed from uhm_fun_guess below.
--
-- Elo: expected = 1 / (1 + 10^((1500 − rating) / 400)); rating += K × (perf − expected),
-- K = 40 for the first 5 rated rounds (provisional), 16 from 2000, otherwise 24, scaled by
-- min(1, weight / 1.5). Rounds where a player's decisions barely mattered (weight < 0.3) do not move
-- the rating. Start 1200, floor 600.

-- ─── ratings (one row per member and group) ──────────────────────────────────────────
create table public.uhm_number_iq (
  chat_id bigint not null,
  user_id bigint not null,
  user_name text not null default 'بازیکن' check (length(user_name) <= 80),
  rating integer not null default 1200,
  peak integer not null default 1200,
  rounds integer not null default 0,
  wins integer not null default 0,
  deductions integer not null default 0,
  lucky_wins integer not null default 0,
  brilliant integer not null default 0,
  moves integer not null default 0,
  weight_sum double precision not null default 0,
  skill_sum double precision not null default 0,
  updated_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
create index uhm_number_iq_board on public.uhm_number_iq (chat_id, rating desc);

-- ─── rated rounds (idempotency + history for "🌟 ذهن هفته") ───────────────────────────
create table public.uhm_number_iq_rounds (
  round_id bigint primary key references public.uhm_fun_rounds (id) on delete cascade,
  chat_id bigint not null,
  awarded boolean not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index uhm_number_iq_rounds_chat on public.uhm_number_iq_rounds (chat_id, created_at);

alter table public.uhm_number_iq enable row level security;
alter table public.uhm_number_iq_rounds enable row level security;
revoke all on table public.uhm_number_iq, public.uhm_number_iq_rounds from anon, authenticated;

-- 👑 شاه‌کلید: the best established brain of the group (at least 5 rated rounds).
create or replace function public.uhm_number_iq_crown(p_chat bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('user_id', user_id, 'name', user_name, 'rating', rating)
  from public.uhm_number_iq
  where chat_id = p_chat and rounds >= 5
  order by rating desc, updated_at
  limit 1
$$;

-- ─── one finished round ──────────────────────────────────────────────────────────────
-- p_players: [{user_id, name, perf, weight, moves, brilliant, share}]
-- p_win:     {user_id, before}  (codes still possible when the winning guess was typed)
-- p_award:   false = rating only (used to rate old rounds once, without league points).
create or replace function public.uhm_number_iq_finish(
  p_round bigint,
  p_chat bigint,
  p_players jsonb,
  p_win jsonb,
  p_award boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.uhm_fun_rounds%rowtype;
  done jsonb;
  mult int;
  p jsonb;
  uid bigint;
  nm text;
  perf double precision;
  wt double precision;
  cur public.uhm_number_iq%rowtype;
  expected double precision;
  k double precision;
  delta int;
  new_rating int;
  rated boolean;
  out_players jsonb := '[]'::jsonb;
  bonuses jsonb := '[]'::jsonb;
  win_uid bigint;
  win_before int;
  win_perf double precision := 0;
  clue jsonb;
  pts int;
  ev text;
  result jsonb;
begin
  select * into r from public.uhm_fun_rounds
  where id = p_round and chat_id = p_chat and kind = 'number'
  for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  select q.result into done from public.uhm_number_iq_rounds q where q.round_id = r.id;
  if found then
    return done || jsonb_build_object('repeat', true);
  end if;

  if r.state <> 'done' or r.winner_id is null then
    return jsonb_build_object('error', 'not_finished');
  end if;
  win_uid := nullif(p_win ->> 'user_id', '')::bigint;
  if win_uid is distinct from r.winner_id then
    return jsonb_build_object('error', 'winner_mismatch');
  end if;
  win_before := greatest(1, coalesce(nullif(p_win ->> 'before', '')::int, 1));
  mult := case when r.is_golden then 2 else 1 end;

  for p in select * from jsonb_array_elements(coalesce(p_players, '[]'::jsonb)) loop
    uid := nullif(p ->> 'user_id', '')::bigint;
    continue when uid is null;
    -- only members who really guessed in this round
    continue when not exists (
      select 1 from public.uhm_fun_guesses g where g.round_id = r.id and g.user_id = uid
    );
    nm := left(coalesce(nullif(trim(p ->> 'name'), ''), 'بازیکن'), 80);
    perf := least(1, greatest(0, coalesce(nullif(p ->> 'perf', '')::double precision, 0)));
    wt := least(50, greatest(0, coalesce(nullif(p ->> 'weight', '')::double precision, 0)));
    if uid = win_uid then
      win_perf := perf;
    end if;

    insert into public.uhm_number_iq (chat_id, user_id, user_name)
    values (p_chat, uid, nm)
    on conflict do nothing;
    select * into cur from public.uhm_number_iq where chat_id = p_chat and user_id = uid for update;

    rated := wt >= 0.3;
    new_rating := cur.rating;
    delta := null;
    if rated then
      expected := 1 / (1 + power(10::double precision, (1500 - cur.rating) / 400.0));
      k := (case when cur.rounds < 5 then 40 when cur.rating >= 2000 then 16 else 24 end) * least(1, wt / 1.5);
      new_rating := greatest(600, cur.rating + round(k * (perf - expected))::int);
      delta := new_rating - cur.rating;
    end if;

    update public.uhm_number_iq
    set user_name = nm,
        rating = new_rating,
        peak = greatest(peak, new_rating),
        rounds = rounds + case when rated then 1 else 0 end,
        wins = wins + case when uid = win_uid then 1 else 0 end,
        deductions = deductions + case when uid = win_uid and win_before <= 1 then 1 else 0 end,
        lucky_wins = lucky_wins + case when uid = win_uid and win_before > 50 then 1 else 0 end,
        brilliant = brilliant + greatest(0, coalesce(nullif(p ->> 'brilliant', '')::int, 0)),
        moves = moves + greatest(0, coalesce(nullif(p ->> 'moves', '')::int, 0)),
        weight_sum = weight_sum + wt,
        skill_sum = skill_sum + wt * perf,
        updated_at = now()
    where chat_id = p_chat and user_id = uid;

    out_players := out_players || jsonb_build_array(jsonb_build_object(
      'user_id', uid,
      'name', nm,
      'old', cur.rating,
      'new', new_rating,
      'delta', delta,
      'rounds', cur.rounds + case when rated then 1 else 0 end,
      'share', greatest(0, least(100, coalesce(nullif(p ->> 'share', '')::int, 0)))
    ));
  end loop;

  if p_award then
    -- the winner: found by reasoning (1 code left) or nearly (2–5), and played well
    if win_before <= 5 and win_perf >= 0.5 then
      ev := case when win_before <= 1 then 'deduction' else 'smart_solve' end;
      pts := (case when win_before <= 1 then 2 else 1 end) * mult;
      insert into public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      values (p_chat, win_uid, coalesce(r.winner_name, 'بازیکن'), 'number', r.id, ev, pts)
      on conflict do nothing;
      if found then
        bonuses := bonuses || jsonb_build_array(jsonb_build_object(
          'user_id', win_uid, 'name', coalesce(r.winner_name, 'بازیکن'), 'key', ev, 'pts', pts
        ));
      end if;
    end if;

    -- 🤝 the clue giver: another player with the biggest clue share
    if jsonb_array_length(out_players) >= 2 then
      select x into clue
      from jsonb_array_elements(out_players) x
      join jsonb_array_elements(coalesce(p_players, '[]'::jsonb)) y
        on nullif(y ->> 'user_id', '')::bigint = (x ->> 'user_id')::bigint
      where (x ->> 'user_id')::bigint <> win_uid
        and (x ->> 'share')::int >= 30
        and coalesce(nullif(y ->> 'perf', '')::double precision, 0) >= 0.5
      order by (x ->> 'share')::int desc, (x ->> 'user_id')::bigint
      limit 1;
      if clue is not null then
        pts := mult;
        insert into public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        values (p_chat, (clue ->> 'user_id')::bigint, clue ->> 'name', 'number', r.id, 'clue_master', pts)
        on conflict do nothing;
        if found then
          bonuses := bonuses || jsonb_build_array(jsonb_build_object(
            'user_id', (clue ->> 'user_id')::bigint, 'name', clue ->> 'name', 'key', 'clue_master', 'pts', pts
          ));
        end if;
      end if;
    end if;
  end if;

  result := jsonb_build_object(
    'players', out_players,
    'bonuses', bonuses,
    'mult', mult,
    'awarded', p_award,
    'crown', public.uhm_number_iq_crown(p_chat)
  );
  insert into public.uhm_number_iq_rounds (round_id, chat_id, awarded, result, created_at)
  values (r.id, p_chat, p_award, result, coalesce(r.created_at, now()));
  return result;
end;
$$;

-- ─── /iq: the group's best brains ────────────────────────────────────────────────────
create or replace function public.uhm_number_iq_board(p_chat bigint, p_user bigint default null, p_limit int default 10)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  leaders jsonb;
  me jsonb;
  star jsonb;
  players int;
begin
  select count(*)::int into players from public.uhm_number_iq where chat_id = p_chat and rounds > 0;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.rank), '[]'::jsonb) into leaders
  from (
    select x.*, row_number() over (order by x.rating desc, x.updated_at) as rank
    from (
      select user_id, user_name as name, rating, peak, rounds, wins, deductions, lucky_wins, brilliant,
             case when weight_sum > 0 then round((100 * skill_sum / weight_sum)::numeric)::int else 0 end as accuracy,
             updated_at
      from public.uhm_number_iq
      where chat_id = p_chat and rounds > 0
    ) x
    order by x.rating desc, x.updated_at
    limit greatest(1, least(coalesce(p_limit, 10), 25))
  ) t;

  if p_user is not null then
    select row_to_json(t)::jsonb into me
    from (
      select x.*
      from (
        select user_id, user_name as name, rating, peak, rounds, wins, deductions, lucky_wins, brilliant,
               case when weight_sum > 0 then round((100 * skill_sum / weight_sum)::numeric)::int else 0 end as accuracy,
               row_number() over (order by rating desc, updated_at) as rank
        from public.uhm_number_iq
        where chat_id = p_chat and rounds > 0
      ) x
      where x.user_id = p_user
    ) t;
  end if;

  -- 🌟 ذهن هفته: the biggest rating gain since the start of this (Iranian) week
  select jsonb_build_object('user_id', s.uid, 'name', s.nm, 'gain', s.gain) into star
  from (
    select (x ->> 'user_id')::bigint as uid,
           (array_agg(x ->> 'name' order by q.created_at desc))[1] as nm,
           sum((x ->> 'delta')::int) as gain
    from public.uhm_number_iq_rounds q
    cross join lateral jsonb_array_elements(q.result -> 'players') x
    where q.chat_id = p_chat
      and q.created_at >= public.uhm_iran_week_start(now())
      and x ->> 'delta' is not null
    group by 1
  ) s
  where s.gain > 0
  order by s.gain desc, s.uid
  limit 1;

  return jsonb_build_object(
    'leaders', leaders,
    'me', me,
    'week_star', star,
    'crown', public.uhm_number_iq_crown(p_chat),
    'players', players
  );
end;
$$;

revoke all on function public.uhm_number_iq_crown(bigint) from public, anon, authenticated;
revoke all on function public.uhm_number_iq_finish(bigint, bigint, jsonb, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.uhm_number_iq_board(bigint, bigint, int) from public, anon, authenticated;
grant execute on function public.uhm_number_iq_crown(bigint) to service_role;
grant execute on function public.uhm_number_iq_finish(bigint, bigint, jsonb, jsonb, boolean) to service_role;
grant execute on function public.uhm_number_iq_board(bigint, bigint, int) to service_role;

-- ─── uhm_fun_guess without the guess-count bonuses ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_fun_guess(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint,
  p_name text,
  p_guess text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  t text;
  gg text;
  fb text := '';
  used boolean[];
  i int;
  j int;
  d char;
  win boolean := false;
  mult int;
  g_cnt int;
  skill_pts int := 0;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  participants jsonb;
  loser_ids bigint[];
  extra_notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  IF p_guess !~ '^[0-9]{4}$' THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  SELECT * INTO r
  FROM public.uhm_fun_rounds
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg AND kind = 'number'
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF r.state <> 'open' THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_view(r.id));
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE public.uhm_fun_rounds SET state = 'expired' WHERE id = r.id;
    RETURN jsonb_build_object('error', 'expired', 'round', public.uhm_fun_view(r.id));
  END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;
  t := r.secret_answer;
  gg := p_guess;
  used := ARRAY[false, false, false, false];

  FOR i IN 1..4 LOOP
    IF substr(gg, i, 1) = substr(t, i, 1) THEN
      fb := fb || 'G';
      used[i] := true;
    ELSE
      fb := fb || '.';
    END IF;
  END LOOP;

  FOR i IN 1..4 LOOP
    IF substr(fb, i, 1) = 'G' THEN CONTINUE; END IF;
    d := substr(gg, i, 1);
    FOR j IN 1..4 LOOP
      IF NOT used[j] AND substr(t, j, 1) = d THEN
        used[j] := true;
        fb := overlay(fb PLACING 'Y' FROM i);
        EXIT;
      END IF;
    END LOOP;
    IF substr(fb, i, 1) <> 'Y' THEN
      fb := overlay(fb PLACING 'X' FROM i);
    END IF;
  END LOOP;

  win := (fb = 'GGGG');
  IF win THEN
    prev_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);
  END IF;

  INSERT INTO public.uhm_fun_guesses (round_id, chat_id, user_id, user_name, guess, feedback)
  VALUES (r.id, r.chat_id, p_user, clean_name, gg, fb);

  IF win THEN
    SELECT COUNT(*)::int INTO g_cnt FROM public.uhm_fun_guesses WHERE round_id = r.id;

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        winner_id = p_user,
        winner_name = clean_name
    WHERE id = r.id;

    INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
    VALUES (r.id, r.chat_id, p_user, clean_name, 6 * mult)
    ON CONFLICT DO NOTHING;

    -- The old guess-count bonuses (sharpshooter / fast_solve) rewarded luck; skill bonuses now come from
    -- uhm_number_iq_finish (deduction, smart_solve, clue_master), judged by the Code IQ engine.

    SELECT
      COALESCE(jsonb_agg(jsonb_build_object('user_id', sub.user_id, 'name', sub.uname)), '[]'::jsonb),
      COALESCE(array_agg(sub.user_id) FILTER (WHERE sub.user_id <> p_user), ARRAY[]::bigint[])
    INTO participants, loser_ids
    FROM (
      SELECT user_id, (array_agg(user_name ORDER BY id DESC))[1] AS uname
      FROM public.uhm_fun_guesses
      WHERE round_id = r.id
      GROUP BY user_id
    ) sub;

    eng_note := public.uhm_process_engagement(
      p_chat, 'number', r.id,
      p_user, clean_name,
      loser_ids, participants, prev_weekly
    );
    IF eng_note IS NOT NULL THEN
      extra_notes := array_append(extra_notes, eng_note);
    END IF;

    IF cardinality(extra_notes) > 0 THEN
      UPDATE public.uhm_fun_rounds
      SET summary_note = array_to_string(extra_notes, E'\n')
      WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'round', public.uhm_fun_view(r.id),
    'feedback', fb,
    'guess', gg,
    'win', win
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_guess(bigint, bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_guess(bigint, bigint, bigint, bigint, text, text) TO service_role;
