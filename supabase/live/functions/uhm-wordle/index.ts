// UHM Group Wordle (3–9 letters) — front webhook for @UHM009_BOT.
// Owns: Wordle commands/guesses, the "my word" private flow, the v2 pinned guide and its intercepts.
// Every other update is forwarded unchanged to uhm-group-fun (rollback = point the webhook back there).
const env = (n: string) => Deno.env.get(n) || '';
const BASE = env('SUPABASE_URL');
const KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const TOKEN = env('TELEGRAM_BOT_TOKEN');
const HOOK = env('TELEGRAM_WEBHOOK_SECRET');
const JOB = env('UHM_JOB_SECRET');
const BOT = 'UHM009_BOT';
const SELF_URL = `${BASE}/functions/v1/uhm-wordle`;
const FUN_URL = `${BASE}/functions/v1/uhm-group-fun`;
const GUIDE_VERSION = 3;
const CMD_VERSION = 'wd2';

// "~" in static Persian text = ZWNJ (half-space)
const Z = (s: TemplateStringsArray, ...v: unknown[]) =>
  s.reduce((a, p, i) => a + p.replace(/~/g, '\u200c') + (i < v.length ? String(v[i]) : ''), '');
const FA_D = '۰۱۲۳۴۵۶۷۸۹';
const fa = (n: unknown) => String(n ?? '').replace(/\d/g, (d) => FA_D[Number(d)]);
const enDigits = (s: string) =>
  s.replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660));
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const RLM = '\u200f';
const clip = (s: unknown, n = 16) => {
  const c = [...String(s ?? '').replace(/\s+/g, ' ').trim()];
  return c.length > n ? c.slice(0, n - 1).join('') + '…' : c.join('');
};
const pname = (u: any) =>
  String([u?.first_name, u?.last_name].filter(Boolean).join(' ')).replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || 'بازیکن';
const isGroup = (c: any) => ['group', 'supergroup'].includes(c?.type) && Number(c?.id) < 0;
const threadOf = (m: any) => (m?.is_topic_message && m?.message_thread_id ? Number(m.message_thread_id) : 0);
const norm = (t: string) =>
  enDigits(String(t || ''))
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200d]/g, ' ')
    .replace(/[!?.؟،,]+$/g, '').replace(/\s+/g, ' ').trim();

