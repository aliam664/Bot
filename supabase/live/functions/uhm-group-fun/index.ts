// UHM group fun, 1v1 uncapped duel rooms, and smart game-group pinned guide router.
// Unhandled updates go unchanged to the existing dooz gateway.
const env = (n: string) => Deno.env.get(n) || '';
const BASE = env('SUPABASE_URL');
const KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const TOKEN = env('TELEGRAM_BOT_TOKEN');
const SECRET = env('TELEGRAM_WEBHOOK_SECRET');
const SETUP = env('UHM_FUN_SETUP_SECRET');
const API = `https://api.telegram.org/bot${TOKEN}/`;
const BOT_ID = TOKEN.includes(':') ? TOKEN.split(':')[0] : '';
const GUIDE_VERSION = 1;

const button = (text: string, callback_data: string) => ({ text, callback_data });
const markup = (inline_keyboard: unknown[][]) => ({ inline_keyboard });
const validId = (x: unknown) => (/^[0-9]{1,16}$/.test(String(x)) ? Number(x) : null);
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

const FUN_ALPHABET = 'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآائ';

const CMD_CLEANUP =
  /^\/(start|dooz|rank|mystats|doozrules|quiz|word|either|number|score|daily|duel|guide|help|pin)(?:@UHM009_BOT)?(?:\s|$)/i;
const CMD_FUN = /^\/(quiz|word|either|number|score|daily|guide|help|pin)(?:@UHM009_BOT)?(?:\s|$)/i;

const GROUP_COMMANDS = [
  { command: 'duel', description: 'دوئل و شرط‌بندی دو نفره (با ریپلای یا تگ)' },
  { command: 'quiz', description: 'مسابقه اطلاعات عمومی (چندنفره)' },
  { command: 'either', description: 'دوراهی و حدس نظر جمع' },
  { command: 'word', description: 'حدس کلمه گروهی' },
  { command: 'number', description: 'پیدا کردن کد ۴ رقمی' },
  { command: 'chain', description: 'مسابقه سرعت کلمات' },
  { command: 'dooz', description: 'دوز دو نفره آزاد' },
  { command: 'score', description: 'لیگ هفتگی و جدول امتیازها' },
  { command: 'daily', description: 'چالش روزانه و نوار برد من' },
  { command: 'medals', description: 'مدال‌ها و افتخارات من' },
  { command: 'guide', description: 'راهنمای بازی‌ها و دوئل' },
];

const ROOM_META: Record<string, { icon: string; title: string; short: string; desc: string }> = {
  dice: {
    icon: '🎲',
    title: 'تاس تلگرام',
    short: 'تاس',
    desc: 'پرتاب تاس واقعی تلگرام؛ عدد بالاتر بانک رو می‌بره (مساوی = پرتاب مجدد)',
  },
  rps: {
    icon: '✂️',
    title: 'سنگ‌کاغذقیچی',
    short: 'سنگ‌کاغذقیچی',
    desc: 'انتخاب هم‌زمان و مخفی؛ اولین نفری که ۲ دست ببره برنده است',
  },
  dooz: {
    icon: '❌',
    title: 'دوز ۳×۳',
    short: 'دوز',
    desc: 'نبرد فکری روی صفحه ۳×۳؛ شروع‌کننده به شکل شانسی تعیین می‌شه',
  },
  quiz: {
    icon: '⚡',
    title: 'کوییز سرعتی ۱ب۱',
    short: 'کوییز ۱ب۱',
    desc: 'فقط بین شما دو نفر؛ اولین کسی که ۲ سوال رو زودتر درست بزنه می‌بره',
  },
  number: {
    icon: '🔐',
    title: 'شکار کد ۴ رقمی',
    short: 'کد ۴ رقمی',
    desc: 'کد مخفی مشترک؛ هرکس زودتر قفل رو باز کنه شرط رو می‌بره',
  },
};

const RPS_SHORT: Record<string, string> = { r: '🪨', p: '📄', s: '✂️' };

async function db(path: string, opt: { method?: string; body?: unknown } = {}) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, {
    method: opt.method || 'GET',
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
    },
    body: opt.body === undefined ? undefined : JSON.stringify(opt.body),
  });
  if (!r.ok) {
    console.error('fun database', path, r.status);
    throw Error('database error');
  }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const funRpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_fun_${n}`, { method: 'POST', body: b });

const duelRpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_duel_${n}`, { method: 'POST', body: b });

async function syncMember(chat: number, user: any) {
  if (!user?.id || user.is_bot || chat >= 0) return;
  try {
    await db('rpc/uhm_sync_member', {
      method: 'POST',
      body: {
        p_chat: chat,
        p_user: user.id,
        p_username: user.username || null,
        p_name: name(user),
      },
    });
  } catch (_) {}
}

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

async function extendCleanup(chat: number, msg: number, mins = 15) {
  try {
    await db('rpc/uhm_cleanup_extend', {
      method: 'POST',
      body: { p_chat: chat, p_message: msg, p_minutes: mins },
    });
  } catch (_) {}
}

async function tg(
  method: string,
  body: Record<string, any>,
  opts: { skipCleanup?: boolean } = {},
) {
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
    console.error('fun telegram', method, r.status, data?.description || '');
    throw Error(`telegram ${r.status}: ${data?.description || 'error'}`);
  }
  if (
    !opts.skipCleanup &&
    (method === 'sendMessage' || method === 'sendDice') &&
    Number(body.chat_id) < 0 &&
    Number.isSafeInteger(data.result?.message_id)
  ) {
    await enqueueCleanup(Number(body.chat_id), data.result.message_id, data.result.date, 'bot');
  }
  return data.result;
}

async function answer(q: any, text = '', show_alert = false) {
  try {
    await tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert });
  } catch (_) {}
}

const feedbackSquares = (fb: unknown) =>
  String(fb)
    .split('')
    .map((c) => (c === 'G' ? '🟩' : c === 'Y' ? '🟨' : c === 'X' ? '⬜' : '·'))
    .join('');

function splitBar(a: number, b: number) {
  const total = a + b;
  if (!total) return { bar: '▫️▫️▫️▫️▫️▫️▫️▫️', pa: 0, pb: 0 };
  const pa = Math.round((a * 100) / total);
  const pb = 100 - pa;
  const blocksA = a === 0 ? 0 : b === 0 ? 8 : Math.min(7, Math.max(1, Math.round((a * 8) / total)));
  const bar = '🟩'.repeat(blocksA) + '🟦'.repeat(8 - blocksA);
  return { bar, pa, pb };
}

// ============================================================================
// Human-Written Pinned Game-Group Guide
// ============================================================================

function renderGuidePayload() {
  const text =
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
  return { text, reply_markup: markup(rows) };
}

const guideCheckedChats = new Set<number>();

async function ensureGroupGuide(chat: number, force = false): Promise<{ sent: boolean; pinned: boolean }> {
  if (!force && guideCheckedChats.has(chat)) return { sent: false, pinned: false };
  guideCheckedChats.add(chat);

  try {
    const claim = await db('rpc/uhm_guide_claim', {
      method: 'POST',
      body: { p_chat: chat, p_target_version: GUIDE_VERSION, p_force: force },
    });
    if (!claim?.should_send) return { sent: false, pinned: false };

    const payload = renderGuidePayload();
    let msgId: number | null = validId(claim.prev_message_id);
    let editedExisting = false;

    if (force && msgId) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msgId, ...payload }, { skipCleanup: true });
        editedExisting = true;
      } catch (_) {
        msgId = null;
      }
    } else {
      msgId = null;
    }

    if (!editedExisting) {
      const sent = await tg('sendMessage', { chat_id: chat, ...payload }, { skipCleanup: true });
      msgId = sent?.message_id || null;
    }

    let pinned = false;
    if (msgId) {
      try {
        await tg(
          'pinChatMessage',
          { chat_id: chat, message_id: msgId, disable_notification: true },
          { skipCleanup: true },
        );
        pinned = true;
      } catch (_) {
        pinned = false;
      }
    }

    await db('rpc/uhm_guide_complete', {
      method: 'POST',
      body: {
        p_chat: chat,
        p_message_id: msgId,
        p_is_pinned: pinned,
        p_version: GUIDE_VERSION,
      },
    });
    return { sent: true, pinned };
  } catch (e) {
    console.error('ensureGroupGuide error', String(e));
    return { sent: false, pinned: false };
  }
}

