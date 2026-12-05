// Persian word-chain, speed-race, medals, live fun-reveal & quiet-group spark service.
const env = (n: string) => Deno.env.get(n) || '';
const BASE = env('SUPABASE_URL');
const KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const TOKEN = env('TELEGRAM_BOT_TOKEN');
const HOOK = env('TELEGRAM_WEBHOOK_SECRET');
const JOB = env('UHM_JOB_SECRET');
const BOTID = String(TOKEN).split(':')[0];

const text = (x: unknown) => String(x ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
const pname = (u: any) => text([u?.first_name, u?.last_name].filter(Boolean).join(' ')) || 'بازیکن';
const group = (c: any) => c && ['group', 'supergroup'].includes(c.type) && Number(c.id) < 0;
const cmd = (s: unknown, n: string) => new RegExp('^/' + n + '(?:@UHM009_BOT)?(?:\\s|$)', 'i').test(String(s || ''));
const validId = (x: unknown) => (/^[1-9]\d{0,15}$/.test(String(x)) ? Number(x) : null);

const button = (label: string, callback_data: string) => ({ text: label, callback_data });
const markup = (inline_keyboard: unknown[][]) => ({ inline_keyboard });

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const faNum = (n: unknown) => String(n ?? '').replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
const FUN_ALPHABET = 'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآائ';

async function rpc(n: string, b: Record<string, unknown> = {}) {
  const r = await fetch(`${BASE}/rest/v1/rpc/${n}`, {
    method: 'POST',
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(b),
  });
  if (!r.ok) throw Error('database ' + n + ' ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function telegram(method: string, b: Record<string, any>) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(b),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) {
    if (method === 'editMessageText' && /message is not modified/i.test(j?.description || '')) return true;
    throw Error('telegram ' + method + ' ' + r.status);
  }
  return j.result;
}

async function answer(q: any, msg = '', show_alert = false) {
  try {
    await telegram('answerCallbackQuery', { callback_query_id: q.id, text: msg, show_alert });
  } catch (_) {}
}

async function queue(chat: number, id: number, date: unknown, kind: string) {
  try {
    await rpc('uhm_cleanup_enqueue', {
      p_chat: chat,
      p_message: id,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
      p_kind: kind,
    });
  } catch (_) {
    console.error('chain cleanup enqueue failed');
  }
}

async function extendCleanup(chat: number, id: number, mins = 15) {
  try {
    await rpc('uhm_cleanup_extend', { p_chat: chat, p_message: id, p_minutes: mins });
  } catch (_) {}
}

async function send(chat: number, t: string, reply?: number, reply_markup?: unknown) {
  const m = await telegram('sendMessage', {
    chat_id: chat,
    text: t,
    ...(reply ? { reply_parameters: { message_id: reply, allow_sending_without_reply: true } } : {}),
    ...(reply_markup ? { reply_markup } : {}),
  });
  if (m?.message_id) await queue(chat, m.message_id, m.date, 'bot');
  return m;
}

async function track(round: number, chat: number, id: number, kind: string, date: unknown) {
  if (!round || !id) return;
  try {
    await rpc('uhm_chain_track_message', {
      p_round: round,
      p_chat: chat,
      p_message: id,
      p_kind: kind,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
    });
  } catch (_) {
    console.error('chain message tracking failed');
  }
}

async function sendTracked(round: number, chat: number, t: string, reply?: number) {
  const m = await send(chat, t, reply);
  if (m?.message_id) await track(round, chat, m.message_id, 'bot', m.date);
  return m;
}

async function raceTrack(id: number, chat: number, msgId: number, kind: string, date: unknown) {
  if (!id || !msgId) return;
  try {
    await rpc('uhm_race_track', {
      p_id: id,
      p_chat: chat,
      p_message: msgId,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
      p_kind: kind,
    });
  } catch (_) {
    console.error('race track failed');
  }
}

// ============================================================================
// Legacy Chain Compatibility
// ============================================================================
function resultText(r: any) {
  const scores = Array.isArray(r.scores) ? r.scores : [];
  const winner = scores.find((s: any) => s.winner);
  let out = 'UHM | نتیجهٔ زنجیرهٔ کلمات\n━━━━━━━━━━━━━━\n\n';
  if (r.reason !== 'complete') {
    out += 'بازی تمام شد؛ برای امتیاز حداقل ۲ بازیکن و ۴ کلمه لازم بود.\n';
  } else {
    out += winner ? `🏆 برنده: ${text(winner.name)}\n` : '🤝 نتیجه: مساوی\n';
  }
  if (scores.length) {
    out +=
      '\nامتیازهای این دست:\n' +
      [...scores]
        .sort((a: any, b: any) => Number(b.turns) - Number(a.turns) || Number(a.user_id) - Number(b.user_id))
        .map((s: any) => `• ${text(s.name)} · ${faNum(s.turns)} کلمه · +${faNum(s.points)} امتیاز`)
        .join('\n');
  }
  return out + `\n\nتعداد کلمه‌ها: ${faNum(r.turn_count)}`;
}

async function publish(r: any) {
  if (!r?.id || !r?.board_id) return false;
  const claimed = await rpc('uhm_chain_result_claim', { p_id: r.id });
  if (!claimed) return false;
  try {
    const m = await telegram('sendMessage', {
      chat_id: claimed.chat_id,
      text: resultText(claimed),
      reply_markup: markup([
        [button('یه دست دیگه 🔄', 'ad:race:new'), button('بازی شانسی 🎲', 'fun:next:random')],
        [button('لیگ هفته 🏆', 'fun:score:week')],
      ]),
    });
    if (!Number.isSafeInteger(m?.message_id) || !Number.isFinite(m?.date)) {
      throw Error('missing result message id or date');
    }
    const done = await rpc('uhm_chain_result_complete', {
      p_id: claimed.id,
      p_lease: claimed.lease_id,
      p_message: m.message_id,
      p_sent_at: new Date(m.date * 1000).toISOString(),
    });
    if (!done) throw Error('result acknowledgement failed');
    return true;
  } catch (e) {
    try {
      await rpc('uhm_chain_result_release', { p_id: claimed.id, p_lease: claimed.lease_id });
    } catch (_) {}
    throw e;
  }
}

async function oldPlay(m: any) {
  if (typeof m.text !== 'string') return false;
  const raw = m.text.trim();
  if (!raw || raw.startsWith('/') || /^[0-9\u06f0-\u06f9\u0660-\u0669]{4}$/.test(raw)) return false;
  const pref = raw.match(/^بات[ \t]+([^\s]+)$/u);
  const reply = m.reply_to_message;
  const replyToOurBot =
    Number.isSafeInteger(reply?.message_id) && String(reply?.from?.id || '') === BOTID && /^[1-9]\d*$/.test(BOTID);
  if (!pref && !replyToOurBot) return false;
  const word = pref ? pref[1] : raw;
  if (/^[0-9\u06f0-\u06f9\u0660-\u0669]{4}$/.test(word)) return false;
  if (!pref && !/^[\u0621-\u063a\u0641-\u064a\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u200c\u064b-\u065f\u06d6-\u06ed]+$/u.test(word)) {
    return false;
  }
  const r = await rpc('uhm_chain_play_active', {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: pname(m.from),
    p_msg: m.message_id,
    p_word: word,
  });
  if (r.error === 'not_found') return false;
  if (r.error === 'duplicate') return true;
  if (r.error === 'expired') {
    if (r.result) try { await publish(r.result); } catch (_) {}
    return true;
  }
  const errors: Record<string, string> = {
    same_player: 'الان نوبت یکی دیگه‌ست!',
    wrong_letter: `کلمه باید با «${text(r.letter)}» شروع شه.`,
    repeated: 'این کلمه همین الان گفته شد!',
    not_in_dictionary: 'این کلمه تو واژه‌نامهٔ بات نبود؛ یه کلمهٔ دیگه بگو.',
    invalid: 'کلمه نامعتبره.',
  };
  if (r.error) {
    await sendTracked(r.round_id, m.chat.id, errors[r.error] || 'ثبت کلمه نشد.', m.message_id);
    return true;
  }
  if (r.state === 'done') {
    try { await publish(r.result); } catch (_) { console.error('chain publish deferred'); }
    return true;
  }
  await sendTracked(
    r.round_id,
    m.chat.id,
    `✅ ${text(r.word)} (${faNum(r.turn_count)} از ۱۲)\nحرف بعدی: «${text(r.next_letter)}» — ریپلای کن یا بنویس «بات کلمه»`,
    m.message_id,
  );
  return true;
}

async function oldJob() {
  const expired = await rpc('uhm_chain_expire');
  const pending = await rpc('uhm_chain_pending');
  let n = 0;
  if (Array.isArray(pending)) {
    for (const r of pending) {
      try {
        if (await publish(r)) n++;
      } catch (e) {
        console.error('legacy chain publish failed', String(e));
      }
    }
  }
  return { legacy_expired: expired, legacy_published: n };
}

// ============================================================================
// Upgraded Medals Showcase (/medals)
// ============================================================================
function progressBar(cur: number, max: number) {
  const safeMax = Math.max(1, max);
  const ratio = Math.min(1, Math.max(0, cur / safeMax));
  const filled = cur > 0 && ratio < 0.2 ? 1 : Math.round(ratio * 5);
  return '▰'.repeat(filled) + '▱'.repeat(5 - filled);
}

async function medals(m: any) {
  await queue(m.chat.id, m.message_id, m.date, 'command');
  const [p, lb] = await Promise.all([
    rpc('uhm_medal_profile', { p_chat: m.chat.id, p_user: m.from.id }),
    rpc('uhm_leaderboard_view', { p_chat: m.chat.id, p_mode: 'week', p_user: m.from.id }).catch(() => null),
  ]);

  const badges: any[] = p?.achievements || [];
  const won = badges.filter((x) => x.unlocked);
  const next: string[] = [];
  for (const kind of ['dooz', 'quiz', 'word', 'number', 'chain']) {
    const b = badges.find((x) => x.kind === kind && !x.unlocked);
    if (b) {
      const cur = Math.min(Number(b.progress || 0), Number(b.threshold || 1));
      const thr = Number(b.threshold || 1);
      next.push(`${b.icon} ${b.title}  ${progressBar(cur, thr)}  ${faNum(cur)}/${faNum(thr)}`);
    }
  }

  const me = lb?.me;
  const streakLine = me
    ? `\n🔥 نوار برد فعلی: ${faNum(me.streak || 0)} · بهترین رکورد: ${faNum(me.best_streak || 0)}`
    : '';

  const t =
    `UHM | تالار افتخارات ${pname(m.from)}\n━━━━━━━━━━━━━━\n` +
    `🏅 مدال‌های بازشده: ${faNum(p.unlocked)} از ${faNum(p.total)}${streakLine}\n\n` +
    (won.length
      ? 'افتخارات تو:\n' + won.map((x) => `${x.icon} ${x.title}`).join('  ·  ')
      : 'هنوز اولین مدالت رو نگرفتی — با اولین برد باز می‌شه!') +
    `\n\n🎯 مدال‌های در دسترس بعدی (+۵ امتیاز جایزه هر مدال):\n` +
    (next.join('\n') || '👑 تمام مدال‌های گروه رو درو کردی!') +
    `\n\nباز شدن هر مدال جدید +۵ امتیاز مستقیم به جدولت اضافه می‌کنه.`;

  const sent = await send(
    m.chat.id,
    t,
    undefined,
    markup([
      [button('بازی شانسی 🎲', 'fun:next:random'), button('لیگ هفته 🏆', 'fun:score:week')],
    ]),
  );
  if (sent?.message_id) await extendCleanup(m.chat.id, sent.message_id, 12);
}

// ============================================================================
// Upgraded Speed Word Race (/chain)
// ============================================================================
function raceLobbyView(v: any) {
  const players: any[] = Array.isArray(v.players) ? v.players : [];
  const mult = v.is_golden ? 2 : 1;
  const goldLine = v.is_golden ? '\n✦ دور طلایی · امتیاز ۲ برابر!' : '';
  const namesList = players.length
    ? players.map((p, idx) => `${faNum(idx + 1)}. ${text(p.user_name)}`).join('\n')
    : 'هنوز کسی وارد نشده';

  const readyHint =
    players.length >= 2
      ? '⏳ نفرات تکمیله! تا چند ثانیه دیگه خودکار شروع می‌شه (یا بزن رو شروع فوری).'
      : 'حداقل ۱ نفر دیگه لازمه تا استارت بخوره!';

  const out =
    `UHM | مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n\n` +
    `۵ مرحلهٔ ۱۵ ثانیه‌ای · هر مرحله یه حرف اعلام می‌شه و اولین نفری که کلمهٔ درست با اون حرف بفرسته، مرحله رو می‌بره!\n` +
    `(هر مرحله +${faNum(1 * mult)} و قهرمان نهایی +${faNum(3 * mult)} امتیاز)\n\n` +
    `👥 بازیکن‌های حاضر (${faNum(players.length)} نفر):\n${namesList}\n\n` +
    `${readyHint}`;

  const rows = [
    [button('پایه‌ام! ورود ⚡', `ad:race:join:${v.id}`), button('شروع فوری 🚀', `ad:race:start:${v.id}`)],
    [button('لغو لابی', `ad:race:cancel:${v.id}`)],
  ];
  return { text: out, reply_markup: markup(rows) };
}

function racePlayingBoardText(v: any) {
  const stages: any[] = Array.isArray(v.stages) ? v.stages : [];
  const goldLine = v.is_golden ? '\n✦ دور طلایی · امتیاز ۲ برابر!' : '';
  const history = stages.length
    ? stages
        .map((s) =>
          s.winner_id
            ? `مرحله ${faNum(s.stage)} («${s.letter}»): 🏆 ${text(s.winner_name)} با «${text(s.word)}»`
            : `مرحله ${faNum(s.stage)} («${s.letter}»): بدون پاسخ درست`,
        )
        .join('\n')
    : 'مسابقه شروع شد!';

  return (
    `UHM | مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n` +
    `در حال برگزاری مرحلهٔ ${faNum(v.stage)} از ۵…\n\n` +
    `${history}\n\n` +
    `✍️ روی پیام مرحله ریپلای کن یا بنویس: بات کلمه`
  );
}

function raceResultPayload(v: any) {
  const res = v.result || {};
  const isGolden = !!(v.is_golden || res.is_golden);
  const goldLine = isGolden ? '\n✦ دور طلایی · امتیاز ۲ برابر' : '';

  if (v.state === 'cancelled') {
    return {
      text:
        `UHM | مسابقه سرعت کلمات\n━━━━━━━━━━━━━━\n\n` +
        (v.finish_reason === 'cancelled'
          ? 'لابی مسابقه توسط شروع‌کننده بسته شد.'
          : 'به خاطر نرسیدن به حدنصاب ۲ بازیکن، لابی بسته شد.'),
      reply_markup: markup([
        [button('شروع دوباره 🔄', 'ad:race:new'), button('بازی شانسی 🎲', 'fun:next:random')],
      ]),
    };
  }

  const scores: any[] = Array.isArray(res.scores) ? res.scores : [];
  const stages: any[] = Array.isArray(v.stages) ? v.stages : [];
  const champ = scores.find((s) => s.winner);
  const note = v.summary_note || res.summary_note;

  let out = `UHM | پایان مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n\n`;
  if (champ) {
    out += `🏆 قهرمان سرعت: ${text(champ.name)}\n\n`;
  } else {
    out += `🤝 رقابت بدون تک‌برنده (مساوی در صدر) تمام شد!\n\n`;
  }

  if (stages.length) {
    out +=
      stages
        .map((s) =>
          s.winner_id
            ? `• مرحله ${faNum(s.stage)} («${s.letter}»): ${text(s.winner_name)} ← ${text(s.word)}`
            : `• مرحله ${faNum(s.stage)} («${s.letter}»): —`,
        )
        .join('\n') + '\n\n';
  }

  if (scores.length) {
    out +=
      'امتیازهای ثبت‌شده:\n' +
      [...scores]
        .sort((a, b) => Number(b.round_wins) - Number(a.round_wins) || Number(b.points) - Number(a.points))
        .map((s) => `${s.winner ? '🥇' : '•'} ${text(s.name)} — ${faNum(s.round_wins)} مرحله · +${faNum(s.points)} امتیاز`)
        .join('\n');
  }

  if (note) out += `\n\n${note}`;

  return {
    text: out,
    reply_markup: markup([
      [button('یه دست دیگه 🔄', 'ad:race:new'), button('بازی شانسی 🎲', 'fun:next:random')],
      [button('لیگ هفته 🏆', 'fun:score:week')],
    ]),
  };
}

async function deliver(id: number) {
  const promptClaim = await rpc('uhm_race_prompt_claim', { p_id: id });
  if (promptClaim) {
    try {
      const letter = Array.isArray(promptClaim.letters)
        ? promptClaim.letters[Number(promptClaim.stage) - 1]
        : '';
      if (promptClaim.board_id) {
        try {
          await telegram('editMessageText', {
            chat_id: promptClaim.chat_id,
            message_id: promptClaim.board_id,
            text: racePlayingBoardText(promptClaim),
          });
        } catch (_) {}
      }
      const promptMsg = await telegram('sendMessage', {
        chat_id: promptClaim.chat_id,
        text:
          `⚡ مرحلهٔ ${faNum(promptClaim.stage)} از ۵ — حرف «${letter}»!\n` +
          `اولین کلمهٔ درست با «${letter}» برندهٔ این مرحله‌ست (۱۵ ثانیه)\n` +
          `ریپلای کن یا بنویس: بات ${letter}…`,
      });
      if (!Number.isSafeInteger(promptMsg?.message_id)) throw Error('missing stage prompt id');
      const ok = await rpc('uhm_race_prompt_complete', {
        p_id: promptClaim.id,
        p_stage: promptClaim.stage,
        p_lease: promptClaim.lease_id,
        p_message: promptMsg.message_id,
        p_sent_at: new Date((promptMsg.date || Date.now() / 1000) * 1000).toISOString(),
      });
      if (!ok) throw Error('prompt complete rejected');
      return true;
    } catch (e) {
      try {
        await rpc('uhm_race_prompt_release', { p_id: promptClaim.id, p_lease: promptClaim.lease_id });
      } catch (_) {}
      throw e;
    }
  }

  const resClaim = await rpc('uhm_race_result_claim', { p_id: id });
  if (resClaim) {
    try {
      const payload = raceResultPayload(resClaim);
      const resMsg = await telegram('sendMessage', {
        chat_id: resClaim.chat_id,
        ...payload,
      });
      if (!Number.isSafeInteger(resMsg?.message_id)) throw Error('missing race result msg id');
      const ok = await rpc('uhm_race_result_complete', {
        p_id: resClaim.id,
        p_lease: resClaim.lease_id,
        p_message: resMsg.message_id,
        p_sent_at: new Date((resMsg.date || Date.now() / 1000) * 1000).toISOString(),
      });
      if (!ok) throw Error('race result complete rejected');
      return true;
    } catch (e) {
      try {
        await rpc('uhm_race_result_release', { p_id: resClaim.id, p_lease: resClaim.lease_id });
      } catch (_) {}
      throw e;
    }
  }

  return false;
}

async function startRace(chat: number, user: any, cmdMsgId?: number, cmdDate?: unknown) {
  if (cmdMsgId) await queue(chat, cmdMsgId, cmdDate, 'command');
  const g = await rpc('uhm_race_create', {
    p_chat: chat,
    p_user: user.id,
    p_name: pname(user),
  });
  if (g?.error) {
    const errMap: Record<string, string> = {
      already_open: 'یه مسابقه سرعت همین الان تو گروه بازه! همونو ادامه بدین ⚡',
      old_game_open: 'یه بازی زنجیره همین الان فعاله؛ اول همونو تموم کنین.',
      cooldown: 'چند ثانیه صبر کن و دوباره بزن!',
    };
    return { errorText: errMap[g.error] || 'الان نشد مسابقه رو بسازم.' };
  }

  let board: any;
  try {
    board = await telegram('sendMessage', {
      chat_id: chat,
      ...raceLobbyView(g),
    });
    const ok = await rpc('uhm_race_attach', {
      p_id: g.id,
      p_chat: chat,
      p_board: board.message_id,
    });
    if (!ok) throw Error('race attach failed');
    await raceTrack(g.id, chat, board.message_id, 'bot', board.date);
    return { started: true };
  } catch (e) {
    try {
      await rpc('uhm_race_abort_unattached', { p_id: g.id, p_chat: chat });
    } catch (_) {}
    if (board?.message_id) {
      try {
        await telegram('editMessageText', {
          chat_id: chat,
          message_id: board.message_id,
          text: 'ساخت لابی کامل نشد؛ دوباره /chain رو بزن.',
        });
      } catch (_) {}
    }
    throw e;
  }
}

async function start(m: any) {
  const res = await startRace(m.chat.id, m.from, m.message_id, m.date);
  if (res?.errorText) {
    await send(m.chat.id, res.errorText, m.message_id);
  }
}

async function raceCallback(q: any) {
  const msg = q.message;
  if (!group(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }
  const chat = msg.chat.id;
  const parts = String(q.data || '').split(':');
  const act = parts[2];

  if (act === 'new') {
    const res = await startRace(chat, q.from);
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, 'لابی جدید باز شد! ⚡');
    }
    return;
  }

  const id = validId(parts[3]);
  if (!id || !['join', 'ready', 'start', 'cancel'].includes(act)) {
    await answer(q);
    return;
  }

  const r = await rpc('uhm_race_lobby', {
    p_id: id,
    p_chat: chat,
    p_board: msg.message_id,
    p_user: q.from.id,
    p_name: pname(q.from),
    p_action: act,
  });

  if (r?.error) {
    const errMap: Record<string, string> = {
      need_two: 'حداقل ۲ نفر باید تو لابی باشن تا مسابقه شروع شه!',
      owner_only: 'فعلاً فقط سازندهٔ لابی می‌تونه‌ استارت بزنه (بعد از ۲۰ ثانیه برای همه باز می‌شه).',
      full: 'ظرفیت این دست پر شده!',
      closed: 'این لابی بسته شده یا بازی شروع شده.',
      expired: 'مهلت لابی تموم شد.',
    };
    await answer(q, errMap[r.error] || 'انجام نشد.', true);
    if (r.error === 'expired') {
      try { await deliver(id); } catch (_) {}
    }
    return;
  }

  if (act === 'join' || act === 'ready') {
    await answer(q, 'رفتی تو لیست! آماده باش ⚡');
  } else if (act === 'start') {
    await answer(q, 'مسابقه شروع شد! 🚀');
  } else {
    await answer(q, 'لابی بسته شد.');
  }

  if (r.state === 'lobby') {
    try {
      await telegram('editMessageText', {
        chat_id: chat,
        message_id: msg.message_id,
        ...raceLobbyView(r),
      });
    } catch (_) {}
  } else {
    try {
      await deliver(id);
    } catch (e) {
      console.error('immediate race deliver deferred', String(e));
    }
  }
}