// ───────────────────────────── infra ─────────────────────────────
export async function rpc(n: string, b: Record<string, unknown> = {}) {
  const r = await fetch(`${BASE}/rest/v1/rpc/${n}`, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(b),
  });
  const t = await r.text();
  if (!r.ok) throw Error(`db ${n} ${r.status} ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : null;
}
async function rest(path: string) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw Error(`rest ${path} ${r.status}`);
  return await r.json();
}
export async function tg(method: string, b: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
  });
  const j = await r.json().catch(() => ({}));
  if (!j?.ok) {
    if (/message is not modified/i.test(j?.description || '')) return true;
    throw Error(`tg ${method}: ${j?.description || r.status}`);
  }
  return j.result;
}
const quiet = async <T>(p: Promise<T>, tag = ''): Promise<T | null> => {
  try { return await p; } catch (e) { if (tag) console.error(tag, String(e)); return null; }
};
const where = (chat: number, thread?: number | null) => ({ chat_id: chat, ...(thread ? { message_thread_id: thread } : {}) });
const HTML = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

async function say(chat: number, thread: number, text: string, ttl: number, extra: Record<string, unknown> = {}) {
  const m = await quiet(tg('sendMessage', { ...where(chat, thread), text, ...HTML, disable_notification: true, ...extra }), 'say');
  if (m?.message_id && ttl > 0) await queueDelete(chat, [m.message_id], ttl, 'bot');
  return m;
}
async function queueDelete(chat: number, ids: number[], secs: number, kind: 'bot' | 'command' = 'command') {
  const ok = ids.filter((x) => Number.isSafeInteger(x) && x > 0);
  if (chat < 0 && ok.length) await quiet(rpc('uhm_wd_queue_delete', { p_chat: chat, p_ids: ok, p_seconds: secs, p_kind: kind }), 'queue');
}
async function react(chat: number, msg: number, emoji: string) {
  if (!emoji) return;
  await quiet(tg('setMessageReaction', { chat_id: chat, message_id: msg, reaction: [{ type: 'emoji', emoji }], is_big: emoji === '🏆' }));
}
async function isAdmin(chat: number, m: any) {
  if (m?.sender_chat?.id === chat) return true;
  const r = await quiet(tg('getChatMember', { chat_id: chat, user_id: m.from.id }));
  return ['creator', 'administrator'].includes((r as any)?.status);
}

// ───────────────────────────── rendering ─────────────────────────────
const SQ: Record<string, string> = { G: '🟩', Y: '🟨', X: '⬜' };
const ALPHA = [...'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیئء'];
const SOLVE_PTS: Record<number, number> = { 3: 3, 4: 4, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10 };
const LADDER = [3, 4, 5, 6];
const squares = (fb: string, len: number) => (fb ? [...fb].map((c) => SQ[c] || '⬜').join('') : '▫️'.repeat(len));
const fbs = (g: any): string[] => (Array.isArray(g?.f) ? g.f : [g?.f]).map((x: unknown) => String(x ?? ''));

function modeLine(v: any) {
  const b: string[] = [];
  if (v.mode === 'twin') b.push(Z`👯 دوقلو: ${fa(2)} کلمه~ی مخفی هم~زمان`);
  if (v.mode === 'blitz') b.push(Z`⚡ سرعتی · امتیاز ×۲`);
  if (v.mode === 'ladder') b.push(Z`🪜 پله~ی ${fa(v.stage)} از ${fa(v.stages || LADDER.length)}`);
  if (v.mode === 'custom') b.push(Z`👑 کلمه~ی انتخابیِ ${esc(clip(v.setter_name))}`);
  if (v.golden) b.push(Z`⭐️ کلمه~ی طلایی · امتیاز ×۲`);
  return b.join('\n');
}
function guessRows(v: any) {
  return (v.guesses || []).map((g: any) => {
    const sq = fbs(g).map((f) => squares(f, v.len)).join('  ');
    return `${RLM}${sq}  <b>${esc(g.w)}</b> <i>${esc(clip(g.n, 12))}</i>`;
  });
}
export function letterInfo(v: any) {
  const present = new Set<string>(), seen = new Set<string>();
  const greens: (string | null)[][] = [];
  for (const g of v.guesses || []) {
    const k = [...String(g.k || '')];
    fbs(g).forEach((f, b) => {
      if (!f || (v.boards > 1 && Number(v.solved_at?.[b] || 0) > 0)) return;
      greens[b] ||= Array(v.len).fill(null);
      k.forEach((ch, i) => {
        seen.add(ch);
        if (f[i] === 'G') { present.add(ch); greens[b][i] = ch; }
        if (f[i] === 'Y') present.add(ch);
      });
    });
  }
  const order = (s: Iterable<string>) => ALPHA.filter((c) => new Set(s).has(c));
  return {
    present: order(present),
    absent: order([...seen].filter((c) => !present.has(c))),
    untested: ALPHA.slice(0, 32).filter((c) => !seen.has(c)),
    greens,
  };
}
export function renderBoard(v: any) {
  const L: string[] = [Z`🟩 <b>وردل گروهی</b> · ${fa(v.len)} حرفی`];
  const ml = modeLine(v);
  if (ml) L.push(ml);
  L.push('');
  const rows = guessRows(v);
  if (rows.length) L.push(...rows);
  else L.push(`${RLM}${Array(v.boards || 1).fill('⬜'.repeat(v.len)).join('  ')}  ` + Z`<i>منتظر اولین حدس…</i>`);
  L.push('');
  const li = letterInfo(v);
  if (rows.length) {
    (v.boards > 1 ? li.greens : li.greens.slice(0, 1)).forEach((gr, b) => {
      if (!gr || !gr.some(Boolean) || (v.solved_at?.[b] ?? 0) > 0) return;
      L.push(`🧩 ${v.boards > 1 ? fa(b + 1) + ': ' : ''}${RLM}${gr.map((c) => c || '◽').join(' ')}`);
    });
    if (li.present.length) L.push(`✅ هست: ${li.present.join(' ')}`);
    if (li.absent.length) L.push(`❌ نیست: ${li.absent.join(' ')}`);
    if (li.untested.length && li.untested.length < 32) L.push(Z`🔠 امتحان~نشده: ${li.untested.join(' ')}`);
  }
  if (v.boards > 1) {
    (v.solved_name || []).forEach((n: string | null, i: number) => {
      if (n) L.push(Z`🎉 کلمه~ی ${fa(i + 1)} رو ${esc(clip(n))} حل کرد`);
    });
  }
  const hints = (Array.isArray(v.hints) ? v.hints : []).filter((h: unknown) => h);
  if (hints.length) L.push(`💡 راهنما: ${esc(hints.join(' / '))}`);
  else if (v.has_hint) L.push(Z`💡 راهنما از حدس ${fa(v.hint_from)} باز می~شه`);
  const used = Number(v.count || 0), max = Number(v.max || 0);
  let prog = Z`🎯 حدس ${fa(used)} از ${fa(max)}`;
  if (max - used <= 2 && max > used) prog += Z` · فقط ${fa(max - used)} حدس مونده!`;
  L.push(prog);
  if (v.deadline_left != null) L.push(Z`⏱ ${fa(v.deadline_left)} ثانیه مونده`);
  const pts = Math.ceil((SOLVE_PTS[v.len] || 6) * (v.golden ? 2 : 1) * (v.mode === 'blitz' ? 2 : 1));
  L.push('');
  L.push(Z`✍️ هر کلمه~ی ${fa(v.len)} حرفی بفرستی یه حدسه — بدون دکمه`);
  L.push(Z`🔥 حرف سبز تازه +۱ · حل کردن +${fa(pts)}`);
  return L.join('\n');
}
export function renderResult(v: any) {
  const titles: Record<string, string> = {
    won: Z`🏆 <b>حل شد!</b>`,
    lost: Z`💀 <b>این دست کلمه برد!</b>`,
    expired: Z`⌛ <b>وردل به خاطر بی~فعالیتی بسته شد</b>`,
    cancelled: Z`🛑 <b>وردل متوقف شد</b>`,
  };
  const L: string[] = [titles[v.state] || titles.cancelled, Z`🟩 وردل ${fa(v.len)} حرفی`];
  const ml = modeLine(v);
  if (ml) L.push(ml);
  L.push('');
  const ans: string[] = Array.isArray(v.answers) ? v.answers : [];
  const hints: string[] = Array.isArray(v.hints) ? v.hints : [];
  ans.forEach((a, i) => {
    let line = Z`🔑 کلمه${ans.length > 1 ? ' ' + fa(i + 1) : ''}: <b>${esc(a)}</b>`;
    const sn = v.solved_name?.[i];
    if (sn) line += Z` — 🥇 ${esc(clip(sn))} (حدس ${fa(v.solved_at?.[i])})`;
    L.push(line);
    if (hints[i]) L.push(`💡 ${esc(hints[i])}`);
  });
  const rows = guessRows(v);
  if (rows.length) L.push('', ...rows);
  const aw = Array.isArray(v.result?.awards) ? v.result.awards : [];
  if (aw.length) {
    L.push('', Z`🎖 امتیازها: ` + aw.slice(0, 8).map((a: any) => `${esc(clip(a.name, 14))} +${fa(a.pts)}`).join(' · '));
  }
  if (v.result?.notes) L.push('', esc(v.result.notes));
  if (v.mode === 'ladder' && ['won', 'lost'].includes(v.state) && Number(v.stage) < Number(v.stages || LADDER.length)) {
    L.push('', Z`🪜 پله~ی بعد (${fa(LADDER[Number(v.stage)] || Number(v.len) + 1)} حرفی) چند ثانیه دیگه شروع می~شه…`);
  } else {
    L.push('', Z`🔁 دست بعد: «وردل» · «وردل ۷» · «وردل سرعتی» · «وردل پلکانی»`);
  }
  return L.join('\n');
}
function renderLadderSummary(x: any) {
  const st: any[] = Array.isArray(x.standings) ? x.standings : [];
  const medal = ['🥇', '🥈', '🥉'];
  const L = [Z`🪜 <b>پایان وردل پلکانی!</b>`, ''];
  if (!st.length) L.push(Z`این دور کسی امتیاز نگرفت 😅`);
  st.slice(0, 10).forEach((s, i) =>
    L.push(Z`${medal[i] || fa(i + 1) + '.'} ${esc(clip(s.name))} — ${fa(s.pts)} امتیاز · ${fa(s.solves)} حل`));
  if (x.champion) L.push('', Z`👑 قهرمان پله~ها: <b>${esc(clip(x.champion.name))}</b> (+${fa(x.bonus || 5)} جایزه)`);
  L.push('', Z`🔁 یه دور دیگه؟ «وردل پلکانی»`);
  return L.join('\n');
}
function renderTop(t: any) {
  const medal = ['🥇', '🥈', '🥉'];
  const L = [Z`🟩 <b>برترین~های وردل</b>`, '', Z`📅 این هفته:`];
  const wk: any[] = t?.week || [];
  if (!wk.length) L.push(Z`هنوز کسی این هفته وردل نزده — اولین نفر باش! «وردل»`);
  wk.forEach((s, i) => L.push(Z`${medal[i] || fa(i + 1) + '.'} ${esc(clip(s.name))} — ${fa(s.pts)} امتیاز · ${fa(s.solves)} حل`));
  const all: any[] = t?.all || [];
  if (all.length) L.push('', Z`🏛 بیشترین حل از اول: ` + all.map((s) => `${esc(clip(s.name, 14))} ${fa(s.solves)}`).join(' · '));
  const rounds = Number(t?.rounds || 0), wins = Number(t?.wins || 0);
  if (rounds) L.push(Z`📊 ${fa(rounds)} دست بازی شده · گروه ${fa(Math.round((wins * 100) / rounds))}٪ برده`);
  return L.join('\n');
}
const HELP_TEXT = Z`🟩 <b>وردل گروهی — راهنمای سریع</b>

بنویسین «وردل» تا یه کلمه~ی مخفی بیارم. هر کی هر کلمه~ی درستِ هم~طول بفرسته یه حدسه (بدون دکمه).
🟩 حرف و جاش درسته · 🟨 هست ولی جای دیگه · ⬜ نیست

• «وردل ۳» تا «وردل ۹» — طول دلخواه (پیش~فرض ۵) · «وردل شانسی»
• «وردل دوقلو» — دو کلمه هم~زمان
• «وردل سرعتی» — مسابقه با ساعت، امتیاز ×۲
• «وردل پلکانی» — ۳←۴←۵←۶ حرفی پشت سر هم
• «کلمه~ی من» — خودت کلمه بذار، گروه حدس بزنه 👑
• «وردل» وسط بازی: آوردن صفحه پایین · «توقف وردل» · «وردل برترین~ها»
🛡 استفاده از هوش مصنوعی/ربات ممنوعه: ۲ اخطار، بار سوم محرومیت از وردل (رفعش فقط با ادمین~ها) · «اخطارهای وردل»`;

// ───────────────────────────── guide v2 ─────────────────────────────
export function guidePayload() {
  const text = Z`سلام بچه~ها! 👋
اینجا هر وقت جمع جور بود یا حوصله~تون سر رفت، می~تونین هم دسته~جمعی بازی کنین و هم سرِ امتیازاتون با هم کل~کل و دوئل ببندین.

🆕 <b>وردل گروهی — از ۳ تا ۹ حرف</b>
بنویسین «وردل» (یا /wordle) تا یه کلمه~ی مخفی بیارم. بعدش هر کی هر کلمه~ی درستِ هم~طول بفرسته، یه حدس حساب می~شه — بدون دکمه، فقط تایپ کنین!
🟩 حرف و جاش درسته · 🟨 حرف هست ولی جاش فرق داره · ⬜ این حرف نیست
<blockquote expandable>🎛 حالت~ها
• «وردل ۷» — طول دلخواه از ۳ تا ۹ حرف (پیش~فرض ۵) · «وردل شانسی» طول تصادفی
• «وردل دوقلو» — دو کلمه~ی مخفی هم~زمان؛ هر حدس روی هر دوتا چک می~شه
• «وردل سرعتی» — مسابقه با ساعت؛ امتیاز دو برابر ⚡
• «وردل پلکانی» — ۴ پله پشت سر هم: ۳ ← ۴ ← ۵ ← ۶ حرفی؛ قهرمانِ پله~ها +۵ جایزه
• «کلمه~ی من» — تو پی~وی ربات خودت یه کلمه بذار و کل گروه رو به چالش بکش 👑 (اگه نتونن حلش کنن +۵)

🏅 امتیاز
• هر حرف سبزِ تازه +۱ (هر نفر تا ۳ تا)
• حل کردن کلمه: ۳ تا ۱۰ امتیاز، بسته به طولش
• ⭐️ کلمه~ی طلایی (گاهی پیش میاد): امتیاز دو برابر
• حل سریع تیمی: به همه~ی کسایی که حدس زدن جایزه می~رسه 🤝
• امتیاز وردل مستقیم تو لیگ هفتگی (/score) حساب می~شه

💡 نکته~ها
• از نیمه~ی حدس~ها به بعد، راهنمای معنی کلمه رو صفحه میاد
• یه نفر نمی~تونه پشت~سرهم زودزود حدس بزنه (۱۵ ثانیه فاصله، سرعتی ۵ ثانیه) تا همه به بازی برسن
• فقط ۵ پیام حدسِ آخر تو گروه می~مونه و بقیه خودکار پاک می~شن؛ صفحه~ی بازی هم همیشه پایین چت می~مونه
• واکنش ربات به حدست: 🔥 حرف سبز تازه · ⚡ حرف زرد · 🗿 هیچی · 👀 تکراری · 🤔 تو واژه~نامه نیست
• 🛡 کمک گرفتن از هوش مصنوعی یا ربات برای پیدا کردن کلمه ممنوعه: ۲ بار اخطار (امتیاز وردلِ اون دست باطل می~شه) و بار سوم محرومیت از همه~ی وردل~ها؛ رفع محرومیت فقط با ادمین~هاست
• «وردل» وسط بازی = آوردن صفحه پایین چت · «توقف وردل» = بستن بازی · «وردل برترین~ها» = جدول وردل~بازهای هفته</blockquote>
🎮 <b>بازی~های دسته~جمعی گروه</b>
• /wordle — وردل گروهی ۳ تا ۹ حرفی 🆕
• /quiz — مسابقه اطلاعات عمومی سرعتی
• /either — دوراهی؛ حدس بزن اکثریت با کدومه
• /word — حدس کلمه تیمی با راهنما
• /number — باز کردن قفل ۴ رقمی (فقط عدد بفرست)
• /chain — مسابقه سرعت کلمه~سازی با حروف

⚔️ <b>دوئل و شرط~بندی دو نفره</b>
رو پیام هرکسی خواستی ریپلای بزن (یا تگش کن) و بنویس «دوئل»:
• راحت~ترین حالت: ریپلای رو پیام حریف + نوشتنِ «دوئل»
• دعوت مستقیم: دوئل @username 50  یا  دوئل تاس کل
تو ۵ تا روم مختلف (🎲 تاس تلگرام، ✂️ سنگ~کاغذقیچی، ❌ دوز، ⚡ کوییز ۱ب۱ و 🔐 کد ۴ رقمی) می~تونی روی هر مقدار امتیاز — حتی کل موجودیت — شرط ببندی!

🏆 <b>لیگ و رکوردها</b>
هر هفته از شنبه تا جمعه لیگ هفتگی داریم؛ با /score جدول و فاصله~ت با صدر رو ببین، با /daily جایزه~ی ۳ بازی روزانه~ت رو بگیر و با /medals مدال~هاتو چک کن.

با دکمه~های پایین هم هر وقت خواستی می~تونی سریع یه دست بازی راه بندازی 👇`;
  const reply_markup = {
    inline_keyboard: [
      [{ text: Z`🟩 وردل گروهی`, callback_data: 'wd:new' }, { text: Z`🪜 وردل پلکانی`, callback_data: 'wd:ladder' }],
      [{ text: Z`🎲 یه بازی شانسی`, callback_data: 'wd:fun:random' }, { text: Z`🏆 جدول لیگ هفته`, callback_data: 'wd:fun:score' }],
    ],
  };
  return { text, ...HTML, reply_markup };
}
const GROUP_COMMANDS = [
  { command: 'wordle', description: Z`وردل گروهی ۳ تا ۹ حرفی 🆕` },
  { command: 'duel', description: Z`دوئل و شرط~بندی دو نفره (با ریپلای یا تگ)` },
  { command: 'quiz', description: 'مسابقه اطلاعات عمومی (چندنفره)' },
  { command: 'either', description: 'دوراهی و حدس نظر جمع' },
  { command: 'word', description: 'حدس کلمه گروهی' },
  { command: 'number', description: 'پیدا کردن کد ۴ رقمی' },
  { command: 'chain', description: 'مسابقه سرعت کلمات' },
  { command: 'dooz', description: 'دوز دو نفره آزاد' },
  { command: 'score', description: 'لیگ هفتگی و جدول امتیازها' },
  { command: 'daily', description: 'چالش روزانه و نوار برد من' },
  { command: 'medals', description: Z`مدال~ها و افتخارات من` },
  { command: 'guide', description: Z`راهنمای بازی~ها و دوئل` },
];
async function ensureCommands(chat: number) {
  const key = `cmds:${chat}:${CMD_VERSION}`;
  if (!(await quiet(rpc('uhm_wd_flag_once', { p_key: key })))) return;
  const ok = await quiet(tg('setMyCommands', { commands: GROUP_COMMANDS, scope: { type: 'chat', chat_id: chat } }), 'commands');
  if (!ok) await quiet(rpc('uhm_wd_flag_clear', { p_key: key }));
}
async function publishGuide(chat: number, force: boolean) {
  const c = await rpc('uhm_guide_claim', { p_chat: chat, p_target_version: GUIDE_VERSION, p_force: force });
  if (!c?.should_send) return false;
  const s = await quiet(tg('sendMessage', { chat_id: chat, ...guidePayload(), disable_notification: true }), 'guide send');
  if (!s?.message_id) return false;
  const pinned = !!(await quiet(tg('pinChatMessage', { chat_id: chat, message_id: s.message_id, disable_notification: true })));
  await rpc('uhm_guide_complete', { p_chat: chat, p_message_id: s.message_id, p_is_pinned: pinned, p_version: GUIDE_VERSION });
  const prev = Number(c.prev_message_id || 0);
  if (prev && prev !== s.message_id) {
    await quiet(tg('unpinChatMessage', { chat_id: chat, message_id: prev }));
    await quiet(tg('deleteMessage', { chat_id: chat, message_id: prev }));
  }
  return true;
}
async function upgradeGuide(chat: number, msg: number, isPinned: boolean) {
  try {
    await tg('editMessageText', { chat_id: chat, message_id: msg, ...guidePayload() });
    await rpc('uhm_guide_complete', { p_chat: chat, p_message_id: msg, p_is_pinned: isPinned, p_version: GUIDE_VERSION });
  } catch (e) {
    console.error('guide edit failed', String(e));
    if (/not found|can't be edited|MESSAGE_ID_INVALID/i.test(String(e))) await quiet(publishGuide(chat, true), 'guide republish');
  }
  await ensureCommands(chat);
}
async function guideCommand(m: any, pin: boolean) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 300, 'command');
  if (pin && (await isAdmin(chat, m))) {
    const row = (await quiet(rest(`uhm_group_guides?chat_id=eq.${chat}&select=pinned_message_id`)) as any[] | null)?.[0];
    const msg = Number(row?.pinned_message_id || 0);
    let ok = false;
    if (msg) {
      ok = !!(await quiet(tg('editMessageText', { chat_id: chat, message_id: msg, ...guidePayload() })));
      if (ok) {
        await quiet(tg('pinChatMessage', { chat_id: chat, message_id: msg, disable_notification: true }));
        await quiet(rpc('uhm_guide_complete', { p_chat: chat, p_message_id: msg, p_is_pinned: true, p_version: GUIDE_VERSION }));
      }
    }
    if (!ok) ok = !!(await quiet(publishGuide(chat, true), 'guide pin'));
    await ensureCommands(chat);
    await say(chat, thread, ok ? Z`📌 راهنمای جدید به~روز و پین شد.` : Z`⚠️ پین راهنما نشد؛ دسترسی پین ربات رو چک کنین.`, 20);
    return;
  }
  await say(chat, thread, guidePayload().text, 300, { reply_markup: guidePayload().reply_markup });
  await ensureCommands(chat);
}

// ───────────────────────────── game flow ─────────────────────────────
async function postBoard(v: any, silent: boolean) {
  const m = await quiet(tg('sendMessage', { ...where(v.chat_id, v.thread_id), text: renderBoard(v), ...HTML, disable_notification: silent }), 'board send');
  if (!m?.message_id) return null;
  if (!(await quiet(rpc('uhm_wd_attach', { p_id: v.id, p_msg: m.message_id })))) {
    await quiet(tg('deleteMessage', { chat_id: v.chat_id, message_id: m.message_id }));
    return null;
  }
  await quiet(rpc('uhm_wd_rendered', { p_id: v.id, p_rev: v.revision }));
  return m.message_id as number;
}
async function newRound(v: any, silent = false) {
  const id = await postBoard(v, silent);
  if (!id) await quiet(rpc('uhm_wd_cancel', { p_id: v.id }), 'cancel');
  return id;
}
async function relocate(v: any) {
  const old = Number(v.board || 0);
  const id = await postBoard(v, true);
  if (!id) return;
  const cur = await quiet(rpc('uhm_wd_view', { p_id: v.id }));
  if (Number(cur?.board) !== id) { await quiet(tg('deleteMessage', { chat_id: v.chat_id, message_id: id })); return; }
  if (old && old !== id) await quiet(tg('deleteMessage', { chat_id: v.chat_id, message_id: old }));
}
async function editBoard(v: any, mark = true) {
  if (!v?.board || v.state !== 'open') return;
  try {
    await tg('editMessageText', { chat_id: v.chat_id, message_id: v.board, text: renderBoard(v), ...HTML });
    if (mark) await quiet(rpc('uhm_wd_rendered', { p_id: v.id, p_rev: v.revision }));
  } catch (e) {
    if (/not found|can't be edited/i.test(String(e))) await relocate(v);
    else console.error('board edit', String(e));
  }
}
async function finish(v: any) {
  const text = renderResult(v);
  const s = await quiet(tg('sendMessage', { ...where(v.chat_id, v.thread_id), text, ...HTML, disable_notification: v.state !== 'won' }), 'result send');
  if (s?.message_id) {
    if (v.board) await quiet(tg('deleteMessage', { chat_id: v.chat_id, message_id: v.board }));
    await queueDelete(v.chat_id, [s.message_id], ['won', 'lost'].includes(v.state) ? 600 : 180, 'bot');
  } else if (v.board) {
    await quiet(tg('editMessageText', { chat_id: v.chat_id, message_id: v.board, text, ...HTML }), 'result edit');
  }
}
const START_ERR: Record<string, string> = {
  busy_other: Z`⏳ الان یه مسابقه~ی کلمه (زنجیره/سرعتی) در جریانه؛ بعد از تموم شدنش وردل رو شروع کنین.`,
  no_words: Z`فعلاً کلمه~ی تازه~ای برای این طول ندارم؛ یه طول دیگه امتحان کن.`,
  invalid: Z`طول کلمه باید بین ۳ تا ۹ باشه؛ مثلاً «وردل ۶».`,
};
async function start(chat: number, thread: number, from: any, mode: string, len: number | null) {
  if (await acBanned(chat, from.id)) { await say(chat, thread, BANNED_TEXT, 20); return 'banned'; }
  const p = { p_chat: chat, p_thread: thread, p_user: from.id, p_name: pname(from) };
  const res = mode === 'ladder' ? await rpc('uhm_wd_ladder_start', p) : await rpc('uhm_wd_start', { ...p, p_mode: mode, p_len: len });
  if (res?.round && !res.error) { await newRound(res.round); return 'ok'; }
  if (res?.error === 'already_open' && res.round) { await relocate(res.round); return 'open'; }
  if (res?.error === 'cooldown') return 'cooldown';
  await say(chat, thread, START_ERR[res?.error] || START_ERR.invalid, 25);
  return res?.error || 'error';
}

type Parsed = { act: 'start' | 'stop' | 'top' | 'help' | 'custom'; mode?: string; len?: number | null };
export function parseWordle(argRaw: string, slash: boolean): Parsed | null {
  const a = norm(argRaw);
  if (!a) return { act: 'start', mode: 'classic', len: 5 };
  if (/^(توقف|استاپ|stop|پایان|بستن|بس)$/i.test(a)) return { act: 'stop' };
  if (/^(برترین ?ها|برترین|top|جدول|رتبه ?بندی|رتبه ها|لیگ)$/i.test(a)) return { act: 'top' };
  if (/^(راهنما|help|قوانین|آموزش)$/i.test(a)) return { act: 'help' };
  if (/^(من|my|custom|کلمه ی? ?من)$/i.test(a)) return { act: 'custom' };
  if (/^(پلکانی|پله ای|پله|نردبان|نردبانی|ladder)$/i.test(a)) return { act: 'start', mode: 'ladder', len: null };
  const num = a.match(/(?:^|\s)(\d)(?:\s|$)/);
  const n = num ? Number(num[1]) : null;
  if (n !== null && (n < 3 || n > 9)) return slash ? { act: 'help' } : null;
  const rest = a.replace(/(?:^|\s)\d(?:\s|$)/, ' ').replace(/حرفی|حرف/g, ' ').replace(/\s+/g, ' ').trim();
  if (!rest) return { act: 'start', mode: 'classic', len: n ?? 5 };
  if (/^(دوقلو|دو قلو|twin|جفت)$/i.test(rest)) return { act: 'start', mode: 'twin', len: n ?? 5 };
  if (/^(سرعتی|سریع|blitz|speed)$/i.test(rest)) return { act: 'start', mode: 'blitz', len: n ?? 5 };
  if (/^(شانسی|تصادفی|random)$/i.test(rest)) return { act: 'start', mode: 'classic', len: n ?? 4 + Math.floor(Math.random() * 4) };
  return slash ? { act: 'help' } : null;
}
export function parseGroupCommand(text: string): { kind: 'wordle'; p: Parsed } | { kind: 'guide'; pin: boolean } | null {
  const raw = String(text || '').trim();
  const sl = raw.match(/^\/wordle(?:@UHM009_BOT)?(?:\s+([\s\S]*))?$/i);
  if (sl) { const p = parseWordle(sl[1] || '', true); return p ? { kind: 'wordle', p } : null; }
  if (/^\/(guide|help)(?:@UHM009_BOT)?(?:\s|$)/i.test(raw)) return { kind: 'guide', pin: false };
  if (/^\/pin(?:@UHM009_BOT)?(?:\s|$)/i.test(raw)) return { kind: 'guide', pin: true };
  if (raw.length > 40 || raw.startsWith('/')) return null;
  if (/^(پین\s+راهنما|پین\s+بازی)$/u.test(raw)) return { kind: 'guide', pin: true };
  if (/^(راهنمای\s+بازی|راهنمای\s+ربات)$/u.test(raw)) return { kind: 'guide', pin: false };
  const t = norm(raw);
  const fw = t.match(/^وردل(?:\s+(.*))?$/);
  if (fw) { const p = parseWordle(fw[1] || '', false); return p ? { kind: 'wordle', p } : null; }
  if (/^کلمه ?ی? ?من$/.test(t) || /^کلمهی من$/.test(t)) return { kind: 'wordle', p: { act: 'custom' } };
  if (/^(توقف|بستن|پایان) وردل$/.test(t)) return { kind: 'wordle', p: { act: 'stop' } };
  if (/^(برترین ?های? وردل|جدول وردل|لیگ وردل)$/.test(t)) return { kind: 'wordle', p: { act: 'top' } };
  if (/^(راهنمای وردل|قوانین وردل|وردل چیه)$/.test(t)) return { kind: 'wordle', p: { act: 'help' } };
  return null;
}
async function wordleCommand(m: any, p: Parsed) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 60, 'command');
  if (p.act === 'start') { await start(chat, thread, m.from, p.mode!, p.len ?? null); return; }
  if (p.act === 'help') { await say(chat, thread, HELP_TEXT, 120); return; }
  if (p.act === 'top') { await say(chat, thread, renderTop(await rpc('uhm_wd_top', { p_chat: chat })), 120); return; }
  if (p.act === 'stop') {
    const admin = await isAdmin(chat, m);
    const r = await rpc('uhm_wd_stop', { p_chat: chat, p_user: m.from.id, p_is_admin: admin });
    if (r?.round) await finish(r.round);
    else if (r?.error === 'not_owner') await say(chat, thread, Z`فقط شروع~کننده~ی بازی یا ادمین~ها می~تونن الان وردل رو ببندن (یا اگه ۹۰ ثانیه کسی حدس نزنه، هر کسی).`, 20);
    else await say(chat, thread, Z`الان وردلی در جریان نیست. با «وردل» یکی شروع کن!`, 15);
    return;
  }
  if (p.act === 'custom') {
    if (await acBanned(chat, m.from.id)) { await say(chat, thread, BANNED_TEXT, 20); return; }
    const r = await rpc('uhm_wd_custom_create', { p_chat: chat, p_thread: thread, p_user: m.from.id, p_name: pname(m.from) });
    if (r?.error === 'busy') { await say(chat, thread, Z`یه وردل در جریانه؛ بعد از تموم شدنش «کلمه~ی من» رو بزن.`, 20); return; }
    if (!r?.token) return;
    const link = `https://t.me/${BOT}?start=wd_${r.token}`;
    await say(chat, thread,
      Z`🤫 <b>${esc(clip(pname(m.from), 24))}</b> می~خواد یه کلمه برای گروه انتخاب کنه!\n👈 <a href="${link}">اینجا بزن</a> و کلمه~ت رو تو پی~وی ربات بفرست (۶ دقیقه فرصت داری).\nاگه گروه نتونه حلش کنه، ۵ امتیاز مال توئه 😈`,
      360);
  }
}