async function isChatAdmin(chat: number, userId: number): Promise<boolean> {
  try {
    const cm = await tg('getChatMember', { chat_id: chat, user_id: userId }, { skipCleanup: true });
    return ['creator', 'administrator'].includes(cm?.status || '');
  } catch (_) {
    return false;
  }
}

async function handleGuideCommand(m: any, wantsPin: boolean) {
  const chat = m.chat.id;
  if (wantsPin) {
    const admin = await isChatAdmin(chat, m.from.id);
    if (!admin) {
      await tg('sendMessage', {
        chat_id: chat,
        text: 'فقط ادمین‌های گروه می‌تونن پیام راهنما رو پین یا آپدیت کنن. (برای دیدن راهنما /guide رو بزن)',
      });
      return;
    }
    const res = await ensureGroupGuide(chat, true);
    if (res.sent && !res.pinned) {
      await tg('sendMessage', {
        chat_id: chat,
        text: 'راهنمای بازی فرستاده شد؛ برای اینکه بالای گروه پین بشه، دسترسی «Pin Messages» رو برای ربات روشن کن.',
      });
    }
    return;
  }

  const sent = await tg('sendMessage', { chat_id: chat, ...renderGuidePayload() });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 10);
}

// ============================================================================
// 1v1 Duel & Uncapped Betting Engine
// ============================================================================

function stakeLine(d: any) {
  const s = Number(d.stake || 0);
  if (s <= 0) return '🤝 نوع دوئل: کل‌کل افتخاری (بدون کسر امتیاز)';
  return `💰 شرط هر نفر: ${faNum(s)} امتیاز  ·  بانک وسط: ${faNum(s * 2)} امتیاز`;
}

function buildStakePresets(maxStake: number, currentStake: number) {
  const candidates = [5, 10, 25, 50, 100, 250, 500, 1000].filter((x) => x < maxStake);
  const picked = candidates.slice(0, 4);
  const buttons: any[] = [];
  if (maxStake === 0) {
    buttons.push(button(`${currentStake === 0 ? '✓ ' : ''}کل‌کل افتخاری (۰)`, `duel:cfg:stake:0`));
  } else {
    for (const v of picked) {
      buttons.push(button(`${currentStake === v ? '✓ ' : ''}${faNum(v)}`, `duel:cfg:stake:${v}`));
    }
    buttons.push(
      button(
        `${currentStake === maxStake ? '✓ ' : ''}🔥 کل موجودی (${faNum(maxStake)})`,
        `duel:cfg:allin:max`,
      ),
    );
  }
  const rows: any[][] = [];
  for (let i = 0; i < buttons.length; i += 3) {
    rows.push(buttons.slice(i, i + 3));
  }
  return rows;
}