async function play(m: any) {
  if (typeof m.text !== 'string') return false;
  const raw = m.text.trim();
  if (
    !raw ||
    raw.startsWith('/') ||
    /^[0-9\u06f0-\u06f9\u0660-\u0669]{1,7}$/.test(raw) ||
    /^(دوئل|پین\s+راهنما|پین\s+بازی|راهنمای\s+بازی|راهنمای\s+ربات)(?:\s|$)/u.test(raw)
  ) {
    return false;
  }
  const pref = raw.match(/^بات[ \t]+([^\s]+)$/u);
  const reply = m.reply_to_message;
  const replyToOurBot =
    Number.isSafeInteger(reply?.message_id) && String(reply?.from?.id || '') === BOTID && /^[1-9]\d*$/.test(BOTID);
  if (!pref && !replyToOurBot) return false;
  const word = pref ? pref[1] : raw;
  if (/^[0-9\u06f0-\u06f9\u0660-\u0669]{4}$/.test(word)) return false;
  if (!pref && !/^[\u0621-\u063a\u0641-\u064a\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u200c\u064b-\u065f\u06d6-\u06ed]+$/u.test(word)) {
    return false;
  }

  const g = await rpc('uhm_race_active', { p_chat: m.chat.id });
  if (!g) return oldPlay(m);
  if (g.state !== 'playing') return false;

  const r = await rpc('uhm_race_guess', {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: pname(m.from),
    p_msg: m.message_id,
    p_word: word,
  });
  await raceTrack(g.id, m.chat.id, m.message_id, 'user', m.date);
  if (r.error === 'not_found') return true;

  const errors: Record<string, string> = {
    not_player: 'فقط کسایی که تو لابی وارد شدن می‌تونن تو این دست جواب بدن!',
    wait: 'صبر کن حرف بعدی اعلام شه…',
    late: 'وقت این مرحله تموم شد!',
    wrong_letter: `کلمه باید با «${text(r.letter)}» شروع شه!`,
    not_in_dictionary: 'این کلمه تو واژه‌نامه نبود؛ سریع یکی دیگه بگو!',
  };

  if (r.error && errors[r.error] && r.error !== 'wait' && (await rpc('uhm_race_feedback_allowed', { p_id: g.id, p_user: m.from.id }))) {
    try {
      const out = await telegram('sendMessage', {
        chat_id: m.chat.id,
        text: errors[r.error],
        reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
      });
      await raceTrack(g.id, m.chat.id, out.message_id, 'bot', out.date);
    } catch (_) {
      console.error('race feedback failed');
    }
  }

  if (!r.error || r.error === 'late') {
    try {
      await deliver(g.id);
    } catch (e) {
      console.error('race delivery deferred', String(e));
    }
  }
  return true;
}