// guesses: any single Persian word of 3–9 letters during an open round
const WORD_RE = /^[\u0621-\u063a\u0641-\u064a\u064b-\u065f\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u06c0\u0629\u200c\u200d]{3,30}$/u;
const REACT: Record<string, string> = { unknown: '🤔', dup: '👀', cooldown: '😴', setter: '🤨' };
export async function onGuess(m: any, text: string, flags: Record<string, number> | null = null) {
  const chat = m.chat.id;
  const args = { p_chat: chat, p_thread: threadOf(m), p_user: m.from.id, p_name: pname(m.from), p_text: text, p_msg: m.message_id };
  let r: any;
  try {
    r = await rpc('uhm_wd_ac_guess', { ...args, p_flags: flags });
  } catch (e) {
    console.error('ac guess fallback', String(e));
    r = await rpc('uhm_wd_guess', args);
  }
  const st = r?.status;
  if (!st || st === 'skip') return false;
  if (st === 'banned') {
    await quiet(tg('deleteMessage', { chat_id: chat, message_id: m.message_id }));
    if (r.notice) await say(chat, threadOf(m), Z`⛔️ ${esc(clip(pname(m.from), 24))} از وردل محرومه؛ حدس~هاش حساب نمی~شه.`, 15);
    return true;
  }
  if (st !== 'ok') {
    await Promise.all([react(chat, m.message_id, REACT[st] || ''), queueDelete(chat, [m.message_id], 8, 'command')]);
    return true;
  }
  const v = r.round;
  const jobs: Promise<unknown>[] = [react(chat, m.message_id, r.reaction)];
  if (Array.isArray(r.delete) && r.delete.length) jobs.push(quiet(tg('deleteMessages', { chat_id: chat, message_ids: r.delete })));
  if (r.finished) jobs.push(finish(v));
  else if (!r.concurrent) jobs.push(r.relocate ? relocate(v) : editBoard(v));
  await Promise.all(jobs);
  return true;
}