function duelView(d: any) {
  const rm = ROOM_META[d.room] || ROOM_META.dice;
  const id = d.id;
  const stake = Number(d.stake || 0);
  const st = d.state || {};
  const rows: any[][] = [];
  const noteBlock = d.summary_note ? `\n\n${d.summary_note}` : '';
  let text = '';

  if (d.status === 'setup') {
    const maxS = Number(d.max_stake ?? 0);
    const oBalText =
      d.o_avail !== null && d.o_avail !== undefined
        ? `${faNum(d.o_avail)} امتیاز`
        : 'بررسی موقع قبول دوئل';

    text =
      `UHM | تنظیم دوئل دو نفره ⚔️\n━━━━━━━━━━━━━━\n` +
      `👤 دعوت‌کننده: ${d.challenger_disp}\n` +
      `🎯 حریف انتخابی: ${d.opponent_disp}\n\n` +
      `💳 موجودی تو: ${faNum(d.c_avail ?? 0)} امتیاز · موجودی حریف: ${oBalText}\n` +
      `${rm.icon} روم انتخاب‌شده: ${rm.title}\n` +
      `«${rm.desc}»\n\n` +
      `${stakeLine(d)}\n` +
      `(می‌تونی از دکمه‌ها انتخاب کنی یا همین‌جا عدد دلخواهت رو تایپ کنی!)`;

    rows.push([
      button(`${d.room === 'dice' ? '✓ ' : ''}🎲 تاس`, `duel:cfg:${id}:room:dice`),
      button(`${d.room === 'rps' ? '✓ ' : ''}✂️ سنگ‌کاغذقیچی`, `duel:cfg:${id}:room:rps`),
    ]);
    rows.push([
      button(`${d.room === 'dooz' ? '✓ ' : ''}❌ دوز`, `duel:cfg:${id}:room:dooz`),
      button(`${d.room === 'quiz' ? '✓ ' : ''}⚡ کوییز ۱ب۱`, `duel:cfg:${id}:room:quiz`),
      button(`${d.room === 'number' ? '✓ ' : ''}🔐 کد ۴ رقمی`, `duel:cfg:${id}:room:number`),
    ]);

    const presetRows = buildStakePresets(maxS, stake).map((r) =>
      r.map((b: any) => {
        const tail = String(b.callback_data).replace('duel:cfg:', '');
        return button(b.text, `duel:cfg:${id}:${tail}`);
      }),
    );
    rows.push(...presetRows);

    rows.push([
      button(
        stake > 0 ? `ارسال دعوت دوئل (${faNum(stake)} امتیاز) ⚔️` : 'ارسال دعوت کل‌کل ⚔️',
        `duel:cfg:${id}:send:1`,
      ),
    ]);
    rows.push([button('انصراف', `duel:cfg:${id}:cancel:1`)]);
    return { text, reply_markup: markup(rows) };
  }

  if (d.status === 'waiting') {
    const mentionTag =
      d.opponent_username && !String(d.opponent_name || '').startsWith('@')
        ? `${d.opponent_disp} (@${d.opponent_username})`
        : d.opponent_disp;

    text =
      `UHM | دعوت به دوئل ⚔️\n━━━━━━━━━━━━━━\n` +
      `${d.challenger_disp} رسماً ${mentionTag} رو به دوئل دعوت کرد!\n\n` +
      `${rm.icon} روم بازی: ${rm.title}\n` +
      `📌 قانون: ${rm.desc}\n` +
      `${stakeLine(d)}\n\n` +
      `فقط ${d.opponent_name} می‌تونه این شرط رو قبول یا رد کنه:`;

    rows.push([
      button(
        stake > 0 ? `قبول شرط (${faNum(stake)} امتیاز) ⚔️` : 'قبول دوئل ⚔️',
        `duel:resp:${id}:accept`,
      ),
      button('فعلاً نه 🏳️', `duel:resp:${id}:decline`),
    ]);
    rows.push([button('لغو دعوت (سازنده)', `duel:resp:${id}:cancel`)]);
    return { text, reply_markup: markup(rows) };
  }

  if (d.status === 'playing') {
    const head =
      `UHM | دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
      `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n` +
      `${stakeLine(d)}\n\n`;

    if (d.room === 'dice') {
      const rnd = Number(st.round || 1);
      const hist: any[] = Array.isArray(st.history) ? st.history : [];
      text = head;
      if (hist.length > 0) {
        const last = hist[hist.length - 1];
        text += `🔄 راند قبل هر دو ${faNum(last.c)} آوردن! رفتیم راند تساوی‌شکن ${faNum(rnd)}:\n\n`;
      }
      const cStatus =
        st.c_roll != null
          ? `🎲 عدد ${faNum(st.c_roll)}`
          : st.c_rolling
            ? '🎲 در حال چرخش...'
            : '⏳ هنوز تاس ننداخته';
      const oStatus =
        st.o_roll != null
          ? `🎲 عدد ${faNum(st.o_roll)}`
          : st.o_rolling
            ? '🎲 در حال چرخش...'
            : '⏳ هنوز تاس ننداخته';

      text +=
        `• ${d.challenger_name}: ${cStatus}\n` +
        `• ${d.opponent_name}: ${oStatus}\n\n` +
        `دکمهٔ زیر رو بزن تا تاس واقعی تلگرام برات پرتاب بشه:`;

      rows.push([button('🎲 پرتاب تاس من!', `duel:roll:${id}`)]);
      rows.push([button('تسلیم شدن 🏳️', `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: markup(rows) };
    }

    if (d.room === 'rps') {
      const cSc = Number(st.c_score || 0);
      const oSc = Number(st.o_score || 0);
      const hist: any[] = Array.isArray(st.history) ? st.history : [];
      text =
        head +
        `📊 نتیجه دست‌ها (تا ۲ برد):  ${d.challenger_name} ${faNum(cSc)} — ${faNum(oSc)} ${d.opponent_name}\n`;

      if (hist.length > 0) {
        const lines = hist.slice(-3).map((h) => {
          const res =
            h.w === 't' ? 'مساوی' : h.w === 'c' ? `برد ${d.challenger_name}` : `برد ${d.opponent_name}`;
          return `دست ${faNum(h.r)}: ${RPS_SHORT[h.c] || ''} در برابر ${RPS_SHORT[h.o] || ''} ← ${res}`;
        });
        text += `\n${lines.join('\n')}\n`;
      }

      text +=
        `\nوضعیت دست ${faNum(st.round || 1)}:\n` +
        `• ${d.challenger_name}: ${st.c_locked ? '✅ انتخابش قفل شد' : '⏳ در حال انتخاب...'}\n` +
        `• ${d.opponent_name}: ${st.o_locked ? '✅ انتخابش قفل شد' : '⏳ در حال انتخاب...'}`;

      rows.push([
        button('🪨 سنگ', `duel:play:${id}:rps:r`),
        button('📄 کاغذ', `duel:play:${id}:rps:p`),
        button('✂️ قیچی', `duel:play:${id}:rps:s`),
      ]);
      rows.push([button('تسلیم شدن 🏳️', `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: markup(rows) };
    }

    if (d.room === 'dooz') {
      const brd = String(st.board || '.........');
      const xIsC = Boolean(st.x_is_challenger);
      const xName = xIsC ? d.challenger_name : d.opponent_name;
      const oName = xIsC ? d.opponent_name : d.challenger_name;
      const turnName = st.turn === 'X' ? xName : oName;
      const turnSym = st.turn === 'X' ? '❌' : '⭕';

      text =
        head +
        `❌ بازیکن اول: ${xName}\n` +
        `⭕ بازیکن دوم: ${oName}\n\n` +
        `👈 نوبت حرکت: ${turnName} (${turnSym})`;

      for (let r = 0; r < 3; r++) {
        const row: any[] = [];
        for (let c = 0; c < 3; c++) {
          const idx = r * 3 + c;
          const ch = brd[idx];
          const lbl = ch === 'X' ? '❌' : ch === 'O' ? '⭕' : '▫️';
          row.push(button(lbl, `duel:play:${id}:cell:${idx}`));
        }
        rows.push(row);
      }
      rows.push([button('تسلیم شدن 🏳️', `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: markup(rows) };
    }

    if (d.room === 'quiz') {
      const cSc = Number(st.c_score || 0);
      const oSc = Number(st.o_score || 0);
      const opts: string[] = Array.isArray(st.options) ? st.options : [];
      const missNotes: string[] = [];
      if (st.c_missed) missNotes.push(`❌ ${d.challenger_name} این سوال رو اشتباه زد`);
      if (st.o_missed) missNotes.push(`❌ ${d.opponent_name} این سوال رو اشتباه زد`);

      text =
        head +
        `📊 امتیاز (تا ۲ برد):  ${d.challenger_name} ${faNum(cSc)} — ${faNum(oSc)} ${d.opponent_name}\n\n` +
        `❓ سوال ${faNum(st.q_num || 1)}:\n${st.question || ''}` +
        (missNotes.length ? `\n\n${missNotes.join('\n')}` : '');

      for (let i = 0; i < opts.length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${opts[i]}`, `duel:play:${id}:qpick:${i}`)]);
      }
      rows.push([button('تسلیم شدن 🏳️', `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: markup(rows) };
    }

    const gs: any[] = Array.isArray(st.guesses) ? st.guesses : [];
    const shown = gs.slice(-8);
    text =
      head +
      `یه کد ۴ رقمی مخفی انتخاب شده (${faNum(16 - gs.length)} فرصت باقی‌مانده).\n` +
      `فقط ${d.challenger_name} و ${d.opponent_name} می‌تونن همین‌جا عدد ۴ رقمی بفرستن!\n` +
      `(🟩 رقم و جای درست · 🟨 رقم درست، جای اشتباه)\n`;

    if (shown.length > 0) {
      text +=
        `\nآخرین حدس‌ها:\n` +
        shown
          .map(
            (g) =>
              `${feedbackSquares(g.squares)}  ${faNum(String(g.digits).split('').join(' '))}  ·  ${g.name}`,
          )
          .join('\n');
    }
    rows.push([button('تسلیم شدن 🏳️', `duel:play:${id}:forfeit:1`)]);
    return { text, reply_markup: markup(rows) };
  }

  if (d.status === 'declined') {
    text =
      `UHM | دوئل رد شد 🏳️\n━━━━━━━━━━━━━━\n` +
      `${d.opponent_disp} فعلاً دعوت دوئل ${d.challenger_disp} رو قبول نکرد.`;
    return { text, reply_markup: markup([]) };
  }

  if (d.status === 'cancelled') {
    text = `این دعوت دوئل لغو شد.`;
    return { text, reply_markup: markup([]) };
  }

  if (d.status === 'expired') {
    text =
      `UHM | پایان مهلت دوئل ⌛\n━━━━━━━━━━━━━━\n` +
      `مهلت این دوئل بین ${d.challenger_name} و ${d.opponent_name} تموم شد و امتیاز کسی کم نشد.`;
    return { text, reply_markup: markup([]) };
  }

  const cWon = Number(d.winner_id) === Number(d.challenger_id);
  const wDisp = cWon ? d.challenger_disp : d.opponent_disp;
  const lName = cWon ? d.opponent_name : d.challenger_name;

  text =
    `UHM | نتیجه دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
    `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n\n`;

  if (d.room === 'dice' && Array.isArray(st.history) && st.history.length > 0) {
    const last = st.history[st.history.length - 1];
    text += `🎲 تاس نهایی: ${d.challenger_name} (${faNum(last.c)}) — ${d.opponent_name} (${faNum(last.o)})\n\n`;
  } else if (d.room === 'rps') {
    text += `📊 نتیجه دست‌ها: ${d.challenger_name} ${faNum(st.c_score || 0)} — ${faNum(st.o_score || 0)} ${d.opponent_name}\n\n`;
  } else if (d.room === 'quiz') {
    text += `📊 نتیجه کوییز: ${d.challenger_name} ${faNum(st.c_score || 0)} — ${faNum(st.o_score || 0)} ${d.opponent_name}\n\n`;
  } else if (d.room === 'number' && st.secret) {
    text += `🔓 کد مخفی: ${faNum(st.secret)}\n\n`;
  }

  if (d.status === 'draw') {
    text += `🤝 بازی مساوی تموم شد! شرط هر دو نفر بدون کسر امتیاز برگشت.`;
  } else if (d.status === 'forfeit') {
    const reason = st.timeout_forfeit ? 'به خاطر اتمام وقت حرکت حریف' : 'با تسلیم شدن حریف';
    text += `🏆 برنده: ${wDisp} (${reason})\n`;
    if (stake > 0) {
      text += `💰 انتقال شرط: +${faNum(stake)} امتیاز از ${lName} به حساب برنده رفت!`;
    }
  } else {
    text += `🏆 برندهٔ دوئل: ${wDisp}\n`;
    if (stake > 0) {
      text += `💰 جایزه: +${faNum(stake)} امتیاز خالص از ${lName} گرفت! (بانک ${faNum(stake * 2)} امتیازی)`;
    }
  }

  text += noteBlock;

  rows.push([
    button('انتقام با همین شرط 🔄', `duel:rematch:${id}`),
    button('جدول این هفته 🏆', 'fun:score:week'),
  ]);
  return { text, reply_markup: markup(rows) };
}

function parseDuelMessage(m: any) {
  const raw = String(m.text || '').trim();
  if (!raw) return null;

  const isSlash = /^\/duel(?:@UHM009_BOT)?(?:\s|$)/i.test(raw);
  const isFaWord = /^دوئل(?:\s|$)/.test(raw);
  if (!isSlash && !isFaWord) return null;

  const rest = isSlash
    ? raw.replace(/^\/duel(?:@UHM009_BOT)?/i, '').trim()
    : raw.replace(/^دوئل/, '').trim();

  const replyMsg =
    m.reply_to_message && !m.reply_to_message.forum_topic_created ? m.reply_to_message : null;
  const replyFrom = replyMsg?.from;

  let oppId: number | null = null;
  let oppName: string | null = null;
  let oppUsername: string | null = null;

  const entities: any[] = Array.isArray(m.entities) ? m.entities : [];
  for (const ent of entities) {
    if (ent?.type === 'text_mention' && ent.user?.id && !ent.user.is_bot) {
      oppId = Number(ent.user.id);
      oppName = name(ent.user);
      oppUsername = ent.user.username || null;
      break;
    }
  }

  const mentionMatch = rest.match(/@([A-Za-z0-9_]{4,32})/);
  if (!oppId && mentionMatch && mentionMatch[1].toLowerCase() !== 'uhm009_bot') {
    oppUsername = mentionMatch[1];
  }

  if (!oppId && !oppUsername && replyFrom?.id) {
    if (replyFrom.is_bot || (BOT_ID && String(replyFrom.id) === BOT_ID)) {
      return { errorText: 'با ربات که نمی‌شه شرط ببندی! رو پیام یکی از بچه‌های گروه ریپلای بزن.' };
    }
    oppId = Number(replyFrom.id);
    oppName = name(replyFrom);
    oppUsername = replyFrom.username || null;
  }

  const cleaned = enDigits(rest.replace(/@[A-Za-z0-9_]{4,32}/g, ' '))
    .replace(/[،,\-_:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let room: string | null = null;
  if (/(^|\s)(تاس|dice)(\s|$)/i.test(cleaned)) room = 'dice';
  else if (/(^|\s)(سنگ|کاغذ|قیچی|سنگ‌کاغذقیچی|rps)(\s|$)/i.test(cleaned)) room = 'rps';
  else if (/(^|\s)(دوز|dooz|xo)(\s|$)/i.test(cleaned)) room = 'dooz';
  else if (/(^|\s)(کوییز|سوال|اطلاعات|quiz)(\s|$)/i.test(cleaned)) room = 'quiz';
  else if (/(^|\s)(کد|عدد|ارقام|number)(\s|$)/i.test(cleaned)) room = 'number';

  const allIn = /(^|\s)(کل|همه|آل\s*این|آل‌این|all|allin|max)(\s|$)/i.test(cleaned);
  let stake: number | null = null;
  const numMatch = cleaned.match(/(?:^|\s)(\d{1,7})(?:\s|$)/);
  if (!allIn && numMatch) {
    stake = Number(numMatch[1]);
  }

  if (!isSlash && !oppId && !oppUsername) {
    const words = cleaned ? cleaned.split(' ') : [];
    const looksLikeCommand = words.length === 0 || (words.length <= 2 && (room !== null || allIn || stake !== null));
    if (!looksLikeCommand) return null;
  }

  return {
    isCommand: true,
    oppId,
    oppName,
    oppUsername,
    room,
    stake,
    allIn,
  };
}

function duelErrorText(r: any): string {
  if (!r?.error) return '';
  switch (r.error) {
    case 'missing_target':
      return 'برای شروع دوئل شرطی، یا روی پیام حریفت ریپلای بزن و بنویس «دوئل»، یا تگش کن (مثلاً: دوئل @username 25).';
    case 'self_duel':
      return 'با خودت که نمی‌شه دوئل ببندی! رو پیام یکی دیگه ریپلای بزن یا تگش کن.';
    case 'already_playing':
      return 'یه دوئل فعال همین الان وسط بازیه؛ اول همونو تموم کن!';
    case 'zero_balance_allin':
      if (Number(r.c_avail || 0) <= 0) {
        return 'موجودی فعلیت ۰ امتیازه! اول تو بازی‌های گروهی (/quiz یا /either) چند امتیاز جمع کن تا بشه شرط بست.';
      }
      return `موجودی فعلی ${r.opp_name || 'حریفت'} ۰ امتیازه و نمی‌شه روش شرطِ کل موجودی بست!`;
    case 'challenger_insufficient':
      return `موجودی آزادت الان ${faNum(r.c_avail ?? 0)} امتیازه؛ نمی‌تونی روی بیشتر از اون شرط ببندی!`;
    case 'opponent_insufficient':
      return `${r.opp_name || 'حریفت'} الان ${faNum(r.o_avail ?? 0)} امتیاز آزاد داره؛ بیشترین شرط مشترک‌تون ${faNum(r.o_avail ?? 0)} امتیازه!`;
    case 'invalid_stake':
      return 'مقدار شرط نامعتبره؛ یه عدد درست بنویس.';
    default:
      return 'الان نشد دوئل رو باز کنم؛ یه بار دیگه امتحان کن.';
  }
}

async function duelStart(m: any, parsed: any) {
  const chat = m.chat.id;
  await enqueueCleanup(chat, m.message_id, m.date, 'command');

  if (parsed.errorText) {
    await tg('sendMessage', { chat_id: chat, text: parsed.errorText });
    return;
  }

  if (!parsed.oppId && !parsed.oppUsername) {
    await tg('sendMessage', {
      chat_id: chat,
      text: 'برای شروع دوئل شرطی، روی پیام حریفت ریپلای بزن و بنویس «دوئل» یا تگش کن (مثلاً: دوئل @username 25).',
    });
    return;
  }

  const r = await duelRpc('create', {
    p_chat: chat,
    p_challenger_id: m.from.id,
    p_challenger_name: name(m.from),
    p_challenger_username: m.from.username || null,
    p_opponent_id: parsed.oppId,
    p_opponent_name: parsed.oppName,
    p_opponent_username: parsed.oppUsername,
    p_room: parsed.room,
    p_stake: parsed.stake,
    p_all_in: Boolean(parsed.allIn),
  });

  if (r?.error) {
    await tg('sendMessage', { chat_id: chat, text: duelErrorText(r) });
    return;
  }

  const duel = r.duel;
  let sent: any;
  try {
    sent = await tg('sendMessage', { chat_id: chat, ...duelView(duel) });
    const ok = await duelRpc('attach', { p_id: duel.id, p_chat: chat, p_msg: sent.message_id });
    if (!ok) throw Error('duel attach failed');
    await ensureGroupGuide(chat, false);
  } catch (e) {
    try {
      await duelRpc('cancel_unattached', { p_id: duel.id, p_chat: chat });
    } catch (_) {}
    if (sent?.message_id) {
      try {
        await tg('editMessageText', {
          chat_id: chat,
          message_id: sent.message_id,
          text: 'ساخت دوئل کامل نشد؛ دوباره امتحان کن.',
        });
      } catch (_) {}
    }
    throw e;
  }
}

async function duelCallback(q: any) {
  const msg = q.message;
  if (!group(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }

  const chat = msg.chat.id;
  await syncMember(chat, q.from);
  const parts = String(q.data || '').split(':');
  const kind = parts[1];

  if (kind === 'cfg') {
    const id = validId(parts[2]);
    const act = parts[3] || '';
    const val = parts[4] || '';
    if (!id) return await answer(q);

    const r = await duelRpc('configure', {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_action: act,
      p_value: val,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        challenger_only: 'فقط سازندهٔ دوئل می‌تونه تنظیماتش رو تغییر بده!',
        expired: 'مهلت تنظیم این دوئل تموم شده.',
        not_setup: 'این دوئل دیگه از حالت تنظیم خارج شده.',
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      if (r.duel) {
        try {
          await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) {}
      }
      return;
    }

    const toast =
      act === 'send'
        ? 'دعوت دوئل فرستاده شد! منتظر جواب حریفت بمون ⚔️'
        : act === 'cancel'
          ? 'دوئل لغو شد.'
          : 'آپدیت شد ✓';
    await answer(q, toast);
    if (r?.duel) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
      } catch (_) {}
    }
    return;
  }

  if (kind === 'resp') {
    const id = validId(parts[2]);
    const act = parts[3] || '';
    if (!id || !['accept', 'decline', 'cancel'].includes(act)) return await answer(q);

    const r = await duelRpc('respond', {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_name: name(q.from),
      p_username: q.from.username || null,
      p_action: act,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_target: `این دعوت فقط مخصوص ${r.opp_name || 'حریف انتخاب‌شده'} است!`,
        challenger_only: 'فقط دعوت‌کننده می‌تونه دعوت رو لغو کنه.',
        expired: 'مهلت قبول این دوئل تموم شده.',
        not_waiting: 'این دعوت دیگه باز نیست.',
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      if (r.duel) {
        try {
          await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) {}
      }
      return;
    }

    const toast =
      act === 'accept'
        ? 'شرط بسته شد! بازی شروع شد 🔥'
        : act === 'decline'
          ? 'دعوت دوئل رو رد کردی.'
          : 'دعوت لغو شد.';
    await answer(q, toast);
    if (r?.duel) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
      } catch (_) {}
    }
    return;
  }

  if (kind === 'roll') {
    const id = validId(parts[2]);
    if (!id) return await answer(q);

    const claim = await duelRpc('claim_roll', {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
    });

    if (claim?.error) {
      const map: Record<string, string> = {
        not_participant: 'این تاس فقط مخصوص دو نفرِ داخل دوئله!',
        already_rolled: 'تاست رو تو این راند انداختی؛ منتظر حریفت بمون!',
        not_playing: 'این دوئل تموم شده.',
      };
      await answer(q, map[claim.error] || 'الان نشد تاس بریزی.', claim.error === 'not_participant');
      if (claim.duel) {
        try {
          await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(claim.duel) });
        } catch (_) {}
      }
      return;
    }

    await answer(q, '🎲 تاست رفت هوا!');

    let diceMsg: any;
    try {
      diceMsg = await tg('sendDice', { chat_id: chat, emoji: '🎲' });
    } catch (e) {
      await duelRpc('release_roll', { p_id: id, p_chat: chat, p_user: q.from.id });
      throw e;
    }

    const val = Number(diceMsg?.dice?.value || (Math.floor(Math.random() * 6) + 1));
    const rec = await duelRpc('record_roll', {
      p_id: id,
      p_chat: chat,
      p_user: q.from.id,
      p_value: val,
    });

    const waitMs = rec?.phase === 'waiting_other' ? 2600 : 3300;
    await new Promise((res) => setTimeout(res, waitMs));

    if (rec?.duel) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(rec.duel) });
        if (rec.phase === 'finished') await extendCleanup(chat, msg.message_id, 15);
      } catch (_) {}
    }
    return;
  }

  if (kind === 'play') {
    const id = validId(parts[2]);
    const act = parts[3] || '';
    const val = parts[4] || '';
    if (!id) return await answer(q);

    const r = await duelRpc('play', {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_name: name(q.from),
      p_action: act,
      p_value: val,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_participant: 'فقط دو نفرِ داخل دوئل می‌تونن بازی کنن!',
        already_picked: 'انتخابت قفل شده؛ منتظر حرکت حریفت بمون!',
        not_your_turn: 'الان نوبت حریفته!',
        cell_taken: 'این خونه پره!',
        already_missed: 'تو این سوال اشتباه زدی؛ منتظر باش حریفت بزنه!',
        not_playing: 'این دوئل تموم شده.',
      };
      await answer(q, map[r.error] || 'الان نشد.', r.error === 'not_participant');
      if (r.duel) {
        try {
          await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) {}
      }
      return;
    }

    await answer(q, r?.toast || '');
    if (r?.duel) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        if (['won', 'draw', 'forfeit'].includes(r.duel.status)) {
          await extendCleanup(chat, msg.message_id, 15);
        }
      } catch (_) {}
    }
    return;
  }

  if (kind === 'rematch') {
    const prevId = validId(parts[2]);
    if (!prevId) return await answer(q);

    const r = await duelRpc('rematch', {
      p_prev_id: prevId,
      p_chat: chat,
      p_user: q.from.id,
      p_name: name(q.from),
      p_username: q.from.username || null,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_participant: 'فقط خودِ دو نفرِ این دوئل می‌تونن دکمهٔ انتقام رو بزنن!',
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      return;
    }

    const duel = r.duel;
    let sent: any;
    try {
      sent = await tg('sendMessage', { chat_id: chat, ...duelView(duel) });
      const ok = await duelRpc('attach', { p_id: duel.id, p_chat: chat, p_msg: sent.message_id });
      if (!ok) throw Error('rematch attach failed');
      await answer(q, 'دعوت انتقام فرستاده شد! ⚔️');
    } catch (e) {
      try {
        await duelRpc('cancel_unattached', { p_id: duel.id, p_chat: chat });
      } catch (_) {}
      throw e;
    }
    return;
  }

  await answer(q);
}

// ============================================================================
// Group Fun Games & Leaderboards
// ============================================================================

function funView(g: any) {
  const close = button('بستن دور', `fun:close:${g.id}`);
  const rows: any[][] = [];
  const mult = g.is_golden ? 2 : 1;
  const goldTag = g.is_golden ? '\n✦ دور طلایی · امتیاز ۲ برابر!' : '';
  const noteBlock = g.summary_note ? `\n\n${g.summary_note}` : '';
  let text = '';

  if (g.kind === 'quiz') {
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: any[] = Array.isArray(g.quiz_winners) ? g.quiz_winners : [];
    text = `UHM | اطلاعات عمومی${goldTag}\n━━━━━━━━━━━━━━\n\n${g.prompt}\n\n`;

    if (g.state === 'open') {
      if (voters.length > 0) {
        text += `👥 شرکت‌کننده‌ها (${faNum(voters.length)}): ${voters.slice(0, 6).join('، ')}${voters.length > 6 ? '…' : ''}\n`;
      }
      if (g.reveal_secs !== null && g.reveal_secs !== undefined) {
        text += `⏳ بسته شدن تا حدود ${faNum(Math.max(4, Number(g.reveal_secs)))} ثانیه دیگه — جا نمونی!\n`;
      } else {
        text += `هرکی سریع‌تر درست بزنه امتیاز بیشتری می‌گیره (${faNum(5 * mult)} / ${faNum(3 * mult)} / ${faNum(2 * mult)}).`;
      }
      for (let i = 0; i < (g.options || []).length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${g.options[i]}`, `fun:pick:${g.id}:${i}`)]);
      }
    } else {
      text += `✅ جواب درست: ${g.answer || '—'}`;
      if (winners.length > 0) {
        const lines = winners.slice(0, 5).map((w, idx) => {
          const disp = idx === 0 && g.winner_name ? g.winner_name : w.name;
          const medal = idx === 0 ? '🏆' : idx === 1 ? '🥈' : '🥉';
          return `${medal} ${disp} (+${faNum(w.pts)})`;
        });
        text += `\n\n${lines.join('\n')}`;
      } else if (voters.length > 0) {
        text += '\n\nاین یکی رو هیچ‌کس درست نزد!';
      } else {
        text += '\n\nمهلت این سوال تموم شد.';
      }
      text += noteBlock;
    }
  } else if (g.kind === 'word') {
    const remaining = Math.max(0, 8 - Number(g.mistakes || 0));
    const guessed = Array.from(String(g.guessed || ''));
    const wrong = guessed.filter((c) => !String(g.mask || '').includes(c));
    const hearts = '❤️'.repeat(remaining) + '🖤'.repeat(8 - remaining);
    const helpers: any[] = Array.isArray(g.word_helpers) ? g.word_helpers : [];

    text =
      `UHM | حدس کلمه${goldTag}\n━━━━━━━━━━━━━━\n\n` +
      `راهنما: ${g.prompt}\n` +
      `کلمه:  ${g.mask}\n\n` +
      `${hearts}  (${faNum(remaining)} فرصت)${remaining === 1 && g.state === 'open' ? ' · آخرین قلب! (+امتیاز نجات)' : ''}\n` +
      `حروف اشتباه: ${wrong.length ? wrong.join(' · ') : '—'}`;

    if (g.state === 'open') {
      text += `\n\nتکمیل کلمه +${faNum(5 * mult)} · هر حرف درست +${faNum(1 * mult)}`;
      const indices = Array.from({ length: FUN_ALPHABET.length }, (_, i) => i).filter(
        (i) => FUN_ALPHABET.indexOf(FUN_ALPHABET[i]) === i,
      );
      const anchor = indices[Number(g.id) % indices.length];
      const slot = guessed.length % indices.length;
      const order = indices.filter((i) => i !== anchor);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      order.splice(slot, 0, anchor);
      let row: any[] = [];
      for (const i of order) {
        const c = FUN_ALPHABET[i];
        row.push(button(String(g.guessed || '').includes(c) ? `✓${c}` : c, `fun:letter:${g.id}:${i}`));
        if (row.length === 6) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length) rows.push(row);
    } else {
      if (g.winner_name) {
        text += `\n\n✅ جواب: ${g.answer}\n🏆 تمام‌کننده: ${g.winner_name} (+${faNum(5 * mult)})`;
      } else if (remaining === 0) {
        text += `\n\n💔 قلب‌ها تموم شد! کلمه «${g.answer || '—'}» بود.`;
      } else {
        text += `\n\nاین دست بسته شد${g.answer ? ` · جواب: ${g.answer}` : ''}`;
      }
      if (helpers.length > 0) {
        text += `\nکمک در حروف: ${helpers.map((h) => `${h.name} (+${faNum(h.pts)})`).join(' · ')}`;
      }
      text += noteBlock;
    }
  } else if (g.kind === 'number') {
    const gs: any[] = Array.isArray(g.guesses) ? g.guesses : [];
    const shown = gs.slice(-9);
    text = `UHM | کد ۴ رقمی${goldTag}\n━━━━━━━━━━━━━━\n\n`;

    if (g.state === 'open') {
      if (gs.length === 0) {
        text +=
          `یه کد ۴ رقمی مخفی انتخاب شد (۰۰۰۰ تا ۹۹۹۹).\n` +
          `همین‌جا تو گروه یه عدد ۴ رقمی بفرست؛ ریپلای لازم نیست.\n\n` +
          `🟩 رقم و جای درست · 🟨 رقم درست، جای اشتباه · ⬜ نیست\n` +
          `پیدا کردن کد +${faNum(6 * mult)} امتیاز داره (زیر ۴ حدس جایزه ویژه داره!).`;
      } else {
        text += `یه عدد ۴ رقمی بفرست (🟩 جای درست · 🟨 جای اشتباه)\n`;
        if (g.best_guess && !shown.some((x) => x.digits === g.best_guess.digits && x.name === g.best_guess.name)) {
          text += `\n📌 بهترین سرنخ: ${feedbackSquares(g.best_guess.squares)}  ${faNum(String(g.best_guess.digits).split('').join(' '))} · ${g.best_guess.name}\n`;
        }
        text +=
          `\nآخرین حدس‌ها (${faNum(gs.length)} تلاش):\n` +
          shown
            .map((x) => `${feedbackSquares(x.squares)}  ${faNum(String(x.digits).split('').join(' '))}  ·  ${x.name || 'بازیکن'}`)
            .join('\n');
      }
    } else {
      if (shown.length > 0) {
        text +=
          shown
            .slice(-6)
            .map((x) => `${feedbackSquares(x.squares)}  ${faNum(String(x.digits).split('').join(' '))}  ·  ${x.name || 'بازیکن'}`)
            .join('\n') + '\n\n';
      }
      if (g.winner_name) {
        text += `🔓 کد باز شد: ${faNum(g.answer)}\n🏆 برنده: ${g.winner_name} (+${faNum(6 * mult)}) با ${faNum(gs.length)} حدس`;
      } else {
        text += `مهلت تموم شد · کد مخفی ${faNum(g.answer || '----')} بود.`;
      }
      text += noteBlock;
    }
  } else {
    const [a, b] = g.counts || [0, 0];
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: string[] = Array.isArray(g.either_winners) ? g.either_winners : [];
    text = `UHM | دوراهی گروه${goldTag}\n━━━━━━━━━━━━━━\n\n«${g.options[0]}»  یا  «${g.options[1]}»؟\n\n`;

    if (g.state === 'open') {
      text += `رای‌های ثبت‌شده: ${faNum(voters.length)} از ۵ نفر${voters.length ? `\n(${voters.slice(0, 6).join('، ')})` : ''}\n\n`;
      if (g.reveal_secs !== null && g.reveal_secs !== undefined) {
        text += `⏳ نمایش نتیجه تا حدود ${faNum(Math.max(4, Number(g.reveal_secs)))} ثانیه دیگه\n`;
      }
      text += `آمار تا پایان رای‌گیری مخفیه؛ هرکی هم‌نظرِ اکثریت دربیاد +${faNum(2 * mult)} امتیاز می‌گیره.`;
      rows.push([button(`🟩 ${g.options[0]}`, `fun:pick:${g.id}:0`)]);
      rows.push([button(`🟦 ${g.options[1]}`, `fun:pick:${g.id}:1`)]);
    } else {
      const { bar, pa, pb } = splitBar(Number(a), Number(b));
      text +=
        `🟩 ${g.options[0]}: ${faNum(a)} رای (${faNum(pa)}٪)\n` +
        `🟦 ${g.options[1]}: ${faNum(b)} رای (${faNum(pb)}٪)\n` +
        `${bar}\n\n`;
      if (Number(a) + Number(b) < 2) {
        text += 'رای کافی برای امتیاز اکثریت جمع نشد.';
      } else if (Number(a) === Number(b)) {
        text += `دقیقاً مساوی شد! همه رای‌دهنده‌ها +${faNum(1 * mult)} امتیاز گرفتن.`;
      } else {
        const maj = Number(a) > Number(b) ? g.options[0] : g.options[1];
        text += `اکثریت با «${maj}» بود!`;
        if (winners.length) {
          text += `\n+${faNum(2 * mult)} امتیاز هم‌فکری: ${winners.join('، ')}`;
        }
      }
      text += noteBlock;
    }
  }

  if (g.state === 'open') {
    rows.push([close]);
  } else {
    rows.push([
      button('یه دست دیگه 🔄', `fun:again:${g.kind}`),
      button('بازی شانسی 🎲', 'fun:next:random'),
    ]);
    rows.push([button('جدول این هفته 🏆', 'fun:score:week')]);
  }
  return { text, reply_markup: markup(rows) };
}