// ============================================================================
// Shared Fun Round Renderer for 5s Live Reveals & Quiet-Group Golden Sparks
// ============================================================================
function splitBar(a: number, b: number) {
  const total = a + b;
  if (!total) return { bar: '▫️▫️▫️▫️▫️▫️▫️▫️', pa: 0, pb: 0 };
  const pa = Math.round((a * 100) / total);
  const pb = 100 - pa;
  const blocksA = a === 0 ? 0 : b === 0 ? 8 : Math.min(7, Math.max(1, Math.round((a * 8) / total)));
  return { bar: '🟩'.repeat(blocksA) + '🟦'.repeat(8 - blocksA), pa, pb };
}

function renderFunCard(g: any, sparkIntro = false) {
  const rows: any[][] = [];
  const mult = g.is_golden ? 2 : 1;
  const goldTag = g.is_golden ? '\n✦ دور طلایی · امتیاز ۲ برابر!' : '';
  const intro = sparkIntro ? '✦ یه چالش طلاییِ یهویی برای بچه‌های گروه!\n\n' : '';
  const noteBlock = g.summary_note ? `\n\n${g.summary_note}` : '';
  let out = '';

  if (g.kind === 'quiz') {
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: any[] = Array.isArray(g.quiz_winners) ? g.quiz_winners : [];
    out = `${intro}UHM | اطلاعات عمومی${goldTag}\n━━━━━━━━━━━━━━\n\n${g.prompt}\n\n`;
    if (g.state === 'open') {
      out += `هرکی سریع‌تر درست بزنه امتیاز بیشتری می‌گیره (${faNum(5 * mult)} / ${faNum(3 * mult)} / ${faNum(2 * mult)}).`;
      for (let i = 0; i < (g.options || []).length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${g.options[i]}`, `fun:pick:${g.id}:${i}`)]);
      }
    } else {
      out += `✅ جواب درست: ${g.answer || '—'}`;
      if (winners.length > 0) {
        const lines = winners.slice(0, 5).map((w, idx) => {
          const disp = idx === 0 && g.winner_name ? g.winner_name : w.name;
          const medal = idx === 0 ? '🏆' : idx === 1 ? '🥈' : '🥉';
          return `${medal} ${disp} (+${faNum(w.pts)})`;
        });
        out += `\n\n${lines.join('\n')}`;
      } else if (voters.length > 0) {
        out += '\n\nاین یکی رو هیچ‌کس درست نزد!';
      } else {
        out += '\n\nمهلت این سوال تموم شد.';
      }
      out += noteBlock;
    }
  } else if (g.kind === 'word') {
    const remaining = Math.max(0, 8 - Number(g.mistakes || 0));
    const hearts = '❤️'.repeat(remaining) + '🖤'.repeat(8 - remaining);
    out =
      `${intro}UHM | حدس کلمه${goldTag}\n━━━━━━━━━━━━━━\n\n` +
      `راهنما: ${g.prompt}\n` +
      `کلمه:  ${g.mask}\n\n` +
      `${hearts}  (${faNum(remaining)} فرصت)\n` +
      `حروف اشتباه: —\n\n` +
      `تکمیل کلمه +${faNum(5 * mult)} · هر حرف درست +${faNum(1 * mult)}`;
    if (g.state === 'open') {
      const indices = Array.from({ length: FUN_ALPHABET.length }, (_, i) => i).filter(
        (i) => FUN_ALPHABET.indexOf(FUN_ALPHABET[i]) === i,
      );
      let row: any[] = [];
      for (const i of indices) {
        row.push(button(FUN_ALPHABET[i], `fun:letter:${g.id}:${i}`));
        if (row.length === 6) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length) rows.push(row);
    }
  } else if (g.kind === 'either') {
    const [a, b] = g.counts || [0, 0];
    const winners: string[] = Array.isArray(g.either_winners) ? g.either_winners : [];
    const { bar, pa, pb } = splitBar(Number(a), Number(b));
    out =
      `UHM | دوراهی گروه${goldTag}\n━━━━━━━━━━━━━━\n\n«${g.options[0]}»  یا  «${g.options[1]}»؟\n\n` +
      `🟩 ${g.options[0]}: ${faNum(a)} رای (${faNum(pa)}٪)\n` +
      `🟦 ${g.options[1]}: ${faNum(b)} رای (${faNum(pb)}٪)\n` +
      `${bar}\n\n`;
    if (Number(a) + Number(b) < 2) {
      out += 'رای کافی برای امتیاز اکثریت جمع نشد.';
    } else if (Number(a) === Number(b)) {
      out += `دقیقاً مساوی شد! همه رای‌دهنده‌ها +${faNum(1 * mult)} امتیاز گرفتن.`;
    } else {
      const maj = Number(a) > Number(b) ? g.options[0] : g.options[1];
      out += `اکثریت با «${maj}» بود!`;
      if (winners.length) out += `\n+${faNum(2 * mult)} امتیاز هم‌فکری: ${winners.join('، ')}`;
    }
    out += noteBlock;
  }

  if (g.state === 'open') {
    rows.push([button('بستن دور', `fun:close:${g.id}`)]);
  } else {
    rows.push([
      button('یه دست دیگه 🔄', `fun:again:${g.kind}`),
      button('بازی شانسی 🎲', 'fun:next:random'),
    ]);
    rows.push([button('جدول این هفته 🏆', 'fun:score:week')]);
  }
  return { text: out, reply_markup: markup(rows) };
}

const DUEL_ROOM_META: Record<string, { icon: string; title: string }> = {
  dice: { icon: '🎲', title: 'تاس تلگرام' },
  rps: { icon: '✂️', title: 'سنگ‌کاغذقیچی' },
  dooz: { icon: '❌', title: 'دوز ۳×۳' },
  quiz: { icon: '⚡', title: 'کوییز سرعتی ۱ب۱' },
  number: { icon: '🔐', title: 'شکار کد ۴ رقمی' },
};

function renderTerminalDuelCard(d: any) {
  const rm = DUEL_ROOM_META[d.room] || DUEL_ROOM_META.dice;
  const stake = Number(d.stake || 0);
  const noteBlock = d.summary_note ? `\n\n${d.summary_note}` : '';
  const rows: any[][] = [];

  if (d.status === 'expired') {
    return {
      text:
        `UHM | پایان مهلت دوئل ⌛\n━━━━━━━━━━━━━━\n` +
        `مهلت این دوئل بین ${d.challenger_name} و ${d.opponent_name} تموم شد و امتیاز کسی کم نشد.`,
      reply_markup: markup([]),
    };
  }

  const cWon = Number(d.winner_id) === Number(d.challenger_id);
  const wDisp = cWon ? d.challenger_disp : d.opponent_disp;
  const lName = cWon ? d.opponent_name : d.challenger_name;

  let out =
    `UHM | نتیجه دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
    `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n\n` +
    `🏆 برنده: ${wDisp} (به خاطر اتمام وقت حرکت حریف)\n`;

  if (stake > 0) {
    out += `💰 انتقال شرط: +${faNum(stake)} امتیاز از ${lName} به حساب برنده رفت!`;
  }
  out += noteBlock;

  rows.push([
    button('انتقام با همین شرط 🔄', `duel:rematch:${d.id}`),
    button('جدول این هفته 🏆', 'fun:score:week'),
  ]);
  return { text: out, reply_markup: markup(rows) };
}

function renderGuidePayload() {
  const txt =
    `سلام بچه‌ها! 👋\n` +
    `اینجا هر وقت جمع جور بود یا حوصله‌تون سر رفت، می‌تونین هم دسته‌جمعی بازی کنین و هم سرِ امتیازاتون با هم کل‌کل و دوئل ببندین.\n\n` +
    `🎮 بازی‌های دسته‌جمعی گروه\n` +
    `• /quiz — مسابقه اطلاعات عمومی سرعتی\n` +
    `• /either — دوراهی؛ حدس بزن اکثریت با کدومه\n` +
    `• /word — حدس کلمه تیمی با راهنما\n` +
    `• /number — باز کردن قفل ۴ رقمی (فقط عدد بفرست)\n` +
    `• /chain — مسابقه سرعت کلمه‌سازی با حروف\n\n` +
    `⚔️ دوئل و شرط‌بندی دو نفره\n` +
    `رو پیام هرکسی خواستی ریپلای بزن (یا تگش کن) و بنویس «دوئل»:\n` +
    `• راحت‌ترین حالت: ریپلای رو پیام حریف + نوشتنِ «دوئل»\n` +
    `• دعوت مستقیم: دوئل @username 50  یا  دوئل تاس کل\n` +
    `تو ۵ تا روم مختلف (🎲 تاس تلگرام، ✂️ سنگ‌کاغذقیچی، ❌ دوز، ⚡ کوییز ۱ب۱ و 🔐 کد ۴ رقمی) می‌تونی روی هر مقدار امتیاز — حتی کل موجودیت — شرط ببندی!\n\n` +
    `🏆 لیگ و رکوردها\n` +
    `هر هفته از شنبه تا جمعه لیگ هفتگی داریم؛ با /score جدول و فاصله‌ت با صدر رو ببین، با /daily جایزهٔ ۳ بازی روزانه‌ت رو بگیر و با /medals مدال‌هاتو چک کن.\n\n` +
    `با دکمه‌های پایین هم هر وقت خواستی می‌تونی سریع یه دست بازی راه بندازی 👇`;

  const rows = [
    [button('بازی شانسی 🎲', 'fun:next:random'), button('کوییز سریع 🧠', 'fun:again:quiz')],
    [button('دوراهی گروه 🤔', 'fun:again:either'), button('جدول این هفته 🏆', 'fun:score:week')],
  ];
  return { text: txt, reply_markup: markup(rows) };
}

async function processFunRevealsAndSparks() {
  let revealed = 0;
  let duel_timeouts = 0;
  let guide_sent = false;
  let sparked = false;

  try {
    const due = await rpc('uhm_fun_due_reveals');
    if (Array.isArray(due)) {
      for (const g of due) {
        try {
          await telegram('editMessageText', {
            chat_id: g.chat_id,
            message_id: g.message_id,
            ...renderFunCard(g, false),
          });
          await extendCleanup(g.chat_id, g.message_id, 15);
          revealed++;
        } catch (e) {
          console.error('fun reveal edit failed', String(e));
        }
      }
    }
  } catch (e) {
    console.error('uhm_fun_due_reveals failed', String(e));
  }

  try {
    const dueDuels = await rpc('uhm_duel_due_timeouts');
    if (Array.isArray(dueDuels)) {
      for (const d of dueDuels) {
        try {
          await telegram('editMessageText', {
            chat_id: d.chat_id,
            message_id: d.message_id,
            ...renderTerminalDuelCard(d),
          });
          if (d.status === 'forfeit') {
            await extendCleanup(d.chat_id, d.message_id, 15);
          }
          duel_timeouts++;
        } catch (e) {
          console.error('duel timeout edit failed', String(e));
        }
      }
    }
  } catch (e) {
    console.error('uhm_duel_due_timeouts failed', String(e));
  }

  if (new Date().getUTCSeconds() < 6) {
    try {
      const pendingGuide = await rpc('uhm_guide_pending_auto', { p_target_version: 1 });
      if (pendingGuide?.chat_id) {
        const cid = Number(pendingGuide.chat_id);
        let msgId: number | null = null;
        let pinned = false;
        try {
          const sent = await telegram('sendMessage', {
            chat_id: cid,
            ...renderGuidePayload(),
          });
          msgId = Number.isSafeInteger(sent?.message_id) ? sent.message_id : null;
          if (msgId) {
            guide_sent = true;
            try {
              await telegram('pinChatMessage', {
                chat_id: cid,
                message_id: msgId,
                disable_notification: true,
              });
              pinned = true;
            } catch (_) {
              pinned = false;
            }
          }
        } catch (e) {
          console.error('auto guide send failed', String(e));
        }
        await rpc('uhm_guide_complete', {
          p_chat: cid,
          p_message_id: msgId,
          p_is_pinned: pinned,
          p_version: 1,
        });
      }
    } catch (e) {
      console.error('uhm_guide_pending_auto failed', String(e));
    }

    try {
      const spark = await rpc('uhm_claim_quiet_group_spark');
      if (spark?.id && spark?.chat_id) {
        let sent: any;
        try {
          sent = await telegram('sendMessage', {
            chat_id: spark.chat_id,
            ...renderFunCard(spark, true),
          });
          if (sent?.message_id) {
            await queue(spark.chat_id, sent.message_id, sent.date, 'bot');
            await extendCleanup(spark.chat_id, sent.message_id, 20);
            await rpc('uhm_fun_attach', {
              p_id: spark.id,
              p_chat: spark.chat_id,
              p_msg: sent.message_id,
            });
            sparked = true;
          }
        } catch (e) {
          try {
            await rpc('uhm_fun_cancel_unattached', { p_id: spark.id, p_chat: spark.chat_id });
          } catch (_) {}
          console.error('quiet spark send failed', String(e));
        }
      }
    } catch (e) {
      console.error('quiet spark check failed', String(e));
    }
  }

  return { fun_revealed: revealed, duel_timeouts, guide_sent, fun_sparked: sparked };
}

async function job() {
  let old: Record<string, unknown> = {};
  try {
    old = await oldJob();
  } catch (e) {
    console.error('legacy chain job failed', String(e));
  }

  await rpc('uhm_race_expire');
  const pending = await rpc('uhm_race_pending');
  let n = 0;
  if (Array.isArray(pending)) {
    for (const x of pending) {
      try {
        if (await deliver(x.id)) n++;
      } catch (e) {
        console.error('race job delivery failed', String(e));
      }
    }
  }

  const funStats = await processFunRevealsAndSparks();
  return {
    ...old,
    race_pending: Array.isArray(pending) ? pending.length : 0,
    race_delivered: n,
    ...funStats,
  };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!BASE || !KEY || !TOKEN || !HOOK || !JOB) return new Response('Not configured', { status: 503 });

  const isJob = req.headers.get('x-uhm-job-secret') === JOB;
  if (!isJob && req.headers.get('x-telegram-bot-api-secret-token') !== HOOK) {
    return new Response('Unauthorized', { status: 401 });
  }

  try {
    if (isJob) return Response.json(await job());

    const u = await req.json();
    const m = u.message;

    if (u.callback_query?.data?.startsWith('ad:race:')) {
      await raceCallback(u.callback_query);
      return Response.json({ handled: true });
    }

    if (!group(m?.chat) || !m.from?.id || m.from.is_bot || !Number.isSafeInteger(m.message_id)) {
      return Response.json({ handled: false });
    }

    if (cmd(m.text, 'chain')) {
      await start(m);
      return Response.json({ handled: true });
    }
    if (cmd(m.text, 'medals')) {
      await medals(m);
      return Response.json({ handled: true });
    }
    if (await play(m)) {
      return Response.json({ handled: true });
    }

    return Response.json({ handled: false });
  } catch (e) {
    console.error('chain service failed', String(e));
    return new Response('Error', { status: 500 });
  }
});