// ───────────────────────────── anti-cheat ─────────────────────────────
// Detection lives in SQL (uhm_wd_ac_*). The front captures copy/paste traces, enforces bans,
// announces strikes and gives admins their tools. Admins are exempt from detection.
const INVIS = /[\u200b\u200e\u200f\u2060\ufeff\u00a0\u202a-\u202e\u2066-\u2069]/g;
const DIAC = /[\u064b-\u065f\u0670]/;
const FMT = new Set(['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'code', 'pre', 'blockquote', 'expandable_blockquote']);
export function guessCandidate(m: any, text: string): { word: string; flags: Record<string, number> | null } | null {
  let t = String(text || '').trim();
  if (!t || t.length > 40 || t.includes('\n')) return null;
  const f: Record<string, number> = {};
  if ((m?.entities || []).some((e: any) => FMT.has(e?.type))) f.fmt = 1;
  if (t.match(INVIS)) { f.inv = 1; t = t.replace(INVIS, '').trim(); }
  for (let pass = 0; pass < 2; pass++) {
    const li = t.match(/^(?:[0-9۰-۹]{1,2}\s*[.)\-–]|[-•*]\s)\s*/);
    if (li) { f.list = 1; t = t.slice(li[0].length).trim(); }
    if (/^(?:\*\*|__|`)|(?:\*\*|__|`)$/.test(t)) { f.md = 1; t = t.replace(/^[*_`]+|[*_`]+$/g, '').trim(); }
    if (/^["'«“”»]|["'«»“”]$/.test(t)) { f.quote = 1; t = t.replace(/^["'«“”»]+|["'«»“”]+$/g, '').trim(); }
  }
  if (DIAC.test(t)) f.diac = 1;
  if (!WORD_RE.test(t)) return null;
  return { word: t, flags: Object.keys(f).length ? f : null };
}

const AC_CHANNEL: Record<string, string> = {
  ai: Z`الگوی حدس~های «کمک~گرفته» (سازگاری و سرعت غیرعادی / ردِ کپی)`,
  know: Z`حل~های بعید (کلمه~ی درست وقتی هنوز گزینه~های زیادی باقی بود)`,
  viabot: Z`فرستادن کلمه با ربات اینلاین`,
};
const adminCache = new Map<number, { at: number; ids: number[] }>();
async function chatAdmins(chat: number): Promise<number[]> {
  const c = adminCache.get(chat);
  if (c && Date.now() - c.at < 300_000) return c.ids;
  const r = (await quiet(tg('getChatAdministrators', { chat_id: chat }), 'admins')) as any[] | null;
  const ids = (r || []).filter((x) => x?.user?.id && !x.user.is_bot).map((x) => Number(x.user.id));
  if (r) adminCache.set(chat, { at: Date.now(), ids });
  return ids;
}
async function isAdminId(chat: number, user: number) {
  const r = await quiet(tg('getChatMember', { chat_id: chat, user_id: user }));
  return ['creator', 'administrator'].includes((r as any)?.status);
}
async function dmAdmins(chat: number, text: string, reply_markup?: unknown) {
  let n = 0;
  for (const id of await chatAdmins(chat)) {
    if (await quiet(tg('sendMessage', { chat_id: id, text, ...HTML, ...(reply_markup ? { reply_markup } : {}) }))) n++;
  }
  return n;
}
const dm = (user: number, text: string) => quiet(tg('sendMessage', { chat_id: user, text, ...HTML }));
const bits = (x: unknown) => fa(Number(x || 0).toFixed(1));
const FLAG_FA: Record<string, string> = { fmt: Z`متن فرمت~دار`, md: Z`ستاره/علامت مارک~داون`, list: Z`شماره~ی لیست`, quote: Z`گیومه`, diac: Z`اعراب`, inv: Z`کاراکتر نامرئی` };
function renderEvidence(ev: any, c?: any) {
  const u = c || ev?.user || {};
  const L = [Z`📊 امتیاز شک: کمک~گرفتن ${bits(u.e_ai)} (در ${fa(u.ai_rounds || 0)} دست) · حل بعید ${bits(u.e_know)} (در ${fa(u.know_rounds || 0)} دست)`];
  const top: any[] = ev?.top || [];
  if (top.length) L.push(Z`🔎 حدس~های شاخص:`);
  for (const g of top) {
    const parts = [Z`${fa(g.len)} حرفی`];
    if (g.n != null) parts.push(Z`${fa(g.n)} گزینه~ی باقی`);
    if (g.hard) parts.push(g.cons ? Z`سازگار با رنگ~ها ✓` : Z`ناسازگار ✗`);
    if (g.lat != null) parts.push(Z`${fa(Math.round(Number(g.lat)))} ثانیه`);
    if (g.solved) parts.push(Z`حل کرد ✅`);
    const fl = Object.keys(g.flags || {}).map((k) => FLAG_FA[k] || k);
    if (fl.length) parts.push(Z`ردِ کپی: ${fl.join('، ')}`);
    L.push(`• «${esc(g.w)}» — ${parts.join(' · ')}`);
  }
  return L.join('\n');
}

async function acAnnounce(chat: number, thread: number, who: { id: number; name: string }, s: any, channel: string, c?: any) {
  const name = esc(clip(who.name, 24));
  const ev = await quiet(rpc('uhm_wd_ac_evidence', { p_chat: chat, p_user: who.id }));
  const detail = renderEvidence(ev, c);
  if (s.shadow) {
    await dmAdmins(chat, Z`🧪 <b>ضدتقلب وردل — حالت آزمایشی</b>\nاگه سیستم فعال بود، <b>${name}</b> (<code>${who.id}</code>) الان اخطار می~گرفت.\nدلیل: ${AC_CHANNEL[channel] || channel}\n\n${detail}\n\nهیچ اقدامی انجام نشد و کسی خبردار نشد. اگه به نظرتون اشتباهه، یعنی باید حساسیت کمتر بشه — بهم بگین.`);
    return;
  }
  const no = Number(s.strike_no || 0);
  const voided = Number(s.voided || 0) > 0 ? Z`\nامتیاز وردلِ اون دست (${fa(s.voided)}) باطل شد.` : '';
  if (s.banned) {
    await say(chat, thread, Z`⛔️ <b>${name}</b> به~خاطر اخطار سوم از همه~ی بازی~های وردل محروم شد.${voided}\nرفع محرومیت فقط با ادمین~هاست.`, 180);
    await dm(who.id, Z`⛔️ به~خاطر سومین اخطار ضدتقلب، از وردل گروه محروم شدی. حدس~هات دیگه حساب نمی~شه و نمی~تونی وردل شروع کنی.\nاگه فکر می~کنی اشتباه شده، همین~جا بنویس «اعتراض» (و اگه خواستی توضیحت رو هم بعدش بنویس) تا برای ادمین~ها فرستاده بشه.`);
  } else {
    await say(chat, thread, Z`⚠️ <b>اخطار ${fa(no)} از ۲ وردل برای ${name}</b>\nالگوی بازیت به استفاده از هوش مصنوعی یا ابزار کمکی می~خوره.${voided}\nاخطار سوم = محرومیت از وردل. بازی تمیز صفای بیشتری داره 🙂`, 60);
    await dm(who.id, Z`⚠️ <b>اخطار ${fa(no)} از ۲ وردل</b>\nسیستم ضدتقلب الگوی حدس~هات رو شبیه کمک گرفتن از هوش مصنوعی/ابزار دیده.${voided}\nاخطارها پاک نمی~شن و بار سوم از همه~ی وردل~ها محروم می~شی.\nاگه فکر می~کنی اشتباه شده، همین~جا بنویس «اعتراض».`);
  }
  const kb = { inline_keyboard: [[{ text: Z`↩️ لغو این اخطار`, callback_data: `wd:ac:u:${chat}:${who.id}:${no}` }]] };
  await dmAdmins(chat, Z`${s.banned ? '⛔️' : '⚠️'} <b>ضدتقلب وردل — اخطار ${fa(no)}${s.banned ? Z` (محرومیت)` : Z` از ۲`}</b>\nبازیکن: <b>${name}</b> (<code>${who.id}</code>)\nدلیل: ${AC_CHANNEL[channel] || channel}${voided}\n\n${detail}`, kb);
}

async function acPunish(chat: number, thread: number, c: any, round: number | null) {
  const uid = Number(c.user_id);
  if (await isAdminId(chat, uid)) { await quiet(rpc('uhm_wd_ac_exempt', { p_chat: chat, p_user: uid })); return; }
  const s = await rpc('uhm_wd_ac_strike', { p_chat: chat, p_user: uid, p_name: String(c.name || ''), p_round: round, p_channel: c.channel, p_evidence: c });
  if (s?.ok) await acAnnounce(chat, thread, { id: uid, name: String(c.name || '') }, s, c.channel, c);
}

async function acViaBot(m: any, text: string) {
  const t = String(text || '').replace(INVIS, '').trim();
  if (!WORD_RE.test(t) || m.from?.is_bot) return;
  const chat = m.chat.id;
  const r = await rpc('uhm_wd_ac_viabot', { p_chat: chat, p_thread: threadOf(m), p_text: t });
  if (!r?.hit || (await isAdmin(chat, m))) return;
  const s = await rpc('uhm_wd_ac_strike', {
    p_chat: chat, p_user: m.from.id, p_name: pname(m.from), p_round: r.round_id, p_channel: 'viabot',
    p_evidence: { via_bot: m.via_bot?.username || null, word: t },
  });
  if (s?.ok && !s.shadow) await quiet(tg('deleteMessage', { chat_id: chat, message_id: m.message_id }));
  if (s?.ok) await acAnnounce(chat, threadOf(m), { id: m.from.id, name: pname(m.from) }, s, 'viabot', null);
}

async function acBanned(chat: number, user: number) {
  const r = await quiet(rpc('uhm_wd_ac_check', { p_chat: chat, p_user: user }));
  return !!r?.banned;
}
const BANNED_TEXT = Z`⛔️ تو از وردل محرومی؛ رفع محرومیت فقط با ادمین~هاست. (اعتراض: تو پی~وی ربات بنویس «اعتراض»)`;

type AcCmd = { act: 'lift' | 'record' | 'forgive' | 'status' | 'mode'; arg: string; mode?: string };
export function parseAcCommand(text: string): AcCmd | null {
  const t = norm(text);
  if (t.length > 80) return null;
  let x = t.match(/^(?:رفع محرومیت|رفع ممنوعیت|آزادی|unban) وردل(?:\s+(.*))?$/i);
  if (x) return { act: 'lift', arg: x[1] || '' };
  x = t.match(/^(?:اخطار ?ها|اخطار ?های) وردل(?:\s+(.*))?$/);
  if (x) return { act: 'record', arg: x[1] || '' };
  x = t.match(/^بخشش اخطار(?: وردل)?(?:\s+(.*))?$/);
  if (x) return { act: 'forgive', arg: x[1] || '' };
  x = t.match(/^ضد ?تقلب(?: وردل)?(?:\s+(.*))?$/);
  if (x) {
    const a = (x[1] || '').trim();
    if (!a) return { act: 'status', arg: '' };
    const mode = /^(روشن|فعال|on)$/i.test(a) ? 'active' : /^(خاموش|غیر ?فعال|off)$/i.test(a) ? 'off' : /^(آزمایشی|ازمایشی|تست|shadow)$/i.test(a) ? 'shadow' : '';
    return mode ? { act: 'mode', arg: a, mode } : { act: 'status', arg: '' };
  }
  return null;
}
async function acTarget(m: any, arg: string): Promise<{ id: number; name: string } | null> {
  const rp = m.reply_to_message;
  if (rp?.from?.id && !rp.from.is_bot && !rp.forum_topic_created) return { id: Number(rp.from.id), name: pname(rp.from) };
  const tm = (m.entities || []).find((e: any) => e?.type === 'text_mention' && e.user?.id);
  if (tm) return { id: Number(tm.user.id), name: pname(tm.user) };
  const a = enDigits(arg || '').trim();
  const un = a.match(/@([A-Za-z0-9_]{4,32})/) || a.match(/^([A-Za-z][A-Za-z0-9_]{3,31})$/);
  if (un) {
    const f = await quiet(rpc('uhm_wd_ac_find_user', { p_chat: m.chat.id, p_username: un[1] }));
    if (f?.user_id) return { id: Number(f.user_id), name: String(f.name || un[1]) };
    return null;
  }
  const id = a.match(/^(\d{5,15})$/);
  if (id) return { id: Number(id[1]), name: id[1] };
  return null;
}
const MODE_FA = (c: any) =>
  c?.mode === 'shadow' ? Z`🧪 آزمایشی — فقط گزارش به ادمین~ها، بدون اخطار (${fa(c.days_left ?? 0)} روز مونده تا فعال شدن)`
    : c?.mode === 'off' ? Z`⏸ خاموش` : Z`✅ فعال`;

async function acCommand(m: any, c: AcCmd) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 60, 'command');
  const admin = await isAdmin(chat, m);
  if (c.act === 'record' && !admin) {
    const r = await quiet(rpc('uhm_wd_ac_check', { p_chat: chat, p_user: m.from.id }));
    const n = Number(r?.strikes || 0);
    await say(chat, thread, r?.banned ? BANNED_TEXT : n ? Z`⚠️ ${esc(clip(pname(m.from), 24))}، ${fa(n)} اخطار وردل داری (از ۲).` : Z`✅ ${esc(clip(pname(m.from), 24))}، هیچ اخطار وردلی نداری.`, 30);
    return;
  }
  if (!admin) { await say(chat, thread, Z`این دستور فقط برای ادمین~هاست.`, 10); return; }

  if (c.act === 'status' || c.act === 'mode' || (c.act === 'record' && !c.arg && !m.reply_to_message && !(m.entities || []).some((e: any) => e?.type === 'text_mention'))) {
    if (c.act === 'mode') await rpc('uhm_wd_ac_set_mode', { p_mode: c.mode });
    const st = await rpc('uhm_wd_ac_status', { p_chat: chat });
    const ban: any[] = st?.banned || [], warned: any[] = st?.warned || [];
    const L = [Z`🛡 <b>ضدتقلب وردل</b>`, Z`وضعیت: ${MODE_FA(st)}`, Z`دست~های بررسی~شده: ${fa(st?.audited_rounds || 0)}`];
    L.push(Z`⛔️ محروم~ها: ${ban.length ? ban.map((b) => esc(clip(b.name, 18))).join('، ') : 'هیچ~کس'}`);
    L.push(Z`⚠️ اخطار~دارها: ${warned.length ? warned.map((w) => `${esc(clip(w.name, 18))} (${fa(w.strikes)})`).join('، ') : 'هیچ~کس'}`);
    if (c.act === 'mode') L.push('', Z`حالت عوض شد ✔️`);
    L.push('', Z`<i>دستورها (ریپلای یا @یوزرنیم): «اخطارهای وردل» · «بخشش اخطار» · «رفع محرومیت وردل» · «ضدتقلب وردل روشن/خاموش/آزمایشی»</i>`);
    await say(chat, thread, L.join('\n'), 60);
    const top: any[] = st?.top || [], sh: any[] = st?.shadow_14d || [];
    if (top.length || sh.length) {
      const D = [Z`🛡 <b>جزئیات محرمانه~ی ضدتقلب وردل</b>`];
      if (sh.length) D.push(Z`🧪 اخطارهای آزمایشی ۱۴ روز اخیر: ` + sh.map((x) => esc(clip(x.name, 18))).join('، '));
      if (top.length) D.push(Z`🔎 بیشترین امتیاز شک (آستانه ${fa(st?.threshold ?? 12)}):`, ...top.map((x) => Z`• ${esc(clip(x.name, 18))} — کمک~گرفتن ${bits(x.ai)} (${fa(x.ai_rounds)} دست) · حل بعید ${bits(x.know)} (${fa(x.know_rounds)} دست)`));
      await dm(m.from.id, D.join('\n'));
    }
    return;
  }

  const who = await acTarget(m, c.arg);
  if (!who) { await say(chat, thread, Z`روی پیام اون شخص ریپلای کن یا @یوزرنیمش رو بنویس.`, 20); return; }
  const name = esc(clip(who.name, 24));
  if (c.act === 'record') {
    const r = await rpc('uhm_wd_ac_record', { p_chat: chat, p_user: who.id });
    await say(chat, thread, r?.banned ? Z`⛔️ ${name} از وردل محرومه.` : Z`📋 ${name}: ${fa(r?.strikes || 0)} اخطار وردل.`, 30);
    const H = (r?.history || []).map((h: any) =>
      `• ${h.kind === 'shadow' ? Z`🧪 آزمایشی` : Z`اخطار ${fa(h.no)}`} — ${new Date(h.at).toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' })}${h.revoked ? Z` (لغو شد)` : h.cleared ? Z` (پاک شد)` : ''}`);
    await dm(m.from.id, Z`📋 <b>پرونده~ی وردل ${name}</b> (<code>${who.id}</code>)\nاخطار فعال: ${fa(r?.strikes || 0)}${r?.banned ? Z` · ⛔️ محروم` : ''}\nحدس~های بررسی~شده (۳۰ روز): ${fa(r?.guesses_30d || 0)}\n\n${renderEvidence(r?.evidence)}${H.length ? '\n\n' + H.join('\n') : ''}`);
    return;
  }
  if (c.act === 'lift') {
    const r = await rpc('uhm_wd_ac_lift', { p_chat: chat, p_user: who.id, p_admin: m.from.id });
    if (!r?.ok) { await say(chat, thread, Z`${name} محرومیت یا اخطاری نداره.`, 20); return; }
    await say(chat, thread, Z`✅ ${r.was_banned ? 'محرومیت وردل' : 'اخطارهای وردل'} <b>${name}</b> برداشته شد و اخطارهاش صفر شد.`, 60);
    await dm(who.id, Z`✅ ادمین~ها ${r.was_banned ? 'محرومیت' : 'اخطارهای'} وردلت رو برداشتن و اخطارهات صفر شد. خوش برگشتی 🟩`);
    return;
  }
  if (c.act === 'forgive') {
    const r = await rpc('uhm_wd_ac_forgive', { p_chat: chat, p_user: who.id, p_admin: m.from.id });
    if (!r?.ok) { await say(chat, thread, Z`${name} اخطار وردلی نداره.`, 20); return; }
    const back = Number(r.restored || 0) > 0 ? Z` و ${fa(r.restored)} امتیازش برگشت` : '';
    await say(chat, thread, Z`↩️ یه اخطار وردل <b>${name}</b> بخشیده شد${back}. (اخطار فعلی: ${fa(r.strikes)} از ۲${r.was_banned ? Z` · محرومیت برداشته شد` : ''})`, 60);
    await dm(who.id, Z`↩️ ادمین~ها یکی از اخطارهای وردلت رو بخشیدن. اخطار فعلی: ${fa(r.strikes)} از ۲.`);
  }
}

async function acCallback(q: any) {
  const ans = (text = '', alert = false) => quiet(tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }));
  const x = String(q.data || '').match(/^wd:ac:([ul]):(-\d+):(\d+)(?::(\d+))?$/);
  if (!x) { await ans(); return; }
  const chat = Number(x[2]), user = Number(x[3]), no = Number(x[4] || 0);
  if (!(await isAdminId(chat, q.from.id))) { await ans(Z`فقط ادمین~های گروه`, true); return; }
  const cur = await quiet(rpc('uhm_wd_ac_check', { p_chat: chat, p_user: user }));
  let note = '';
  if (x[1] === 'u') {
    if (!cur || Number(cur.strikes) !== no) { await ans(Z`این اخطار قبلاً لغو یا عوض شده.`, true); return; }
    const r = await rpc('uhm_wd_ac_forgive', { p_chat: chat, p_user: user, p_admin: q.from.id });
    if (!r?.ok) { await ans(Z`اخطاری برای لغو نیست.`, true); return; }
    const back = Number(r.restored || 0) > 0 ? Z` و ${fa(r.restored)} امتیازش برگشت` : '';
    await say(chat, 0, Z`↩️ اخطار وردل <b>${esc(clip(r.name, 24))}</b> توسط ادمین لغو شد${back}.`, 60);
    await dm(user, Z`↩️ ادمین~ها اخطار وردلت رو لغو کردن. اخطار فعلی: ${fa(r.strikes)} از ۲.`);
    note = Z`↩️ لغو شد توسط ${esc(pname(q.from))}`;
  } else {
    const r = await rpc('uhm_wd_ac_lift', { p_chat: chat, p_user: user, p_admin: q.from.id });
    if (!r?.ok) { await ans(Z`این کاربر محرومیت یا اخطاری نداره.`, true); return; }
    await say(chat, 0, Z`✅ محرومیت/اخطارهای وردل <b>${esc(clip(r.name, 24))}</b> توسط ادمین برداشته شد.`, 60);
    await dm(user, Z`✅ ادمین~ها محرومیت و اخطارهای وردلت رو برداشتن. خوش برگشتی 🟩`);
    note = Z`✅ رفع شد توسط ${esc(pname(q.from))}`;
  }
  await ans(Z`انجام شد ✔️`);
  if (q.message?.message_id) {
    await quiet(tg('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }));
    await quiet(tg('sendMessage', { chat_id: q.message.chat.id, text: note, ...HTML, reply_parameters: { message_id: q.message.message_id } }));
  }
}

async function acAppeal(m: any, text: string) {
  const t = norm(text);
  const x = t.match(/^اعتراض(?:\s+([\s\S]*))?$/);
  if (!x) return false;
  const targets: any[] = (await quiet(rpc('uhm_wd_ac_appeal_targets', { p_user: m.from.id }))) || [];
  if (!targets.length) { await dm(m.from.id, Z`تو هیچ اخطار یا محرومیت وردلی نداری 🙂`); return true; }
  const day = new Date().toISOString().slice(0, 10);
  if (!(await quiet(rpc('uhm_wd_flag_once', { p_key: `appeal:${m.from.id}:${day}` })))) {
    await dm(m.from.id, Z`اعتراضت امروز فرستاده شده؛ ادمین~ها بررسی می~کنن.`);
    return true;
  }
  const why = esc(String(text).trim().replace(/^اعتراض\s*/, '').slice(0, 400));
  for (const g of targets) {
    const chat = Number(g.chat_id);
    const kb = { inline_keyboard: [[g.banned
      ? { text: Z`✅ رفع محرومیت`, callback_data: `wd:ac:l:${chat}:${m.from.id}` }
      : { text: Z`↩️ بخشش آخرین اخطار`, callback_data: `wd:ac:u:${chat}:${m.from.id}:${Number(g.strikes)}` }]] };
    const ev = await quiet(rpc('uhm_wd_ac_evidence', { p_chat: chat, p_user: m.from.id }));
    await dmAdmins(chat, Z`📨 <b>اعتراض به ضدتقلب وردل</b>\nاز: <b>${esc(clip(pname(m.from), 24))}</b> (<code>${m.from.id}</code>)\nوضعیت: ${g.banned ? Z`⛔️ محروم` : Z`⚠️ ${fa(g.strikes)} اخطار`}${why ? Z`\nتوضیح: «${why}»` : ''}\n\n${renderEvidence(ev)}`, kb);
  }
  await dm(m.from.id, Z`📨 اعتراضت برای ادمین~های گروه فرستاده شد. تصمیم با اوناست.`);
  return true;
}

async function acDailyReport(rep: any) {
  const chat = Number(rep.chat_id);
  const half = Number(rep.threshold ?? 12) / 2;
  const sh: any[] = rep.shadow_since || [];
  const top: any[] = (rep.top || []).filter((x: any) => Math.max(Number(x.ai || 0), Number(x.know || 0)) >= half);
  if (!sh.length && !top.length) return;
  const L = [Z`🧪 <b>گزارش روزانه~ی ضدتقلب وردل</b> — حالت آزمایشی (${fa(rep.days_left ?? 0)} روز مونده)`,
    Z`دست~های بررسی~شده از گزارش قبلی: ${fa(rep.rounds_since || 0)}`];
  if (sh.length) {
    L.push('', Z`⚠️ اگه سیستم فعال بود اخطار می~گرفتن:`);
    for (const s of sh) L.push(Z`• ${esc(clip(s.name, 18))} — ${AC_CHANNEL[s.channel] || s.channel}`);
  }
  if (top.length) {
    L.push('', Z`🔎 بیشترین امتیاز شک فعلی (آستانه~ی اخطار ${fa(rep.threshold ?? 12)}):`);
    for (const x of top) L.push(Z`• ${esc(clip(x.name, 18))} — کمک~گرفتن ${bits(x.ai)} (${fa(x.ai_rounds)} دست) · حل بعید ${bits(x.know)} (${fa(x.know_rounds)} دست)`);
  }
  L.push('', Z`<i>اگه اسم آدمای سالم این~جا زیاد میاد، بگین تا حساسیت رو کم کنم. بعد از دوره~ی آزمایشی خودکار فعال می~شه («ضدتقلب وردل خاموش» برای توقف).</i>`);
  await dmAdmins(chat, L.join('\n'));
}

// private "my word" flow
async function privateStart(m: any, token: string) {
  const r = await rpc('uhm_wd_custom_claim', { p_token: token, p_user: m.from.id });
  const t = r?.ok
    ? Z`🤫 <b>کلمه~ی مخفی~ت رو بفرست</b>\nیه کلمه~ی فارسی ۳ تا ۹ حرفی (از واژه~نامه). اگه خواستی بعد از خط تیره یه راهنما هم بذار:\n<code>پروانه - حشره~ی رنگی</code>\n\nراهنما از نیمه~ی بازی به گروه نشون داده می~شه.`
    : r?.error === 'not_yours'
      ? Z`این لینک مال کس دیگه~ست 🙂 برای خودت تو گروه بنویس «کلمه~ی من».`
      : Z`این لینک منقضی شده. دوباره تو گروه بنویس «کلمه~ی من».`;
  await quiet(tg('sendMessage', { chat_id: m.chat.id, text: t, ...HTML }), 'pm');
}
async function privateText(m: any) {
  const r = await rpc('uhm_wd_custom_submit', { p_user: m.from.id, p_name: pname(m.from), p_text: m.text });
  const st = r?.status;
  if (!st || st === 'none') return false;
  const msgs: Record<string, string> = {
    bad_format: Z`فقط یه کلمه~ی فارسی ۳ تا ۹ حرفی بفرست (راهنما اختیاریه):\n<code>پروانه - حشره~ی رنگی</code>`,
    stop: Z`این کلمه مجاز نیست؛ یه کلمه~ی دیگه بفرست.`,
    not_in_dict: Z`این کلمه تو واژه~نامه~ی ربات نیست؛ یه کلمه~ی رایج~تر بفرست تا گروه بتونه حدسش بزنه.`,
    busy: Z`الان تو گروه یه بازی دیگه در جریانه 😕 بعد از تموم شدنش دوباره «کلمه~ی من» رو بزن.`,
  };
  if (st === 'started' && r.round) {
    const id = await newRound(r.round);
    await quiet(tg('sendMessage', {
      chat_id: m.chat.id, ...HTML,
      text: id ? Z`✅ بازی با کلمه~ی «${esc(r.round.answers?.[0] ?? '')}» تو گروه شروع شد! ببینیم می~تونن حدس بزنن 😈\nخودت حدس نزن 😉 اگه نتونن، +۵ امتیاز می~گیری.`
        : Z`⚠️ نتونستم صفحه~ی بازی رو تو گروه بفرستم. دوباره امتحان کن.`,
    }));
    return true;
  }
  await quiet(tg('sendMessage', { chat_id: m.chat.id, text: msgs[st] || msgs.bad_format, ...HTML }));
  return true;
}

async function wdCallback(q: any) {
  const chat = Number(q.message?.chat?.id || 0);
  const data = String(q.data || '');
  const ans = (text = '', alert = false) => quiet(tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }));
  if (!isGroup(q.message?.chat) || !q.from?.id) { await ans(Z`این دکمه فقط تو گروه کار می~کنه`); return; }
  const thread = threadOf(q.message);
  if (data === 'wd:new' || data === 'wd:ladder') {
    const r = await start(chat, thread, q.from, data === 'wd:ladder' ? 'ladder' : 'classic', data === 'wd:ladder' ? null : 5);
    await ans(r === 'ok' ? Z`وردل شروع شد! کلمه~ها رو تو گروه تایپ کنین 🟩` : r === 'open' ? Z`یه وردل در جریانه؛ صفحه~ش رو آوردم پایین 👇` : r === 'banned' ? Z`⛔️ تو از وردل محرومی` : '', r === 'banned');
    return;
  }
  if (data === 'wd:fun:random' || data === 'wd:fun:score') {
    // Re-use uhm-group-fun's own command paths with a synthetic command message.
    // message_id is null on purpose: fun then skips cleanup/dashboard/numeric handling for it.
    const games = ['quiz', 'either', 'word', 'number'];
    const cmd = data === 'wd:fun:score' ? '/score' : '/' + games[Math.floor(Math.random() * games.length)];
    const synthetic = {
      update_id: 0,
      message: { message_id: null, date: Math.floor(Date.now() / 1000), chat: q.message.chat, from: q.from, text: cmd, entities: [{ type: 'bot_command', offset: 0, length: cmd.length }] },
    };
    await ans(data === 'wd:fun:score' ? '' : Z`🎲 ${cmd}`);
    await quiet(forward(JSON.stringify(synthetic), HOOK), 'fun bridge');
    return;
  }
  await ans();
}