let commandsSynced = false;
async function ensureCommands() {
  if (commandsSynced) return;
  commandsSynced = true;
  try {
    const scope = { type: 'all_group_chats' };
    const existing = await tg('getMyCommands', { scope }, { skipCleanup: true });
    const names = Array.isArray(existing) ? existing.map((c: any) => c.command) : [];
    if (!names.includes('duel') || !names.includes('guide') || !names.includes('daily')) {
      await tg('setMyCommands', { scope, commands: GROUP_COMMANDS }, { skipCleanup: true });
    }
  } catch (_) {
    console.error('command sync skipped');
  }
}

async function funStart(chat: number, user: any, kind: string) {
  const result = await db('rpc/uhm_fun_start', {
    method: 'POST',
    body: { p_chat: chat, p_user: user.id, p_kind: kind, p_force_golden: false },
  });
  const errors: Record<string, string> = {
    already_open: 'یه دست از این بازی همین الان تو گروه بازه؛ اول همونو تموم کنین.',
    cooldown: 'چند ثانیه نفس بگیر، الان می‌تونی بزنی!',
    exhausted: 'سوال‌های این بخش فعلاً تموم شده.',
  };
  if (result?.error) {
    return { errorText: errors[result.error] || 'الان نشد بازی رو باز کنم، دوباره امتحان کن.' };
  }
  const round = result.round;
  let sent: any;
  try {
    sent = await tg('sendMessage', { chat_id: chat, ...funView(round) });
    const attached = await funRpc('attach', { p_id: round.id, p_chat: chat, p_msg: sent.message_id });
    if (!attached) throw Error('attach failed');
    await ensureGroupGuide(chat, false);
    return { sent };
  } catch (e) {
    try {
      await funRpc('cancel_unattached', { p_id: round.id, p_chat: chat });
    } catch (_) {}
    if (sent?.message_id) {
      try {
        await tg('editMessageText', {
          chat_id: chat,
          message_id: sent.message_id,
          text: 'شروع بازی ناقص موند؛ یه بار دیگه امتحان کن.',
        });
      } catch (_) {}
    }
    throw e;
  }
}

