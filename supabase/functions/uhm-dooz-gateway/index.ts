// Group tic-tac-toe router. All ordinary updates are forwarded to the existing analytics gateway.
const env = (n: string) => Deno.env.get(n) || '';
const BASE = env('SUPABASE_URL');
const KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const TOKEN = env('TELEGRAM_BOT_TOKEN');
const SECRET = env('TELEGRAM_WEBHOOK_SECRET');
const API = `https://api.telegram.org/bot${TOKEN}/`;

const button = (text: string, callback_data: string) => ({ text, callback_data });
const markup = (inline_keyboard: unknown[][]) => ({ inline_keyboard });
const validId = (x: unknown) => (/^\d{1,16}$/.test(String(x)) ? Number(x) : null);
const group = (chat: any) => ['group', 'supergroup'].includes(chat?.type) && Number(chat.id) < 0;
const name = (u: any) =>
  [u?.first_name, u?.last_name]
    .filter(Boolean)
    .join(' ')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 80) || 'بازیکن';

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const faNum = (n: unknown) => String(n ?? '').replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
const enDigits = (s: string) =>
  s
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660));

async function db(path: string, opt: { method?: string; body?: unknown } = {}) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, {
    method: opt.method || 'GET',
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: opt.body === undefined ? undefined : JSON.stringify(opt.body),
  });
  if (!r.ok) {
    console.error('dooz database', path, r.status);
    throw Error('database error');
  }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const rpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_dooz_${n}`, { method: 'POST', body: b });

async function enqueueCleanup(chat: number, msg: number, seconds: unknown, kind: string) {
  const sent =
    Number.isFinite(Number(seconds)) && Number(seconds) > 0
      ? new Date(Number(seconds) * 1000)
      : new Date();
  try {
    await db('rpc/uhm_cleanup_enqueue', {
      method: 'POST',
      body: { p_chat: chat, p_message: msg, p_sent_at: sent.toISOString(), p_kind: kind },
    });
  } catch (_) {
    console.error('group cleanup enqueue failed');
  }
}

async function tg(method: string, body: Record<string, any>) {
  const r = await fetch(API + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok || !data.ok) {
    if (method === 'editMessageText' && /message is not modified/i.test(data?.description || '')) {
      return null;
    }
    console.error('dooz telegram', method, r.status, data?.description || '');
    throw Error('telegram error');
  }
  if (method === 'sendMessage' && Number(body.chat_id) < 0 && Number.isSafeInteger(data.result?.message_id)) {
    await enqueueCleanup(Number(body.chat_id), data.result.message_id, data.result.date, 'bot');
  }
  return data.result;
}

async function answer(q: any, text = '', show_alert = false) {
  try {
    await tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert });
  } catch (_) {}
}

function view(g: any) {
  const a = g.x_display || g.x_name || 'بازیکن اول';
  const hasTarget = g.status === 'waiting' && g.target_user_id;
  const b = g.o_display || g.o_name || (hasTarget ? `${g.target_name || 'حریف'} (دعوت‌شده)` : 'منتظر حریف…');
  const mult = g.is_golden ? 2 : 1;

  const tags: string[] = [];
  if (g.is_golden) tags.push('✦ دور طلایی · امتیاز ۲ برابر');
  if (Number(g.stake || 0) > 0) tags.push(`⚔️ شرط دوئل: ${faNum(g.stake)} امتیاز`);
  const tagHeader = tags.length ? `\n${tags.join(' | ')}` : '';

  let status = '';
  if (g.status === 'waiting') {
    if (hasTarget) {
      status =
        `⚔️ دعوت مستقیم برای ${g.target_name || 'حریف'}!\n` +
        `تا ۹۰ ثانیه اولویت با اونه؛ بعدش هرکسی می‌تونه بیاد وسط.`;
    } else {
      status = g.summary_note
        ? `${g.summary_note}`
        : `کی پایه‌ست؟ دکمهٔ «قبول بازی» رو بزن تا شروع شه (برد +${faNum(6 * mult)} امتیاز).`;
    }
  } else if (g.status === 'playing') {
    status = `نوبت ${g.turn === 'X' ? a : b} (${g.turn === 'X' ? '✕' : '◯'})`;
  } else if (g.status === 'won') {
    const winDisp = String(g.winner_id) === String(g.x_user_id) ? a : b;
    status = `🏆 برنده: ${winDisp}${g.finish_reason === 'resigned' ? ' (حریف تسلیم شد)' : ''}`;
    if (g.summary_note) status += `\n\n${g.summary_note}`;
  } else if (g.status === 'draw') {
    status = `🤝 مساوی شد! (هر نفر +${faNum(2 * mult)} امتیاز)`;
    if (g.summary_note) status += `\n\n${g.summary_note}`;
  } else if (g.status === 'cancelled') {
    status = 'دعوت لغو شد.';
  } else {
    status = 'مهلت این دست تموم شد.';
  }

  const header = `UHM | دوز${tagHeader}\n━━━━━━━━━━━━━━\n\n✕  ${a}\n◯  ${b}\n\n${status}`;

  if (g.status === 'waiting') {
    const topRow = hasTarget
      ? [button('قبول دوئل ⚔️', `dz:join:${g.id}`), button('فعلاً نه', `dz:decline:${g.id}`)]
      : [button('قبول بازی ⚔️', `dz:join:${g.id}`)];
    return {
      text: header,
      reply_markup: markup([
        topRow,
        [button('راهنما', `dz:rules:${g.id}`), button('لغو دعوت', `dz:cancel:${g.id}`)],
      ]),
    };
  }

  const rows: any[][] = [];
  for (let row = 0; row < 3; row++) {
    const r: any[] = [];
    for (let col = 0; col < 3; col++) {
      const i = row * 3 + col;
      const c = g.board[i];
      r.push(button(c === 'X' ? '✕' : c === 'O' ? '◯' : '·', `dz:play:${g.id}:${i}`));
    }
    rows.push(r);
  }

  if (g.status === 'playing') {
    rows.push([button('تسلیم', `dz:askresign:${g.id}`), button('راهنما', `dz:rules:${g.id}`)]);
  } else {
    if (g.o_user_id && ['won', 'draw'].includes(g.status)) {
      rows.push([
        button('انتقام / دست بعد 🔄', `dz:rematch:${g.id}`),
        button('بازی شانسی 🎲', 'fun:next:random'),
      ]);
    } else {
      rows.push([
        button('دوز جدید 🔄', `dz:new:${g.id}`),
        button('بازی شانسی 🎲', 'fun:next:random'),
      ]);
    }
    rows.push([
      button('ریتینگ دوز 📊', `dz:rank:${g.id}`),
      button('لیگ هفته 🏆', 'fun:score:week'),
    ]);
  }

  return { text: header, reply_markup: markup(rows) };
}

function ratingDetails(g: any, r: any) {
  if (!r || r.rated === undefined) return '';
  if (!r.rated) return '\n\n(قبل از حرکت هر دو نفر تسلیم ثبت شد؛ بدون تغییر ریتینگ)';
  const line = (label: string, a: unknown, b: unknown) => {
    const before = Math.round(Number(a));
    const after = Math.round(Number(b));
    const change = after - before;
    return `${label}: ${faNum(before)} ← ${faNum(after)} (${change > 0 ? '+' : ''}${faNum(change)})`;
  };
  return `\n\n📈 ریتینگ دوز:\n${line('✕ ' + g.x_name, r.x_before, r.x_after)}\n${line('◯ ' + g.o_name, r.o_before, r.o_after)}`;
}

async function refresh(g: any) {
  try {
    let live = g;
    if (!live?.x_display) {
      const rows = await db(`uhm_dooz_games?id=eq.${g.id}&chat_id=eq.${g.chat_id}&select=*&limit=1`);
      if (rows?.[0]) live = { ...rows[0], x_display: g.x_display, o_display: g.o_display };
    }
    const v = view(live);
    if (['won', 'draw'].includes(live.status)) {
      try {
        const r = await rpc('rating_result', { p_game_id: live.id, p_chat: live.chat_id });
        v.text += ratingDetails(live, r);
      } catch (_) {
        console.error('rating result unavailable');
      }
    }
    await tg('editMessageText', { chat_id: live.chat_id, message_id: live.message_id, ...v });
  } catch (_) {
    console.error('dooz board update failed');
  }
}

async function sendAndAttachGame(chat: number, g: any) {
  let sent: any;
  try {
    sent = await tg('sendMessage', { chat_id: chat, ...view(g) });
    const attached = await rpc('attach', { p_id: g.id, p_chat: chat, p_message: sent.message_id });
    if (!attached) throw Error('attach failed');
  } catch (err) {
    try {
      await db(`uhm_dooz_games?id=eq.${g.id}&status=eq.waiting`, {
        method: 'PATCH',
        body: { status: 'cancelled' },
      });
    } catch (_) {}
    if (sent?.message_id) {
      try {
        await tg('editMessageText', {
          chat_id: chat,
          message_id: sent.message_id,
          text: 'ساخت بازی کامل نشد؛ یه بار دیگه امتحان کن.',
        });
      } catch (_) {}
    }
    throw err;
  }
}

async function createGame(chat: number, user: any, targetUser?: any, stake = 0) {
  const targetId =
    targetUser?.id && !targetUser.is_bot && Number(targetUser.id) !== Number(user.id)
      ? Number(targetUser.id)
      : null;
  const targetName = targetId ? name(targetUser) : null;

  const r = await rpc('create', {
    p_chat: chat,
    p_user: user.id,
    p_name: name(user),
    p_target_user: targetId,
    p_target_name: targetName,
    p_stake: stake,
  });

  if (r.error === 'already_active') {
    return tg('sendMessage', {
      chat_id: chat,
      text: 'یه دست دوز فعال یا دعوت باز تو این گروه داری؛ اول همونو تموم یا لغو کن.',
    });
  }
  if (r.error === 'insufficient_points') {
    return tg('sendMessage', {
      chat_id: chat,
      text: `برای دوئل ${faNum(r.stake)} امتیازی، حداقل ${faNum(r.stake)} امتیاز کل لازمه (موجودی الانت: ${faNum(r.have)}). می‌تونی با /dooz معمولی شروع کنی!`,
    });
  }
  if (r.error) throw Error('create failed');
  return sendAndAttachGame(chat, r.game);
}

const RULES =
  `UHM | راهنمای دوز\n━━━━━━━━━━━━━━\n\n` +
  `• دوز روی صفحهٔ ۳×۳ بین دو نفر برگزار می‌شه (شروع‌کننده ✕ و حریف ◯).\n` +
  `• برد در لیگ گروه +۶ امتیاز و مساوی +۲ امتیاز داره (در دور طلایی ۲ برابر!).\n` +
  `• دعوت مستقیم: روی پیام هرکسی ریپلای کن و بنویس /dooz تا مستقیم به دوئل دعوتش کنی.\n` +
  `• دوئل امتیازی: با دستور «/dooz 5» (بین ۱ تا ۱۰) می‌تونی سر امتیاز کل رقابت کنی!\n` +
  `• ریتینگ مهارتی (از پایهٔ ۱۰۰۰) هم جداگانه بر اساس قدرت حریف محاسبه می‌شه.`;

async function showRules(chat: number) {
  return tg('sendMessage', { chat_id: chat, text: RULES });
}

async function showRank(chat: number, user: number | null = null) {
  const result = await rpc('standings', { p_chat: chat, p_user: user, p_limit: 10 });
  const list = result.players || [];
  if (!list.length) {
    return tg('sendMessage', {
      chat_id: chat,
      text: user
        ? 'هنوز بازی تمام‌شده‌ای برات تو این گروه ثبت نشده.'
        : 'هنوز هیچ دست دوزی تو این گروه تمام نشده.',
    });
  }
  const title = user ? 'UHM | آمار دوز من' : 'UHM | ریتینگ تخصصی دوز';
  const body = list
    .map((x: any) => {
      const n = Number(x.rated_games || 0);
      const rating = n ? faNum(Math.round(Number(x.rating))) : '—';
      const mark = n < 10 ? ' (موقت)' : '';
      const badge = ['🥇', '🥈', '🥉'][Number(x.rank) - 1] || `${faNum(x.rank)}.`;
      return (
        `${badge} ${String(x.name || 'بازیکن').replace(/[\r\n]+/g, ' ').slice(0, 80)}\n` +
        `ریتینگ ${rating}${mark} · ${faNum(n)} بازی | برد ${faNum(x.wins)} · مساوی ${faNum(x.draws)} · باخت ${faNum(x.losses)}`
      );
    })
    .join('\n\n');
  return tg('sendMessage', {
    chat_id: chat,
    text: `${title}\n━━━━━━━━━━━━━━\n\n${body}\n\nکل بازی‌های گروه: ${faNum(result.finished_games)}`,
  });
}

const errors: Record<string, string> = {
  self_join: 'با خودت که نمی‌تونی دوز بزنی!',
  not_owner: 'فقط کسی که دعوت رو ساخته می‌تونه لغوش کنه.',
  not_target: 'این دکمه مخصوص کسیه که به دوئل دعوت شده.',
  not_player: 'این دست بین دو نفر دیگه در جریانه!',
  not_turn: 'الان نوبت تو نیست، صبر کن حریفت بازی کنه.',
  occupied: 'این خونه پره، یه خونهٔ خالی بزن.',
  not_waiting: 'این دعوت دیگه باز نیست.',
  not_playing: 'این بازی تموم شده.',
  expired: 'مهلت این دست تموم شده.',
};

async function callback(q: any) {
  const msgObj = q.message;
  if (!group(msgObj?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msgObj.message_id)) {
    await answer(q);
    return;
  }
  const chat = msgObj.chat.id;
  const msg = msgObj.message_id;
  const parts = String(q.data || '').split(':');
  const action = parts[1];
  const id = validId(parts[2]);

  if (action === 'rules') {
    await answer(q);
    await showRules(chat);
    return;
  }
  if (action === 'rank') {
    await answer(q);
    await showRank(chat);
    return;
  }
  if (action === 'mine') {
    await answer(q);
    await showRank(chat, q.from.id);
    return;
  }
  if (!id) {
    await answer(q);
    return;
  }

  if (action === 'askresign') {
    const rows = await db(
      `uhm_dooz_games?id=eq.${id}&chat_id=eq.${chat}&message_id=eq.${msg}&select=id,status,x_user_id,o_user_id&limit=1`,
    );
    const g = rows?.[0];
    if (!g || g.status !== 'playing') {
      await answer(q, 'این بازی دیگه فعال نیست.', true);
      return;
    }
    if (![String(g.x_user_id), String(g.o_user_id)].includes(String(q.from.id))) {
      await answer(q, errors.not_player, true);
      return;
    }
    await answer(q);
    await tg('sendMessage', {
      chat_id: chat,
      text: `${name(q.from)}، مطمئنی می‌خوای این دست رو واگذار کنی؟`,
      reply_markup: markup([
        [
          button('آره، تسلیم می‌شم', `dz:giveup:${id}:${msg}:${q.from.id}`),
          button('نه، ادامه می‌دم', `dz:keep:${id}:${q.from.id}`),
        ],
      ]),
    });
    return;
  }

  if (action === 'keep') {
    const who = validId(parts[3]);
    if (!who || String(q.from.id) !== parts[3]) {
      await answer(q, 'فقط بازیکنی که درخواست داده می‌تونه تصمیم بگیره.', true);
      return;
    }
    await answer(q, 'ایول، بازی ادامه داره!');
    try {
      await tg('deleteMessage', { chat_id: chat, message_id: msg });
    } catch (_) {}
    return;
  }

  if (action === 'giveup') {
    const original = validId(parts[3]);
    const who = validId(parts[4]);
    if (!original || !who || String(q.from.id) !== parts[4]) {
      await answer(q, 'فقط بازیکنی که درخواست داده می‌تونه تایید کنه.', true);
      return;
    }
    const r = await rpc('resign', { p_id: id, p_chat: chat, p_message: original, p_user: q.from.id });
    if (r.error) {
      await answer(q, errors[r.error] || 'امکان تسلیم نیست.', true);
      if (r.game) await refresh(r.game);
      return;
    }
    await answer(q, 'واگذاری ثبت شد.');
    await refresh(r.game);
    try {
      await tg('deleteMessage', { chat_id: chat, message_id: msg });
    } catch (_) {}
    return;
  }

  if (action === 'rematch') {
    const r = await rpc('rematch', {
      p_prev_id: id,
      p_chat: chat,
      p_user: q.from.id,
      p_name: name(q.from),
    });
    if (r.error === 'already_active') {
      await answer(q, 'الان یه بازی باز تو گروه داری؛ اول همونو تموم کن.', true);
      return;
    }
    if (r.error) {
      await answer(q, 'الان نشد بازی جدید بسازم.', true);
      return;
    }
    await answer(q, 'دعوت دور بعد فرستاده شد! ⚔️');
    await sendAndAttachGame(chat, r.game);
    return;
  }

  if (action === 'new') {
    const g = await db(
      `uhm_dooz_games?id=eq.${id}&chat_id=eq.${chat}&message_id=eq.${msg}&select=id,status&limit=1`,
    );
    if (!g?.length || !['won', 'draw', 'cancelled', 'expired'].includes(g[0].status)) {
      await answer(q, 'این دست هنوز تموم نشده!');
      return;
    }
    await answer(q, 'بزن بریم!');
    await createGame(chat, q.from);
    return;
  }

  if (!['join', 'decline', 'cancel', 'play'].includes(action)) {
    await answer(q, 'دکمه نامعتبره.');
    return;
  }

  const cell = action === 'play' && /^[0-8]$/.test(parts[3] || '') ? Number(parts[3]) : null;
  const r = await rpc('action', {
    p_id: id,
    p_chat: chat,
    p_message: msg,
    p_user: q.from.id,
    p_name: name(q.from),
    p_action: action,
    p_cell: cell,
  });

  if (r.error) {
    let msgText = errors[r.error] || 'الان نمیشه این کارو انجام داد.';
    if (r.error === 'reserved_target') {
      msgText = `این دعوت تا ${faNum(r.secs_left)} ثانیه دیگه مخصوص ${r.target_name} رزرو شده!`;
    } else if (r.error === 'insufficient_opponent_points') {
      msgText = `این دوئل روی ${faNum(r.stake)} امتیاز بسته شده (امتیاز فعلی تو: ${faNum(r.have)}).`;
    }
    await answer(q, msgText, true);
    if (r.game && ['expired', 'not_waiting', 'not_playing'].includes(r.error)) {
      await refresh(r.game);
    }
    return;
  }

  if (r.declined) {
    await answer(q, 'باشه! دعوت برای بقیهٔ بچه‌های گروه آزاد شد.');
  } else {
    await answer(q);
  }
  await refresh(r.game);
}

async function forward(update: unknown) {
  const r = await fetch(`${BASE}/functions/v1/uhm-analytics-gateway`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-telegram-bot-api-secret-token': SECRET,
    },
    body: JSON.stringify(update),
  });
  const t = await r.text();
  if (!r.ok || t === 'Error') throw Error('analytics gateway failed');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!BASE || !KEY || !TOKEN || !SECRET) return new Response('Not configured', { status: 503 });
  if (req.headers.get('x-telegram-bot-api-secret-token') !== SECRET) {
    return new Response('Unauthorized', { status: 401 });
  }

  try {
    const u = await req.json();
    const m = u.message;
    const q = u.callback_query;

    if (q?.data?.startsWith('dz:')) {
      await callback(q);
      return new Response('ok');
    }

    if (group(m?.chat) && m.from?.id && !m.from.is_bot) {
      const rawText = String(m.text || '').trim();
      const cmd = /^\/(start|dooz|rank|mystats|doozrules)(?:@UHM009_BOT)?(?:\s+([^\r\n]+))?$/i.exec(rawText);
      if (cmd) {
        const action = cmd[1].toLowerCase();
        if (action === 'start' || action === 'dooz') {
          const arg = enDigits(String(cmd[2] || '').trim());
          const stake = /^([1-9]|10)$/.test(arg) ? Number(arg) : 0;
          await createGame(m.chat.id, m.from, m.reply_to_message?.from, stake);
        } else if (action === 'rank') {
          await showRank(m.chat.id);
        } else if (action === 'mystats') {
          await showRank(m.chat.id, m.from.id);
        } else {
          await showRules(m.chat.id);
        }
        return new Response('ok');
      }
    }

    await forward(u);
    return new Response('ok');
  } catch (err) {
    console.error('dooz gateway failure', String(err));
    return new Response('Error', { status: 500 });
  }
});