// ───────────────────────────── background tick ─────────────────────────────
export async function tick() {
  const w = await rpc('uhm_wd_tick_work');
  const out = { due: 0, ladders: 0, guides: 0, audits: 0, reports: 0 };
  for (const it of w?.due || []) {
    out.due++;
    if (it.type === 'finished') await quiet(finish(it.round), 'tick finish');
    else if (it.type === 'render') await quiet(editBoard(it.round, false), 'tick render');
  }
  for (const sid of w?.ladders || []) {
    out.ladders++;
    const x = await quiet(rpc('uhm_wd_ladder_next', { p_series: sid }), 'ladder next');
    if (x?.type === 'next' && x.round) await newRound(x.round, true);
    else if (x?.type === 'summary') {
      const s = await quiet(tg('sendMessage', { ...where(x.chat_id, x.thread_id), text: renderLadderSummary(x), ...HTML }), 'ladder summary');
      if (s?.message_id) await queueDelete(x.chat_id, [s.message_id], 900, 'bot');
    }
  }
  for (const g of w?.guides || []) {
    out.guides++;
    await quiet(upgradeGuide(Number(g.chat_id), Number(g.message_id), !!g.is_pinned), 'guide upgrade');
  }
  for (const rid of w?.audits || []) {
    out.audits++;
    const a = await quiet(rpc('uhm_wd_ac_audit', { p_round: rid }), 'ac audit');
    for (const c of a?.candidates || []) await quiet(acPunish(Number(a.chat_id), Number(a.thread_id || 0), c, Number(rid)), 'ac punish');
  }
  for (const rep of w?.reports || []) {
    out.reports++;
    await quiet(acDailyReport(rep), 'ac report');
  }
  return out;
}
async function setup(action: string) {
  if (action === 'hook' || action === 'unhook') {
    const url = action === 'hook' ? SELF_URL : FUN_URL;
    const r = await tg('setWebhook', { url, secret_token: HOOK, allowed_updates: ['message', 'callback_query'], max_connections: 40 });
    return { ok: r, url };
  }
  const info = await tg('getWebhookInfo', {});
  return { url: info?.url, pending: info?.pending_update_count, last_error: info?.last_error_message, last_error_date: info?.last_error_date, allowed: info?.allowed_updates };
}