function renderScorePayload(data: any) {
  const isWeek = data.mode !== 'all';
  const leaders: any[] = Array.isArray(data.leaders) ? data.leaders : [];
  const hrs = Number(data.hours_left || 24);
  const remText =
    hrs >= 24
      ? `${faNum(Math.floor(hrs / 24))} روز و ${faNum(hrs % 24)} ساعت`
      : `${faNum(hrs)} ساعت`;

  let text = isWeek
    ? `UHM | لیگ هفتگی گروه\n━━━━━━━━━━━━━━\n⏳ تا پایان رقابت این هفته: ${remText}\n`
    : `UHM | جدول کل دوران\n━━━━━━━━━━━━━━\nمجموع تمام امتیازهای ثبت‌شده در گروه\n`;

  if (isWeek && data.last_champion?.name) {
    text += `👑 قهرمان هفتهٔ قبل: ${data.last_champion.name} (${faNum(data.last_champion.total)} امتیاز)\n`;
  }

  if (!leaders.length) {
    text += isWeek
      ? '\nهنوز این هفته کسی امتیازی نگرفته — استارتش با تو!'
      : '\nهنوز امتیازی تو این گروه ثبت نشده.';
  } else {
    const lines = leaders.map((p: any, idx: number) => {
      const rankMark = idx === 0 ? '👑' : idx === 1 ? '⚡' : idx === 2 ? '✦' : `${faNum(idx + 1)}.`;
      const hot = Number(p.streak || 0) >= 2 ? ` 🔥${faNum(p.streak)}` : '';
      return `${rankMark} ${p.name}${hot} — ${faNum(p.total)} امتیاز (دوز ${faNum(p.dooz_points)} · سرگرمی ${faNum(p.fun_points)})`;
    });
    text += `\n${lines.join('\n')}`;
  }

  const me = data.me;
  if (me) {
    const parts: string[] = [];
    if (me.rank) {
      let line = `📍 جایگاه تو: رتبهٔ ${faNum(me.rank)} (${faNum(me.total)} امتیاز)`;
      if (me.gap_to_above && me.above_name) {
        line += ` · فقط ${faNum(me.gap_to_above)} امتیاز تا رد کردن ${me.above_name}!`;
      }
      parts.push(line);
    }
    const dk: string[] = Array.isArray(me.daily_kinds) ? me.daily_kinds : [];
    parts.push(
      me.daily_claimed
        ? '🎯 چالش ۳ بازی امروزت تکمیل شده (+۶ امتیاز گرفتی)'
        : `🎯 چالش امروزت: ${faNum(dk.length)} از ۳ بازی مختلف (+۶ امتیاز جایزه)`,
    );
    if (parts.length) {
      text += `\n\n${parts.join('\n')}`;
    }
  }

  const rows = [
    [
      isWeek
        ? button('جدول کل دوران 📊', 'fun:score:all')
        : button('لیگ این هفته 🏆', 'fun:score:week'),
      button('بازی شانسی 🎲', 'fun:next:random'),
    ],
  ];
  return { text, reply_markup: markup(rows) };
}

async function funScore(chat: number, userId?: number, mode = 'week', editMsgId?: number) {
  const data = await db('rpc/uhm_leaderboard_view', {
    method: 'POST',
    body: { p_chat: chat, p_mode: mode === 'all' ? 'all' : 'week', p_user: userId || null },
  });
  const payload = renderScorePayload(data);
  if (editMsgId) {
    await tg('editMessageText', { chat_id: chat, message_id: editMsgId, ...payload });
    await extendCleanup(chat, editMsgId, 15);
    return;
  }
  const sent = await tg('sendMessage', { chat_id: chat, ...payload });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 15);
}

async function funDaily(chat: number, user: any) {
  const data = await db('rpc/uhm_leaderboard_view', {
    method: 'POST',
    body: { p_chat: chat, p_mode: 'week', p_user: user.id },
  });
  const me = data?.me || {};
  const played: string[] = Array.isArray(me.daily_kinds) ? me.daily_kinds : [];
  const catalog: Array<{ k: string; label: string; btn?: string }> = [
    { k: 'quiz', label: 'اطلاعات عمومی', btn: 'fun:again:quiz' },
    { k: 'word', label: 'حدس کلمه', btn: 'fun:again:word' },
    { k: 'number', label: 'کد ۴ رقمی', btn: 'fun:again:number' },
    { k: 'either', label: 'دوراهی گروه', btn: 'fun:again:either' },
    { k: 'duel', label: 'دوئل دو نفره (دوئل)' },
    { k: 'dooz', label: 'دوز (/dooz)' },
    { k: 'chain', label: 'زنجیره سرعت (/chain)' },
  ];

  const doneNames = catalog.filter((c) => played.includes(c.k)).map((c) => c.label);
  const missing = catalog.filter((c) => !played.includes(c.k) && c.btn);

  let text =
    `UHM | وضعیت امروز ${name(user)}\n━━━━━━━━━━━━━━\n\n` +
    `🔥 نوار برد فعلی: ${faNum(me.streak || 0)} برد پیاپی (بهترین رکوردت: ${faNum(me.best_streak || 0)})\n` +
    `🏆 رتبه تو در لیگ این هفته: ${me.rank ? faNum(me.rank) + ` (${faNum(me.total)} امتیاز)` : 'هنوز وارد جدول نشدی'}\n\n` +
    `🎯 چالش روزانه (۳ مدل بازی مختلف = +۶ امتیاز):\n` +
    `پیشرفت امروز: ${faNum(Math.min(3, played.length))} از ۳ ${me.daily_claimed ? '✅ (جایزه دریافت شد!)' : ''}\n` +
    `انجام‌شده: ${doneNames.length ? doneNames.join(' ، ') : 'هنوز امروز بازی نکردی'}`;

  if (!me.daily_claimed && me.gap_to_above && me.above_name) {
    text += `\n\n💡 با تکمیل چالش امروز، راحت می‌تونی به ${me.above_name} برسی!`;
  }

  const rows: any[][] = [];
  if (!me.daily_claimed && missing.length > 0) {
    const pick = missing.slice(0, 2);
    rows.push(pick.map((c) => button(`شروع ${c.label}`, c.btn!)));
  }
  rows.push([
    button('بازی شانسی 🎲', 'fun:next:random'),
    button('لیگ این هفته 🏆', 'fun:score:week'),
  ]);

  const sent = await tg('sendMessage', { chat_id: chat, text, reply_markup: markup(rows) });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 10);
}