// ───────────────────────────── router ─────────────────────────────
async function forward(raw: string, hdr: string) {
  try {
    const r = await fetch(FUN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': hdr }, body: raw });
    return new Response(await r.text(), { status: r.status });
  } catch (e) {
    console.error('forward failed', String(e));
    return new Response('Error', { status: 500 });
  }
}
const OK = () => new Response('ok');
export async function handleUpdate(u: any, raw: string, hdr: string): Promise<Response> {
  const q = u?.callback_query;
  if (q) {
    if (String(q.data || '').startsWith('wd:ac:')) { await quiet(acCallback(q), 'ac callback'); return OK(); }
    if (String(q.data || '').startsWith('wd:')) { await quiet(wdCallback(q), 'wd callback'); return OK(); }
    return await forward(raw, hdr);
  }
  const m = u?.message;
  const text = typeof m?.text === 'string' ? m.text : '';
  if (m?.via_bot && text && isGroup(m.chat) && m.from?.id && Number.isSafeInteger(m?.message_id)) {
    const fwd = forward(raw, hdr);
    await quiet(acViaBot(m, text), 'ac viabot');
    return await fwd;
  }
  const human = m?.from?.id && !m.from.is_bot && !m.via_bot && Number.isSafeInteger(m?.message_id);
  if (!human || !text) return await forward(raw, hdr);

  if (isGroup(m.chat)) {
    if (m.forward_origin || m.forward_date) return await forward(raw, hdr);
    const ac = parseAcCommand(text);
    if (ac) { await quiet(acCommand(m, ac), 'ac command'); return OK(); }
    const c = parseGroupCommand(text);
    if (c?.kind === 'wordle') { await quiet(wordleCommand(m, c.p), 'wordle command'); return OK(); }
    if (c?.kind === 'guide') { await quiet(guideCommand(m, c.pin), 'guide command'); return OK(); }
    const cand = guessCandidate(m, text);
    if (cand) {
      const fwd = forward(raw, hdr);
      const used = await quiet(onGuess(m, cand.word, cand.flags), 'guess');
      const fr = await fwd;
      return used ? OK() : fr;
    }
    return await forward(raw, hdr);
  }
  if (m.chat?.type === 'private') {
    const st = text.trim().match(/^\/start(?:@UHM009_BOT)?\s+wd_([a-f0-9]{6,32})$/i);
    if (st) { await quiet(privateStart(m, st[1]), 'pm start'); return OK(); }
    if (/^\s*اعتراض/.test(text) && text.length <= 600) {
      if (await quiet(acAppeal(m, text), 'appeal')) return OK();
    }
    if (!text.startsWith('/') && text.length <= 200) {
      const used = await quiet(privateText(m), 'pm text');
      if (used) return OK();
    }
  }
  return await forward(raw, hdr);
}

async function serve(req: Request) {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!BASE || !KEY || !TOKEN || !HOOK || !JOB) return new Response('Not configured', { status: 503 });
  if (req.headers.get('x-uhm-job-secret') === JOB) {
    const b = await req.json().catch(() => ({}));
    try {
      return Response.json(b?.action ? await setup(String(b.action)) : await tick());
    } catch (e) {
      console.error('wordle job failed', String(e));
      return Response.json({ error: String(e) }, { status: 500 });
    }
  }
  const hdr = req.headers.get('x-telegram-bot-api-secret-token') || '';
  if (hdr !== HOOK) return new Response('Unauthorized', { status: 401 });
  const raw = await req.text();
  let u: any;
  try { u = JSON.parse(raw); } catch { return new Response('Bad request', { status: 400 }); }
  return await handleUpdate(u, raw, hdr);
}
if (!Deno.env.get('UHM_WD_TEST')) Deno.serve(serve);