async function handleNumericInputs(m: any): Promise<boolean> {
  const raw = enDigits(String(m.text || '').trim());
  if (!/^\d{1,7}$/.test(raw)) return false;
  const numVal = Number(raw);

  const custom = await duelRpc('set_custom_stake', {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_stake: numVal,
  });
  if (custom) {
    await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
    if (custom.error) {
      await tg('sendMessage', { chat_id: m.chat.id, text: duelErrorText(custom) });
    } else if (custom.duel?.message_id) {
      try {
        await tg('editMessageText', {
          chat_id: m.chat.id,
          message_id: custom.duel.message_id,
          ...duelView(custom.duel),
        });
      } catch (_) {}
    }
    return true;
  }

  if (!/^[0-9]{4}$/.test(raw)) return false;

  const duelGuess = await duelRpc('number_guess', {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: name(m.from),
    p_guess: raw,
  });
  if (duelGuess?.duel) {
    await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
    try {
      await tg('editMessageText', {
        chat_id: m.chat.id,
        message_id: duelGuess.duel.message_id,
        ...duelView(duelGuess.duel),
      });
      if (duelGuess.finished) {
        await extendCleanup(m.chat.id, duelGuess.duel.message_id, 15);
      }
    } catch (_) {}
    return true;
  }

  const open = await db(
    `uhm_fun_rounds?chat_id=eq.${m.chat.id}&kind=eq.number&state=eq.open&select=id,message_id&order=id.desc&limit=1`,
  );
  if (!Array.isArray(open) || !open.length || !open[0].message_id) return false;

  await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
  const round = open[0];
  const r = await funRpc('guess', {
    p_id: round.id,
    p_chat: m.chat.id,
    p_msg: round.message_id,
    p_user: m.from.id,
    p_name: name(m.from),
    p_guess: raw,
  });

  if (r?.round) {
    try {
      await tg('editMessageText', {
        chat_id: m.chat.id,
        message_id: round.message_id,
        ...funView(r.round),
      });
      if (r.round.state !== 'open') {
        await extendCleanup(m.chat.id, round.message_id, 15);
      }
    } catch (_) {}
  }
  return true;
}

async function funCallback(q: any) {
  const msg = q.message;
  if (!group(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }
  const chat = msg.chat.id;
  await syncMember(chat, q.from);
  const parts = String(q.data || '').split(':');
  const act = parts[1];

  if (act === 'next' && parts[2] === 'random') {
    const res = await funStart(chat, q.from, 'random');
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, 'بزن بریم! 🎲');
    }
    return;
  }

  if (act === 'score') {
    const mode = parts[2] === 'all' ? 'all' : 'week';
    const isScoreCard =
      typeof msg.text === 'string' &&
      (msg.text.includes('UHM | لیگ هفتگی') || msg.text.includes('UHM | جدول کل دوران'));
    await answer(q);
    await funScore(chat, q.from.id, mode, isScoreCard ? msg.message_id : undefined);
    return;
  }

  if (act === 'again') {
    let kind = parts[2] || '';
    if (/^\d+$/.test(kind)) {
      const rows = await db(`uhm_fun_rounds?id=eq.${Number(kind)}&chat_id=eq.${chat}&select=kind&limit=1`);
      kind = rows?.[0]?.kind || 'random';
    }
    if (!['quiz', 'word', 'number', 'either', 'random'].includes(kind)) kind = 'random';
    const res = await funStart(chat, q.from, kind);
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, 'دور جدید باز شد!');
    }
    return;
  }

  const id = validId(parts[2]);
  if (!id) {
    await answer(q);
    return;
  }

  let val = '';
  if (act === 'close') {
    val = 'close';
  } else if (act === 'pick' && /^[0-3]$/.test(parts[3] || '')) {
    val = parts[3];
  } else if (act === 'letter' && /^\d{1,2}$/.test(parts[3] || '')) {
    const idx = Number(parts[3]);
    if (idx < 0 || idx >= FUN_ALPHABET.length) {
      await answer(q);
      return;
    }
    val = FUN_ALPHABET[idx];
  } else {
    await answer(q);
    return;
  }

  const r = await funRpc('action', {
    p_id: id,
    p_chat: chat,
    p_msg: msg.message_id,
    p_user: q.from.id,
    p_name: name(q.from),
    p_value: val,
  });

  const errMap: Record<string, string> = {
    already_voted: 'قبلاً تو این دور شرکت کردی!',
    already_guessed: 'این حرف قبلاً زده شده.',
    not_owner: 'فقط کسی که این دور رو شروع کرده می‌تونه زودتر ببندتش.',
    expired: 'مهلت این دور تموم شده.',
    closed: 'این دور تموم شده.',
  };

  if (r?.error) {
    await answer(q, errMap[r.error] || 'الان نشد، دوباره امتحان کن.', r.error === 'not_owner');
    if (r.round) {
      try {
        await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...funView(r.round) });
      } catch (_) {}
    }
    return;
  }

  let toast = '';
  if (r?.my_result === 'correct') {
    toast =
      r.round?.state === 'open'
        ? `ایول! درست زدی 🎯 (نفر ${faNum(r.my_rank)}) — صبر کن بقیه هم بزنن`
        : `دمت گرم! درست بود 🎯`;
  } else if (r?.my_result === 'wrong') {
    toast =
      r.round?.state === 'open'
        ? 'نه، این گزینه نبود! صبر کن ببینیم بقیه چی می‌زنن 👀'
        : 'نه، این یکی اشتباه بود!';
  } else if (r?.my_result === 'voted') {
    toast = r.round?.state === 'open' ? 'رایت ثبت شد! ببینیم اکثریت با کیه 👀' : 'رایت ثبت شد و نتیجه دراومد!';
  } else if (act === 'letter') {
    toast = r?.hit ? 'درست بود! 👏' : 'تو کلمه نبود!';
  }

  await answer(q, toast);
  if (r?.round) {
    try {
      await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, ...funView(r.round) });
      if (r.round.state !== 'open') {
        await extendCleanup(chat, msg.message_id, 15);
      }
    } catch (_) {}
  }
}

async function forward(update: unknown) {
  const r = await fetch(`${BASE}/functions/v1/uhm-dooz-gateway`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-telegram-bot-api-secret-token': SECRET,
    },
    body: JSON.stringify(update),
  });
  const t = await r.text();
  if (!r.ok || t === 'Error') throw Error('dooz gateway failed');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!BASE || !KEY || !TOKEN || !SECRET) return new Response('Not configured', { status: 503 });

  if (SETUP && req.headers.get('x-uhm-setup-secret') === SETUP) {
    try {
      const x = await req.json();
      if (x.action === 'probe') {
        const wh = await tg('getWebhookInfo', {}, { skipCleanup: true });
        await forward({ update_id: -987654321 });
        return Response.json({
          ok: true,
          url: wh.url,
          pending: wh.pending_update_count,
          last_error: !!wh.last_error_message,
          forward_ok: true,
        });
      }
      if (x.action !== 'activate') return new Response('Bad request', { status: 400 });
      const before = await tg('getWebhookInfo', {}, { skipCleanup: true });
      if (![`${BASE}/functions/v1/uhm-dooz-gateway`, `${BASE}/functions/v1/uhm-group-fun`].includes(before.url)) {
        return new Response('Unexpected webhook; no change made', { status: 409 });
      }
      await tg('setMyCommands', { scope: { type: 'all_group_chats' }, commands: GROUP_COMMANDS }, { skipCleanup: true });
      await tg(
        'setWebhook',
        {
          url: `${BASE}/functions/v1/uhm-group-fun`,
          secret_token: SECRET,
          allowed_updates: ['message', 'callback_query'],
          drop_pending_updates: false,
        },
        { skipCleanup: true },
      );
      const wh = await tg('getWebhookInfo', {}, { skipCleanup: true });
      return Response.json({
        ok: true,
        url: wh.url,
        pending: wh.pending_update_count,
        last_error: !!wh.last_error_message,
      });
    } catch (e) {
      console.error('setup failed', String(e));
      return new Response('Setup failed', { status: 502 });
    }
  }

  if (req.headers.get('x-telegram-bot-api-secret-token') !== SECRET) {
    return new Response('Unauthorized', { status: 401 });
  }

  try {
    const u = await req.json();
    const m = u.message;
    const q = u.callback_query;

    const dashboardOnly =
      q?.data?.startsWith('ad:') ||
      (m?.chat?.type === 'private' && /^\/dashboard(?:@UHM009_BOT)?(?:\s|$)/i.test(String(m.text || '')));
    const dashboardInput =
      dashboardOnly ||
      (group(m?.chat) && Number.isSafeInteger(m.message_id)) ||
      (m?.chat?.type === 'private' && /^\/admin(?:@UHM009_BOT)?(?:\s|$)/i.test(String(m.text || '')));

    if (dashboardInput) {
      try {
        const dr = await fetch(`${BASE}/functions/v1/uhm-admin-dashboard`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-bot-api-secret-token': SECRET,
          },
          body: JSON.stringify(u),
        });
        if (!dr.ok) throw Error('dashboard unavailable');
        if ((await dr.json()).handled) return new Response('ok');
      } catch (e) {
        console.error('dashboard forwarding failed', String(e));
        if (dashboardOnly) throw e;
      }
    }

    if (q?.data?.startsWith('duel:')) {
      await ensureCommands();
      await duelCallback(q);
      return new Response('ok');
    }

    if (q?.data?.startsWith('fun:')) {
      await ensureCommands();
      await funCallback(q);
      return new Response('ok');
    }

    if (group(m?.chat) && m.from?.id && !m.from.is_bot) {
      await syncMember(m.chat.id, m.from);
      if (m.reply_to_message?.from?.id && !m.reply_to_message.from.is_bot) {
        await syncMember(m.chat.id, m.reply_to_message.from);
      }

      if (Number.isSafeInteger(m.message_id)) {
        const cmdClean = CMD_CLEANUP.exec(String(m.text || ''));
        if (cmdClean) await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
      }

      const txtTrim = String(m.text || '').trim();

      if (/^(پین\s+راهنما|پین\s+بازی)$/u.test(txtTrim)) {
        await ensureCommands();
        if (Number.isSafeInteger(m.message_id)) await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
        await handleGuideCommand(m, true);
        return new Response('ok');
      }
      if (/^(راهنمای\s+بازی|راهنمای\s+ربات)$/u.test(txtTrim)) {
        await ensureCommands();
        if (Number.isSafeInteger(m.message_id)) await enqueueCleanup(m.chat.id, m.message_id, m.date, 'command');
        await handleGuideCommand(m, false);
        return new Response('ok');
      }

      const duelParsed = parseDuelMessage(m);
      if (duelParsed) {
        await ensureCommands();
        await duelStart(m, duelParsed);
        return new Response('ok');
      }

      const cmd = CMD_FUN.exec(txtTrim);
      if (cmd) {
        await ensureCommands();
        const action = cmd[1].toLowerCase();
        if (action === 'score') {
          await funScore(m.chat.id, m.from.id, 'week');
        } else if (action === 'daily') {
          await funDaily(m.chat.id, m.from);
        } else if (action === 'pin') {
          await handleGuideCommand(m, true);
        } else if (action === 'guide' || action === 'help') {
          await handleGuideCommand(m, false);
        } else {
          const res = await funStart(m.chat.id, m.from, action);
          if (res?.errorText) {
            await tg('sendMessage', { chat_id: m.chat.id, text: res.errorText });
          }
        }
        return new Response('ok');
      }

      if (m.text && Number.isSafeInteger(m.message_id) && (await handleNumericInputs(m))) {
        return new Response('ok');
      }
    }

    await forward(u);
    return new Response('ok');
  } catch (e) {
    console.error('fun gateway failure', String(e));
    return new Response('Error', { status: 500 });
  }
});