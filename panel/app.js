// UHM admin panel — Telegram Mini App (Preact + htm, no build step).
// Tabs: 🎮 live · 🏆 league · 👥 people · 🛡 manage · 📊 stats.  See docs/ADMIN_PANEL.md.
import {
  createContext,
  html,
  render,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "./vendor/preact-htm.js";
import { ApiError, call, confirmBox, demo, haptic, initData, liveStream, tg } from "./api.js";

// ── constants ──────────────────────────────────────────────────────────────
export const GAMES = {
  wordle: { ico: "🟩", name: "وردل" },
  quiz: { ico: "🧠", name: "کوییز" },
  number: { ico: "🔢", name: "کد عددی" },
  word: { ico: "🔤", name: "حدس کلمه" },
  either: { ico: "⚖️", name: "دوراهی" },
  dooz: { ico: "⭕", name: "دوز" },
  duel: { ico: "⚔️", name: "دوئل" },
  race: { ico: "🏁", name: "مسابقه کلمات" },
  chain: { ico: "🔗", name: "زنجیره" },
  admin: { ico: "🛡", name: "ادمین" },
  bonus: { ico: "🎁", name: "جایزه" },
  medal: { ico: "🏅", name: "مدال" },
};
const PLAY_GAMES = ["wordle", "quiz", "number", "word", "either", "dooz", "duel", "race", "chain"];
const gname = (g) => GAMES[g]?.name || g || "همه";
const gico = (g) => GAMES[g]?.ico || "🎮";
const gvar = (g) => `--g: var(--g-${GAMES[g] ? g : "admin"})`;

const WD_MODES = { classic: "کلاسیک", twin: "دوقلو", blitz: "سرعتی", ladder: "پلکانی", custom: "کلمه‌ی دلخواه" };
const DUEL_ROOMS = { dice: "🎲 تاس", rps: "✊ سنگ‌کاغذ‌قیچی", dooz: "⭕ دوز", quiz: "🧠 کوییز", number: "🔢 عدد" };
const CLEAN_GAMES = [["number", "🔢 کد ۴ رقمی"], ["wordle", "🟩 وردل"]];
const CLEAN_MODES = [["best3", "۳ آخر + بهترین"], ["last5", "۵ آخر"], ["off", "خاموش"]];
const ACTIONS = {
  points: "امتیاز",
  bulk_points: "جایزه‌ی گروهی",
  void: "ابطال بازی",
  ban: "محرومیت",
  unban: "رفع محرومیت",
  ac_lift: "رفع قفل وردل",
  set_game: "روشن/خاموش بازی",
  quiet: "حالت سکوت",
  multiplier: "ضریب امتیاز",
  clean: "مرتب‌سازی پیام بازی",
  close: "بستن بازی",
  undo: "برگشت",
  warn: "اخطار",
  start: "شروع بازی",
  winners: "اعلام برنده‌ها",
};
const ERRORS = {
  network: "اینترنت قطع است یا سرور در دسترس نیست",
  forbidden: "فقط ادمین‌های ربات دسترسی دارند",
  bad_auth: "امضای تلگرام معتبر نیست؛ پنل را دوباره باز کن",
  expired: "نشست منقضی شده؛ پنل را دوباره باز کن",
  not_open: "این بازی دیگر باز نیست",
  already_void: "این بازی قبلاً باطل شده",
  still_open: "بازی هنوز تمام نشده؛ اول ببندش",
  no_points: "این بازی امتیازی نداده",
  no_players: "این بازی بازیکنی ندارد",
  cannot_undo: "این کار برگشت‌پذیر نیست یا قبلاً برگشته",
  bad_points: "مقدار امتیاز معتبر نیست",
  bad_time: "زمان معتبر نیست",
  bad_target: "بازیکن معتبر نیست",
  not_found: "پیدا نشد",
  empty: "متن خالی است",
  unavailable: "این امکان فعلاً در دسترس نیست",
  blocked: "این کاربر ربات را استارت نکرده یا بلاکش کرده",
  game_off: "این بازی خاموش است",
  quiet: "حالت سکوت روشن است",
};
const errText = (e) => ERRORS[e?.code || e] || `خطا: ${e?.code || e}`;

// ── formatting ─────────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat("fa-IR");
export const fa = (n) => (n === null || n === undefined || n === "" ? "—" : nf.format(Number(n)));
const signed = (n) => (Number(n) > 0 ? "+" : Number(n) < 0 ? "−" : "") + fa(Math.abs(Number(n)));
const pdate = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { day: "numeric", month: "long", timeZone: "Asia/Tehran" });
const ptime = new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tehran" });
const ts = (x) => (x ? new Date(x).getTime() : 0);
function ago(x) {
  if (!x) return "—";
  const s = Math.max(0, (Date.now() - ts(x)) / 1000);
  if (s < 45) return "همین الان";
  if (s < 3600) return `${fa(Math.round(s / 60))} دقیقه پیش`;
  if (s < 86400) return `${fa(Math.round(s / 3600))} ساعت پیش`;
  if (s < 86400 * 30) return `${fa(Math.round(s / 86400))} روز پیش`;
  return pdate.format(new Date(x));
}
function left(x) {
  const s = Math.round((ts(x) - Date.now()) / 1000);
  if (!x) return "";
  if (s <= 0) return "۰:۰۰";
  const m = Math.floor(s / 60);
  if (m >= 120) return `${fa(Math.round(m / 60))} ساعت`;
  return `${fa(m)}:${fa(s % 60).padStart(2, "۰")}`;
}
function until(x) {
  if (!x) return "دائمی";
  const s = (ts(x) - Date.now()) / 1000;
  if (s <= 0) return "تمام شده";
  if (s < 3600) return `${fa(Math.ceil(s / 60))} دقیقه‌ی دیگر`;
  if (s < 86400) return `${fa(Math.ceil(s / 3600))} ساعت دیگر`;
  return `${fa(Math.ceil(s / 86400))} روز دیگر`;
}
const weekLabel = (start) => {
  const a = new Date(start);
  const b = new Date(ts(start) + 6 * 864e5);
  return `${pdate.format(a)} تا ${pdate.format(b)}`;
};

// ── small hooks ────────────────────────────────────────────────────────────
const tickers = new Set();
setInterval(() => tickers.forEach((f) => f()), 1000);
function useTick() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set((x) => x + 1);
    tickers.add(f);
    return () => tickers.delete(f);
  }, []);
}

/** Loads op(args) and reloads when deps change. Returns [data, reload, error]. */
function useLoad(op, args, deps) {
  const [st, setSt] = useState({ data: null, err: null });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const data = await call(op, args);
      if (my === seq.current) setSt({ data, err: null });
    } catch (e) {
      if (my === seq.current) setSt((s) => ({ data: s.data, err: e }));
    }
  }, deps);
  useEffect(() => {
    setSt({ data: null, err: null });
    load();
  }, [load]);
  return [st.data, load, st.err];
}

// ── app context (toasts, sheets, chat) ─────────────────────────────────────
const Ctx = createContext(null);
const useApp = () => useContext(Ctx);

// ── atoms ──────────────────────────────────────────────────────────────────
function Ava({ id, name, size = "" }) {
  const h = (Math.abs(Number(id) || 7) * 47) % 360;
  const ch = (String(name || "?").trim().match(/[\p{L}\p{N}]/u) || ["?"])[0];
  return html`<span class=${"ava " + size} style=${`--h:${h}`}>${ch}</span>`;
}

function Timer({ at }) {
  useTick();
  if (!at) return null;
  const s = (ts(at) - Date.now()) / 1000;
  return html`<span class=${"timer" + (s < 30 ? " low" : "")}>⏱ ${left(at)}</span>`;
}

function Empty({ big = "🌙", title, text }) {
  return html`<div class="empty"><div class="big">${big}</div><b>${title}</b>${text}</div>`;
}

function Skel({ n = 3 }) {
  return html`${Array.from({ length: n }, () => html`<div class="skel"></div>`)}`;
}

function Err({ err, retry }) {
  if (!err) return null;
  return html`<div class="banner"><span class="grow">⚠️ ${errText(err)}</span>${
    retry && html`<button class="btn sm" onClick=${retry}>دوباره</button>`
  }</div>`;
}

function Section({ title, sub, children, right }) {
  return html`<div class="section-title"><span>${title} ${
    sub && html`<small>${sub}</small>`
  }</span>${right}</div>${children}`;
}

function Seg({ value, options, onChange }) {
  return html`<div class="seg">${
    options.map(([v, label]) =>
      html`<button class=${value === v ? "on" : ""} onClick=${() => {
        haptic.pick();
        onChange(v);
      }}>${label}</button>`
    )
  }</div>`;
}

function Pick({ value, options, onChange, tone = "" }) {
  return html`<div class="pick">${
    options.map(([v, label]) =>
      html`<button class=${value === v ? "on " + tone : ""} onClick=${() => {
        haptic.pick();
        onChange(v);
      }}>${label}</button>`
    )
  }</div>`;
}

function Switch({ on, onChange, disabled }) {
  return html`<button class=${"switch" + (on ? " on" : "")} disabled=${disabled} aria-pressed=${on} onClick=${() =>
    onChange(!on)}></button>`;
}

function Player({ p, onClick, extra }) {
  return html`
    <button class="player"
      onClick=${onClick}><${Ava} id=${p.id} name=${p.name} /><span>${p.name}</span>${extra}</button>
  `;
}

function Delta({ row }) {
  if (row.prev_rank === undefined) return null;
  if (row.prev_rank === null) return html`<span class="delta up">جدید</span>`;
  const d = row.prev_rank - row.rank;
  if (!d) return html`<span class="delta faint">•</span>`;
  return html`<span class=${"delta " + (d > 0 ? "up" : "down")}>${d > 0 ? "▲" : "▼"}${fa(Math.abs(d))}</span>`;
}

// ── sheet shell ────────────────────────────────────────────────────────────
function Sheet({ title, lead, full, children, close }) {
  return html`
    <div class="backdrop" onClick=${close}></div>
    <div class=${"sheet" + (full ? " full" : "")} role="dialog">
      ${!full && html`<div class="grab"></div>`}
      ${full && html`
        <div
          class="topbar"><button class="icon-btn" onClick=${close} aria-label="بستن">✕</button><div class="grow"></div></div>
      `}
      ${title && html`<h2>${title}</h2>`} ${lead && html`<p class="lead">${lead}</p>`} ${children}
    </div>
  `;
}

/** Runs an action with busy state + toast. Dangerous actions ask a second time. */
function useAction() {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (op, args, { ok, danger, after } = {}) => {
    if (busy) return null;
    if (danger) {
      const yes = await confirmBox(`⚠️ ${danger}\n\nکار حساسی است و به همه‌ی ادمین‌ها خبر داده می‌شود. مطمئنی؟`);
      if (!yes) return null;
    }
    setBusy(true);
    try {
      const r = await call(op, { ...args, chat: args.chat ?? app.chat });
      if (r?.error) throw new ApiError(r.error, 400);
      haptic.ok();
      if (ok) app.toast(typeof ok === "function" ? ok(r) : ok, "good", r?.audit_id ? r.audit_id : null);
      app.bump();
      after?.(r);
      return r;
    } catch (e) {
      haptic.bad();
      app.toast(errText(e), "bad");
      return null;
    } finally {
      setBusy(false);
    }
  };
  return [run, busy];
}

// ── sheets: points / ban / warn / note / bulk / void / pick / start / winners ──
function PointsSheet({ close, user, name, chat }) {
  const [sign, setSign] = useState(1);
  const [amount, setAmount] = useState(5);
  const [custom, setCustom] = useState("");
  const [reason, setReason] = useState("");
  const [run, busy] = useAction();
  const value = sign * (custom ? Math.abs(parseInt(custom, 10) || 0) : amount);
  const submit = () =>
    run("points", { chat, user, name, points: value, reason }, {
      danger: Math.abs(value) >= 50 ? `${signed(value)} امتیاز برای ${name}` : null,
      ok: `${signed(value)} امتیاز برای ${name} ثبت شد (بی‌صدا)`,
      after: close,
    });
  return html`
    <${Sheet} close=${close} title="± امتیاز" lead=${html`برای <b>${name}</b> · کاملاً بی‌صدا؛ هیچ پیامی در گروه نمی‌رود.`}>
      <${Seg} value=${sign} onChange=${setSign} options=${[[1, "➕ دادن"], [-1, "➖ گرفتن"]]} />
      <label class="field"><span>مقدار</span>
          <${Pick} value=${custom ? null : amount} tone=${sign > 0 ? "good" : "bad"} onChange=${(v) => {
            setAmount(v);
            setCustom("");
          }} options=${[1, 2, 3, 5, 10, 20, 50].map((n) => [n, fa(n)])} />
          <input class="input mt" inputmode="numeric" placeholder="مقدار دلخواه" value=${custom} onInput=${(e) =>
            setCustom(e.target.value.replace(/[^\d۰-۹]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)))} />
        </label>
      <label class="field"><span>دلیل (فقط برای ادمین‌ها)</span>
          <input class="input" maxlength="300" placeholder="مثلاً: کمک به گروه" value=${reason} onInput=${(e) =>
            setReason(e.target.value)} />
        </label>
      <div class="sheet-actions">
        <button class=${"btn grow " + (sign > 0 ? "good" : "danger")} disabled=${busy || !value} onClick=${submit}>
            ${busy ? "…" : `${signed(value)} امتیاز`}
          </button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

const BAN_TIMES = [[60, "۱ ساعت"], [1440, "۱ روز"], [10080, "۷ روز"], [0, "دائمی"]];
function BanSheet({ close, user, name, chat, game: g0 }) {
  const [game, setGame] = useState(g0 || "all");
  const [mins, setMins] = useState(1440);
  const [reason, setReason] = useState("");
  const [warnFirst, setWarnFirst] = useState(false);
  const [run, busy] = useAction();
  const submit = async () => {
    const danger = game === "all" || mins === 0
      ? `محرومیت ${mins === 0 ? "دائمی" : ""} ${name} از ${game === "all" ? "همه‌ی بازی‌ها" : gname(game)}`
      : null;
    if (warnFirst) {
      const w = await run("warn", { chat, user, text: reason || "" }, {});
      if (!w) return;
    }
    await run("ban", { chat, user, name, game, minutes: mins, reason }, {
      danger,
      ok: `${name} محروم شد`,
      after: close,
    });
  };
  return html`
    <${Sheet} close=${close} title="⛔ محرومیت" lead=${html`<b>${name}</b> از این به بعد امتیاز نمی‌گیرد و نمی‌تواند بازی کند. امتیازهای قبلی می‌ماند.`}>
      <label class="field"><span>از کدام بازی؟</span>
          <${Pick} value=${game} tone="bad" onChange=${setGame} options=${[
            ["all", "🚫 همه"],
            ...PLAY_GAMES.map((x) => [x, `${gico(x)} ${gname(x)}`]),
          ]} />
        </label>
      <label
        class="field"><span>مدت</span><${Pick} value=${mins} tone="bad" onChange=${setMins} options=${BAN_TIMES} /></label>
      <label class="field"><span>دلیل (فقط برای ادمین‌ها)</span>
          <input class="input" maxlength="300" value=${reason} onInput=${(e) =>
            setReason(e.target.value)} placeholder="اختیاری" />
        </label>
      <div class="row mt" style="padding:10px 4px">
        <div class="grow">
          <div class="name">اول اخطار خصوصی بفرست</div>
          <div class="sub">پیام کوتاه در پی‌وی (اگر ربات را استارت کرده باشد)</div>
        </div>
        <${Switch} on=${warnFirst} onChange=${setWarnFirst} />
      </div>
      <div class="sheet-actions">
        <button class="btn danger grow" disabled=${busy} onClick=${submit}>${busy ? "…" : "محروم کن"}</button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

function WarnSheet({ close, user, name, chat }) {
  const [text, setText] = useState("");
  const [run, busy] = useAction();
  return html`
    <${Sheet} close=${close} title="⚠️ اخطار خصوصی" lead=${html`پیامی که فقط <b>${name}</b> در پی‌وی ربات می‌بیند. در گروه چیزی نوشته نمی‌شود.`}>
      <label class="field"><span>متن اخطار</span>
          <textarea class="input" maxlength="600" placeholder="خالی بماند = متن پیش‌فرض محترمانه" value=${text} onInput=${(
            e,
          ) => setText(e.target.value)}></textarea>
        </label>
      <div class="sheet-actions">
        <button class="btn primary grow" disabled=${busy} onClick=${() =>
          run("warn", { chat, user, text }, { ok: (r) => r?.delivered ? "اخطار فرستاده شد" : "ثبت شد", after: close })}>
            ${busy ? "…" : "بفرست"}
          </button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

function NoteSheet({ close, user, name, chat, onDone }) {
  const [body, setBody] = useState("");
  const [run, busy] = useAction();
  return html`
    <${Sheet} close=${close} title="📝 یادداشت ادمین" lead=${html`درباره‌ی <b>${name}</b> · فقط ادمین‌ها می‌بینند.`}>
      <textarea class="input" maxlength="2000" value=${body} onInput=${(e) => setBody(e.target.value)}></textarea>
      <div class="sheet-actions">
        <button class="btn primary grow" disabled=${busy || !body.trim()} onClick=${() =>
          run("note_add", { chat, user, body }, {
            ok: "یادداشت ذخیره شد",
            after: () => {
              onDone?.();
              close();
            },
          })}>ذخیره</button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

function BulkSheet({ close, game }) {
  const [pts, setPts] = useState(2);
  const [reason, setReason] = useState("");
  const [run, busy] = useAction();
  const n = game.players?.length || 0;
  return html`
    <${Sheet} close=${close} title="🎁 جایزه به همه‌ی شرکت‌کننده‌ها" lead=${`${gico(game.kind)} ${gname(game.kind)} · ${
      fa(n)
    } نفر · بی‌صدا`}>
      <div class="players">${(game.players || []).map((p) =>
        html`<span class="player"><${Ava} id=${p.id} name=${p.name} /><span>${p.name}</span></span>`
      )}</div>
      <label class="field"><span>امتیاز برای هر نفر</span>
          <${Pick} value=${pts} tone=${pts > 0 ? "good" : "bad"} onChange=${setPts} options=${[-2, -1, 1, 2, 3, 5, 10]
            .map((x) => [x, signed(x)])} />
        </label>
      <label
        class="field"><span>دلیل</span><input class="input" maxlength="300" value=${reason} onInput=${(e) =>
          setReason(e.target.value)} /></label>
      <div class="sheet-actions">
        <button class="btn good grow" disabled=${busy || !n} onClick=${() =>
          run("bulk_points", { kind: game.kind, id: game.id, points: pts, reason, chat: game.chat_id }, {
            danger: `${signed(pts)} امتیاز برای ${fa(n)} نفر`,
            ok: (r) => `${signed(pts)} برای ${fa(r.count)} نفر ثبت شد`,
            after: close,
          })}>${busy ? "…" : `${signed(pts)} × ${fa(n)}`}</button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

function VoidSheet({ close, game }) {
  const [reason, setReason] = useState("");
  const [run, busy] = useAction();
  return html`
    <${Sheet} close=${close} title="🧯 ابطال بازی" lead=${`همه‌ی امتیازهای این ${gname(game.kind)} پس گرفته می‌شود (${
      fa(game.points)
    } امتیاز). هفته‌ای که بازی در آن بوده اصلاح می‌شود. قابل برگشت.`}>
      <div class="list card">${(game.winners || []).map((w) =>
        html`
          <div class="row">
            <${Ava} id=${w.id} name=${w.name} size="md" />
            <div class="grow">
              <div class="name">${w.name}</div>
            </div>
            <div class="pts">${signed(-w.points)}</div>
          </div>
        `
      )}</div>
      <label
        class="field"><span>دلیل</span><input class="input" maxlength="300" value=${reason} onInput=${(e) =>
          setReason(e.target.value)} placeholder="مثلاً: سؤال اشتباه بود" /></label>
      <div class="sheet-actions">
        <button class="btn danger grow" disabled=${busy} onClick=${() =>
          run("void", { kind: game.kind, id: game.id, reason, chat: game.chat_id }, {
            danger: `ابطال ${gname(game.kind)} و پس گرفتن ${fa(game.points)} امتیاز`,
            ok: "بازی باطل شد",
            after: close,
          })}>باطل کن</button>
        <button class="btn" onClick=${close}>انصراف</button>
      </div>
      <//>
  `;
}

function PickPlayerSheet({ close, players, title, onPick }) {
  return html`
    <${Sheet} close=${close} title=${title}>
      <div class="list card">${players.map((p) =>
        html`
          <button class="row tap" style="width:100%"
            onClick=${() => {
              close();
              onPick(p);
            }}><${Ava} id=${p.id} name=${p.name} size="md" /><div class="grow"><div class="name">${p
              .name}</div></div><span class="faint">‹</span></button>
        `
      )}</div>
      <//>
  `;
}

/** Search any member of the group (for ± points / ban from the league tab). */
function FindPersonSheet({ close, title, onPick }) {
  const app = useApp();
  const [q, setQ] = useState("");
  const [list, setList] = useState(null);
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        setList(await call("people", { chat: app.chat, q }));
      } catch (e) {
        app.toast(errText(e), "bad");
      }
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q]);
  return html`
    <${Sheet} close=${close} title=${title}>
      <div
        class="search"><span>🔎</span><input placeholder="نام، @یوزرنیم یا آیدی" value=${q} onInput=${(e) =>
          setQ(e.target.value)} /></div>
      <div class="list card mt">${list === null
        ? html`<${Skel} n=${2} />`
        : list.length === 0
        ? html`<${Empty} big="🔍" title="کسی پیدا نشد" />`
        : list.slice(0, 60).map(
          (p) =>
            html`
              <button class="row tap" style="width:100%"
                onClick=${() => {
                  close();
                  onPick({ id: p.user_id, name: p.name });
                }}><${Ava} id=${p.user_id} name=${p.name} size="md" /><div class="grow"><div class="name">${p
                  .name}</div><div class="sub">${p.username ? "@" + p.username + " · " : ""}${fa(
                    p.total,
                  )} امتیاز</div></div></button>
            `,
        )}</div>
      <//>
  `;
}

const QUIZ_TOPICS = [
  ["", "🎲 همه"],
  ["عمومی", "🧠 عمومی"],
  ["علم", "🔬 علم"],
  ["جغرافیا", "🌍 جغرافیا"],
  ["تاریخ", "📜 تاریخ"],
  ["ورزش", "⚽ ورزش"],
  ["حیوانات", "🐾 حیوانات"],
  ["فناوری", "💻 فناوری"],
  ["ادبیات", "📚 ادبیات"],
];
function StartSheet({ close, chat, settings }) {
  const [game, setGame] = useState("quiz");
  const [mode, setMode] = useState("");
  const [topic, setTopic] = useState("");
  const [level, setLevel] = useState("medium");
  const [run, busy] = useAction();
  const startable = ["quiz", "number", "word", "either", "wordle", "chain", "dooz"];
  const off = settings?.disabled?.includes(game);
  const opt = game === "wordle"
    ? mode
    : game === "quiz"
    ? [topic, { easy: "آسان", medium: "متوسط", hard: "سخت" }[level]].filter(Boolean).join(" ")
    : "";
  return html`
    <${Sheet} close=${close} title="▶️ شروع بازی در گروه"
      lead="بازی به اسم خودت شروع می‌شود؛ درست مثل وقتی دستورش را در گروه بزنی.">
        <div class="pick">${startable.map((g) =>
          html`<button class=${game === g ? "on" : ""} onClick=${() => {
            haptic.pick();
            setGame(g);
          }}>${gico(g)} ${gname(g)}</button>`
        )}</div>
        ${game === "wordle" &&
          html`<label class="field"><span>حالت</span><${Pick} value=${mode} onChange=${setMode} options=${[
            ["", "کلاسیک"],
            ["دوقلو", "دوقلو"],
            ["سرعتی", "سرعتی"],
            ["پلکانی", "پلکانی"],
          ]} /></label>`}
        ${game === "quiz" && html`
          <label
            class="field"><span>موضوع</span><${Pick} value=${topic} onChange=${setTopic} options=${QUIZ_TOPICS} /></label>
          <label class="field"><span>سطح</span><${Pick} value=${level} onChange=${setLevel} options=${[
            ["easy", "🟢 آسان"],
            ["medium", "🟡 متوسط"],
            [
              "hard",
              "🔴 سخت",
            ],
          ]} /></label>
        `}
        ${game === "dooz" && html`<p class="lead mt">دوز باز (هر کس زودتر قبول کند حریف تو می‌شود).</p>`}
        ${off && html`<div class="banner mt">این بازی الان خاموش است؛ اول از زبانه‌ی مدیریت روشنش کن.</div>`}
        ${settings?.quiet_until && html`<div class="banner mt">حالت سکوت روشن است؛ بازی شروع نمی‌شود.</div>`}
        <div class="sheet-actions">
          <button class="btn primary grow" disabled=${busy || off || !!settings?.quiet_until} onClick=${() =>
            run("start", { chat, game, opt }, { ok: `${gname(game)} در گروه شروع شد`, after: close })}>
            ${busy ? "…" : `${gico(game)} شروع ${gname(game)}`}
          </button>
          <button class="btn" onClick=${close}>انصراف</button>
        </div>
      <//>
  `;
}

function WinnersSheet({ close, chat }) {
  const [data, setData] = useState(null);
  const [text, setText] = useState("");
  const [run, busy] = useAction();
  const app = useApp();
  useEffect(() => {
    call("winners_draft", { chat }).then((d) => {
      setData(d);
      setText(d.text || "");
    }).catch((e) => app.toast(errText(e), "bad"));
  }, []);
  return html`<${Sheet} close=${close} title="📣 اعلام برنده‌های هفته" lead=${
    data ? weekLabel(data.since) : "پیش‌نویس از روی جدول دقیق هفته‌ی گذشته"
  }>
    ${
    data === null ? html`<${Skel} n=${1} />` : html`
      <textarea class="input" style="min-height:220px" value=${text} onInput=${(e) =>
        setText(e.target.value)}></textarea>
      <p class="lead mt">می‌توانی متن را ویرایش کنی. با «بفرست» در گروه منتشر می‌شود.</p>
    `
  }
    <div class="sheet-actions">
      <button class="btn primary grow" disabled=${busy || !text.trim()} onClick=${() =>
    run("winners_send", { chat, text }, {
      danger: "انتشار اعلام برنده‌ها در گروه",
      ok: "در گروه منتشر شد",
      after: close,
    })}>📣 بفرست به گروه</button>
      <button class="btn" onClick=${close}>بعداً</button>
    </div>
  <//>`;
}

// ── profile ────────────────────────────────────────────────────────────────
function ProfileSheet({ close, user, chat }) {
  const app = useApp();
  const [p, reload, err] = useLoad("profile", { chat, user }, [chat, user, app.rev]);
  const [run] = useAction();
  const name = p?.name || "…";
  const open = (C, extra = {}) => app.sheet(C, { user, name, chat, ...extra });
  const top = p?.games?.filter((g) => g.plays > 0) || [];
  const fav = top[0];
  const rival = p?.rivals?.[0];
  const maxHour = Math.max(1, ...(p?.hours || [1]));
  const maxWeek = Math.max(1, ...(p?.weeks || []).map((w) => w.points));
  return html`<${Sheet} close=${close} full>
    <${Err} err=${err} retry=${reload} />
    ${
    !p ? html`<${Skel} n=${4} />` : html`
      <div class="flex" style="gap:14px">
        <${Ava} id=${user} name=${name} size="lg" />
        <div class="grow" style="min-width:0">
          <h2 style="margin:0">${name}</h2>
          <div class="muted" style="font-size:12.5px">${p.username
            ? html`
              <a href=${"https://t.me/" + p.username} target="_blank">@${p.username}</a> ·
            `
            : ""}<span class="num">${user}</span></div>
          <div class="chips mt" style="margin-top:8px">
            ${p.week.rank && html`<span class="chip gold">🏆 هفته #${fa(p.week.rank)}</span>`}
            ${p.all.rank && html`<span class="chip accent">کل #${fa(p.all.rank)}</span>`}
            ${p.streak?.now > 1 && html`<span class="chip good">🔥 ${fa(p.streak.now)} برد پشت‌سرهم</span>`}
            ${p.banned_now && html`<span class="chip bad">⛔ محروم</span>`}
            ${p.wordle_ac?.banned && html`<span class="chip bad">🟩 قفل وردل</span>`}
          </div>
        </div>
      </div>

      <div class="actions">
        <button class="btn good grow" onClick=${() => open(PointsSheet)}>± امتیاز</button>
        <button class="btn grow" onClick=${() => open(WarnSheet)}>⚠️ اخطار</button>
        ${p.banned_now
          ? html`<button class="btn grow" onClick=${async () => {
            for (const b of p.bans.filter((b) => b.active)) {
              await run("unban", { ban_id: b.id }, { ok: "محرومیت برداشته شد" });
            }
          }}>✅ رفع محرومیت</button>`
          : html`<button class="btn ghost-danger grow" onClick=${() => open(BanSheet)}>⛔ محروم</button>`}
      </div>

      <div class="kpis mt">
        <div class="kpi">
          <div class="v">${fa(p.week.total)}</div>
          <div class="l">امتیاز این هفته</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(p.all.total)}</div>
          <div class="l">امتیاز کل</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(p.msgs_7d)}</div>
          <div class="l">پیام در ۷ روز</div>
          <div class="h">کل: ${fa(p.msgs)}</div>
        </div>
        <div class="kpi">
          <div class="v" style="font-size:16px">${ago(p.last_seen)}</div>
          <div class="l">آخرین فعالیت</div>
          <div class="h">از ${p.first_seen ? pdate.format(new Date(p.first_seen)) : "—"}</div>
        </div>
      </div>

      <div class="kpis mt" style="grid-template-columns:1fr 1fr">
        <div class="kpi" style=${fav ? gvar(fav.game) : ""}>
          <div class="l">پربازی‌ترین</div>
          <div class="v" style="font-size:17px">${fav ? `${gico(fav.game)} ${gname(fav.game)}` : "—"}</div>
          <div class="h">${fav ? `${fa(fav.plays)} بار` : ""}</div>
        </div>
        <div class="kpi">
          <div class="l">رقیب اصلی</div>
          <div class="v" style="font-size:17px">${rival ? rival.name : "—"}</div>
          <div class="h">${rival
            ? `${fa(rival.games)} بازی · ${fa(rival.wins)} برد · ${fa(rival.losses)} باخت`
            : "دوز و دوئل"}</div>
        </div>
      </div>

      <${Section} title="🎯 توانایی در هر بازی" sub="۰ تا ۱۰۰ (برد نسبت به بازی)">
        <div>${top.length === 0
          ? html`<${Empty} big="🎮" title="هنوز بازی نکرده" />`
          : top.map((g) =>
            html`<div class="skill" style=${gvar(g.game)}>
            <div class="skill-head">
              <span class="game-ico">${gico(g.game)}</span>
              <div class="grow"><div class="name" style="font-weight:800">${gname(g.game)}</div>
                <div class="muted" style="font-size:12px">${fa(g.plays)} بازی · ${fa(g.wins)} برد${
              g.draws ? ` · ${fa(g.draws)} مساوی` : ""
            } · ${signed(g.points)} امتیاز</div></div>
              <span class="score-ring" style=${`--p:${g.skill ?? 0}`}>${
              g.skill === null || g.skill === undefined ? "—" : fa(g.skill)
            }</span>
            </div>
            ${skillExtra(g)}
          </div>`
          )}</div>
        <//>

        <${Section} title="📈 ۱۲ هفته‌ی اخیر">
          <div class="card">
            <div class="bars">${p.weeks.map((w, i) =>
              html`<div class=${"b" + (i === p.weeks.length - 1 ? " now" : "")} title=${fa(w.points)} style=${`height:${
                Math.max(2, (w.points / maxWeek) * 100)
              }%`}></div>`
            )}</div>
            <div class="axis"><span>۱۲ هفته پیش</span><span>این هفته</span></div>
          </div>
          <//>

          <${Section} title="🕐 ساعت‌های فعالیت" sub="به وقت تهران">
            <div class="card">
              <div class="heat">${p.hours.map((n, h) =>
                html`<i title=${`${fa(h)}:۰۰ · ${fa(n)}`} style=${`opacity:${0.08 + 0.92 * (n / maxHour)}`}></i>`
              )}</div>
              <div class="axis"><span>۰</span><span>۶</span><span>۱۲</span><span>۱۸</span><span>۲۳</span></div>
            </div>
            <//>

            <${Section} title="📝 یادداشت‌های ادمین" right=${html`<button class="btn sm" onClick=${() =>
              open(NoteSheet, { onDone: reload })}>+ یادداشت</button>`}>
        <div class="card list">${p.notes.length === 0
          ? html`<div class="muted" style="padding:10px">یادداشتی نیست.</div>`
          : p.notes.map((n) =>
            html`
              <div
                class="row"><div class="grow"><div style="white-space:pre-wrap">${n
                  .body}</div><div class="sub">${n.admin || "ادمین"} · ${ago(
                    n.at,
                  )}</div></div><button class="icon-btn" aria-label="حذف" onClick=${() =>
                  run("note_delete", { id: n.id }, { ok: "حذف شد" })}>🗑</button></div>
            `
          )}</div>
      <//>

      ${(p.bans.length > 0 || p.wordle_ac) && html`
        <${Section} title="⛔ محرومیت‌ها">
          <div class="card list">
                  ${p.wordle_ac?.banned && html`
                    <div
                      class="row"><span class="game-ico" style=${gvar(
                        "wordle",
                      )}>🟩</span><div class="grow"><div class="name">قفل ضدتقلب وردل</div><div class="sub">${fa(
                        p.wordle_ac.strikes,
                      )} اخطار · ${ago(p.wordle_ac.banned_at)}</div></div><button class="btn sm" onClick=${() =>
                        run("ac_lift", { user }, { ok: "قفل وردل برداشته شد" })}>رفع</button></div>
                  `}
                  ${p.bans.map((b) =>
                    html`
                      <div
                        class="row"><div class="grow"><div class="name">${b.game === "all"
                          ? "همه‌ی بازی‌ها"
                          : gname(b.game)} · ${b.until
                          ? until(b.until)
                          : "دائمی"}</div><div class="sub">${b.created_by_name || "ادمین"} · ${ago(
                            b.created_at,
                          )}${b.reason ? " · " + b.reason : ""}</div></div>${b.active
                          ? html`<button class="btn sm" onClick=${() =>
                            run("unban", { ban_id: b.id }, { ok: "برداشته شد" })}>رفع</button>`
                          : html`<span class="chip">تمام‌شده</span>`}</div>
                    `
                  )}
                </div>
          <//>
      `}

      <${Section} title="🧾 سابقه‌ی امتیاز" sub="۶۰ مورد آخر">
        <div class="card"><div class="tl">${p.history.length === 0
          ? html`<div class="muted">چیزی ثبت نشده.</div>`
          : p.history.map((h) =>
            html`
              <div class="tl-item" style=${gvar(h.game || h.kind)}>
                <div class="between"><span>${gico(h.game || h.kind)} ${gname(h.game || h.kind)} ${h.reason
                  ? html`<span class="muted">· ${h.reason}</span>`
                  : ""}</span><b class=${"num " + (h.points > 0 ? "" : "delta down")}>${signed(h.points)}</b></div>
                <div class="when">${ago(h.at)}</div>
              </div>
            `
          )}</div></div>
      <//>

      ${p.actions.length > 0 && html`
        <${Section} title="🛡 کارهای ادمین روی این نفر">
          <div class="card list">${p.actions.map((a) => html`<${AuditRow} a=${a} />`)}</div>
          <//>
      `}
    `
  }
  <//>`;
}

function skillExtra(g) {
  const e = g.extra || {};
  const bits = [];
  if (e.guesses) bits.push([fa(e.guesses), "حدس"]);
  if (e.avg_secs) bits.push([`${fa(e.avg_secs)} ث`, "میانگین جواب درست"]);
  if (e.letters) bits.push([fa(e.letters), "حرف درست"]);
  if (e.elo) bits.push([fa(Math.round(e.elo)), "ریتینگ"]);
  if (e.net !== undefined && e.net !== null) bits.push([signed(e.net), "خالص شرط"]);
  if (e.stages) bits.push([fa(e.stages), "مرحله‌ی برده"]);
  if (e.words) bits.push([fa(e.words), "کلمه"]);
  if (!bits.length) return null;
  return html`<div class="metrics">${
    bits.map(([b, s]) => html`<div class="metric"><b>${b}</b><span>${s}</span></div>`)
  }</div>`;
}

// ── 🎮 live ────────────────────────────────────────────────────────────────
function LiveTab() {
  const app = useApp();
  const { live, conn, chat } = app;
  const [showRecent, setShowRecent] = useState(false);
  const games = (live?.games || []).filter((g) => !chat || Number(g.chat_id) === Number(chat));
  const st = live?.settings?.[String(chat)] || {};
  return html`<div class="page">
    <div class="topbar">
      <div class="grow"><h1>🎮 بازی‌های زنده</h1><div class="sub">${
    fa(games.length)
  } بازی باز · جواب‌ها فقط برای ادمین‌ها</div></div>
      <span class=${"live-pill" + (conn === "live" ? "" : " off")}><i></i>${
    conn === "live" ? "زنده" : conn === "retry" ? "اتصال…" : "…"
  }</span>
    </div>
    <${ChatPicker} />
    <${SettingsBanners} st=${st} />
    ${
    live?.alerts > 0 && html`<button class="banner accent" style="width:100%" onClick=${() => app.go("manage")}>
      <span>🚨</span><span class="grow" style="text-align:right">${
      fa(live.alerts)
    } هشدار جواب مشکوک (خیلی سریع)</span><span>‹</span></button>`
  }
    ${
    live === null
      ? html`<${Skel} n=${3} />`
      : games.length === 0
      ? html`<${Empty} big="🌙" title="الان بازی‌ای در جریان نیست" text="هر بازی که در گروه شروع شود، همین‌جا لحظه‌ای دیده می‌شود." />`
      : games.map((g) => html`<${GameCard} key=${g.kind + g.id} g=${g} />`)
  }
    <div class="section-title"><span>🏁 بازی‌های تمام‌شده <small>۷ روز اخیر · ابطال یا جایزه</small></span>
      <button class="btn sm" onClick=${() => setShowRecent(!showRecent)}>${showRecent ? "بستن" : "نمایش"}</button></div>
    ${showRecent && html`<${Recent} />`}
    <button class="fab" onClick=${() => app.sheet(StartSheet, { chat, settings: st })}>▶️ شروع بازی</button>
  </div>`;
}

function SettingsBanners({ st }) {
  const app = useApp();
  useTick();
  return html`
    ${st.quiet_until && html`
      <button class="banner" style="width:100%"
        onClick=${() =>
          app.go("manage")}><span>🤫</span><span class="grow" style="text-align:right">حالت سکوت تا ${ptime.format(
            new Date(st.quiet_until),
          )} (${left(st.quiet_until)})</span></button>
    `}
    ${st.multiplier > 1 && html`
      <button class="banner accent" style="width:100%"
        onClick=${() => app.go("manage")}><span>✖️</span><span class="grow" style="text-align:right">ضریب امتیاز ×${fa(
          st.multiplier,
        )} تا ${ptime.format(new Date(st.multiplier_until))}</span></button>
    `}
    ${st.disabled?.length > 0 && html`
      <button class="banner" style="width:100%"
        onClick=${() => app.go("manage")}><span>⏸</span><span class="grow" style="text-align:right">خاموش: ${st.disabled
          .map(gname).join("، ")}</span></button>
    `}
  `;
}

function ChatPicker() {
  const app = useApp();
  if (!app.me || app.me.chats.length < 2) return null;
  return html`<div class="pick" style="margin-bottom:12px">${
    app.me.chats.map((c) =>
      html`<button class=${Number(c.id) === Number(app.chat) ? "on" : ""} onClick=${() =>
        app.setChat(c.id)}>${c.title}</button>`
    )
  }</div>`;
}

function GameCard({ g }) {
  const app = useApp();
  const [run, busy] = useAction();
  const d = g.d || {};
  const players = g.players || [];
  const prof = (p) => app.sheet(ProfileSheet, { user: p.id, chat: g.chat_id });
  const title = {
    wordle: `${gname("wordle")} · ${WD_MODES[d.mode] || d.mode || ""}`,
    duel: `${gname("duel")} · ${DUEL_ROOMS[d.room] || d.room || ""}`,
    race: `${gname("race")}${g.state === "lobby" ? " · لابی" : d.stage ? ` · مرحله‌ی ${fa(d.stage)}` : ""}`,
  }[g.kind] || gname(g.kind);
  const close = () =>
    run("close", { kind: g.kind, id: g.id, chat: g.chat_id }, {
      ok: "بازی بسته شد",
      danger: null,
    });
  return html`<div class=${"card game" + (g.golden ? " golden" : "")} style=${gvar(g.kind)}>
    <div class="game-head">
      <span class="game-ico">${gico(g.kind)}</span>
      <div class="grow">
        <div class="game-title">${title} ${g.golden && html`<span class="chip gold">✨ طلایی</span>`}</div>
        <div class="game-meta">
          ${g.owner && html`<span>👤 ${g.owner.name}</span>`}<span>🕐 ${ago(g.started_at)}</span><span>👥 ${
    fa(players.length)
  }</span>
          ${app.me?.chats?.length > 1 && html`<span>💬 ${chatTitle(app, g.chat_id)}</span>`}
        </div>
      </div>
      <${Timer} at=${g.deadline} />
    </div>
    <${GameBody} g=${g} />
    ${
    players.length > 0 && html`<div class="players">${
      players.slice(0, 24).map((p) =>
        html`<${Player} key=${p.id} p=${p} onClick=${() => prof(p)} />`
      )
    }${players.length > 24 && html`<span class="chip">+${fa(players.length - 24)}</span>`}</div>`
  }
    <div class="actions">
      <button class="btn ghost-danger grow" disabled=${busy} onClick=${async () => {
    if (await confirmBox(`${gname(g.kind)} بسته شود؟ بازی بدون امتیاز تمام می‌شود و پیامش در گروه «بسته شد» می‌شود.`)) {
      close();
    }
  }}>⏹ بستن</button>
      <button class="btn grow" disabled=${!players.length} onClick=${() =>
    app.sheet(BulkSheet, { game: g })}>🎁 جایزه</button>
      <button class="btn grow" disabled=${!players.length} onClick=${() =>
    app.sheet(PickPlayerSheet, {
      players,
      title: "چه کسی محروم شود؟",
      onPick: (p) => app.sheet(BanSheet, { user: p.id, name: p.name, chat: g.chat_id, game: g.kind }),
    })}>⛔ محروم</button>
    </div>
  </div>`;
}

const chatTitle = (app, id) => app.me?.chats?.find((c) => Number(c.id) === Number(id))?.title || id;

function GameBody({ g }) {
  const d = g.d || {};
  switch (g.kind) {
    case "wordle": {
      const rows = d.guesses || [];
      const shown = rows.slice(-8);
      return html`
        <div class="answer"><span class="lbl">جواب</span><b>${(d.answers || []).join("  ·  ")}</b>
          ${d.setter && html`<span class="lbl">طراح: ${d.setter}</span>`}</div>
        ${d.solved?.length > 0 &&
          html`<div class="chips mt">${d.solved.map((n) => html`<span class="chip good">✅ ${n}</span>`)}</div>`}
        <div class="wd-rows">
          ${rows.length > shown.length &&
            html`<div class="faint" style="font-size:12px">… ${fa(rows.length - shown.length)} حدس قبلی</div>`}
          ${shown.map((r) =>
            html`<div class="wd-row"><div class="tiles" dir="rtl">${
              [...r.w].map((ch, i) => html`<span class=${"tile " + ((r.f || [])[i] || "X")}>${ch}</span>`)
            }</div><span class="who">${r.n}</span></div>`
          )}
          ${rows.length === 0 && html`<div class="muted" style="font-size:13px">هنوز حدسی نزده‌اند.</div>`}
        </div>
        <div class="game-meta mt"><span>${fa(d.guess_count ?? rows.length)} / ${fa(d.max)} حدس</span><span>${fa(
          d.len,
        )} حرفی</span>${d.stage ? html`<span>پله‌ی ${fa(d.stage)}</span>` : ""}</div>
      `;
    }
    case "quiz":
    case "either": {
      const opts = Array.isArray(d.options) ? d.options : [];
      const votes = d.votes || [];
      const count = (i) => votes.filter((v) => v.c === i).length;
      const max = Math.max(1, ...opts.map((_, i) => count(i)));
      return html`
        <div class="question">${d.prompt}</div>
        <div class="opts">${opts.map((o, i) =>
          html`<div class=${"opt" + (g.kind === "quiz" && i === d.correct ? " right" : "")}>
            <span class="bar" style=${`width:${(count(i) / max) * 100}%`}></span>
            <span>${g.kind === "quiz" && i === d.correct ? "✅ " : ""}${o}</span><b class="num">${
            fa(count(i))
          }</b></div>`
        )}</div>
        ${votes.length > 0 && html`<div class="glist">${
          votes.map((v) => {
            const fast = g.kind === "quiz" && v.c === d.correct && v.t < 2.5;
            return html`<div class=${"gitem" + (g.kind === "quiz" && v.c === d.correct ? " ok" : "")}>
              <span class="grow">${v.n}</span><span class="muted">${opts[v.c] ?? "?"}</span>
              <span class=${"chip" + (fast ? " bad" : "")}>${fast ? "⚡ " : ""}${fa(v.t)} ث</span></div>`;
          })
        }</div>`}
      `;
    }
    case "number": {
      const gs = d.guesses || [];
      return html`
        <div class="answer"><span class="lbl">کد</span><b class="num" dir="ltr">${d.answer}</b></div>
        <div class="glist">${gs.length === 0
          ? html`<div class="muted" style="font-size:13px">هنوز حدسی نیست.</div>`
          : gs.slice(-15).reverse().map((x) =>
            html`<div class=${"gitem" + (x.g === d.answer ? " ok" : "")}><span class="digits">${
              [...String(x.g)].map((c, i) => html`<span class=${"digit " + (String(x.f)[i] || "")}>${c}</span>`)
            }</span><span class="who">${x.n}</span></div>`
          )}</div>
      `;
    }
    case "word": {
      const ans = String(d.answer || "");
      const got = new Set([...String(d.guessed || "")]);
      return html`
        <div class="answer"><span class="lbl">کلمه</span><b>${ans}</b><span class="lbl">❌ ${fa(
          d.mistakes || 0,
        )} اشتباه</span></div>
        <div class="slots">${[...ans].map((c) =>
          c === " "
            ? html`<span style="width:10px"></span>`
            : html`<span class=${"slot" + (got.has(c) ? "" : " hidden")}>${c}</span>`
        )}</div>
        ${d.prompt && html`<div class="muted mt" style="font-size:12.5px">💡 ${d.prompt}</div>`}
        ${(d.letters || []).length > 0 &&
          html`<div class="chips mt">${
            d.letters.slice(-20).map((l) =>
              html`<span class=${"chip" + (l.p > 0 ? " good" : "")}>${l.n}: ${
                String(l.k).replace(/^[a-z]+:/, "")
              }</span>`
            )
          }</div>`}
      `;
    }
    case "dooz": {
      const b = String(d.board || ".........");
      return html`
        <div
          class="flex between mt"><span class="chip" style="color:#60a5fa">✕ ${d.x
            ?.name}</span><span class="muted">${g.state === "waiting"
            ? "منتظر حریف"
            : `نوبت ${d.turn === "X" ? d.x?.name : d.o?.name}`}</span><span class="chip" style="color:#f472b6">◯ ${d.o
            ?.name || d.target || "؟"}</span></div>
        <div class="dooz">${[...b].map((c) =>
          html`<span class=${"cell " + c}>${c === "X" ? "✕" : c === "O" ? "◯" : ""}</span>`
        )}</div>
        ${d.stake > 0 && html`<div class="game-meta mt"><span>شرط: ${fa(d.stake)}</span></div>`}
      `;
    }
    case "duel": {
      const s = d.s || {};
      const facts = Object.entries(s).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).slice(0, 8);
      return html`
        <div class="flex between mt"><span class="chip">${d.c?.name}</span><b>⚔️</b><span class="chip">${d.o?.name ||
          "منتظر حریف"}</span></div>
        <div class="game-meta mt"><span>شرط: ${fa(d.stake)}</span><span>وضعیت: ${g.state}</span></div>
        ${facts.length > 0 &&
          html`<div class="chips mt">${
            facts.map(([k, v]) => html`<span class="chip">${k}: ${String(v)}</span>`)
          }</div>`}
      `;
    }
    case "race":
      return html`
        ${(d.letters || []).length > 0 &&
          html`<div class="answer"><span class="lbl">حرف‌ها</span><b>${d.letters.join("  ")}</b></div>`}
        <div class="glist">${(d.stages || []).map((s) =>
          html`
            <div
              class="gitem ok"><span class="t">${fa(s.s)}</span><span>حرف «${s
                .l}»</span><span class="grow muted">${s.word || ""}</span><span>🏅 ${s.w || "—"}</span></div>
          `
        )}</div>
        ${g.state === "lobby" &&
          html`<div class="game-meta mt"><span>آماده: ${fa((d.ready || []).length)} / ${
            fa((g.players || []).length)
          }</span></div>`}
      `;
    case "chain":
      return html`
        <div class="answer"><span class="lbl">آخرین کلمه</span><b>${d.last_word || "—"}</b><span class="lbl">${fa(
          d.turns || 0,
        )} نوبت</span></div>
        <div class="chips mt">${(d.recent || []).slice(-12).map((t) =>
          html`<span class="chip">${t.w} <span class="faint">· ${t.n}</span></span>`
        )}</div>
      `;
    default:
      return null;
  }
}

function Recent() {
  const app = useApp();
  const [list, reload, err] = useLoad("recent", { chat: app.chat }, [app.chat, app.rev]);
  if (err) return html`<${Err} err=${err} retry=${reload} />`;
  if (!list) return html`<${Skel} n=${2} />`;
  if (!list.length) return html`<${Empty} big="🗂" title="بازی تمام‌شده‌ای نیست" />`;
  return html`<div class="card list">${
    list.map((g) =>
      html`<div class="row" style=${gvar(g.kind)}>
        <span class="game-ico" style="width:36px;height:36px;font-size:18px">${gico(g.kind)}</span>
        <div class="grow"><div class="name">${gname(g.kind)} <span class="muted" style="font-weight:500">· ${
        g.label || ""
      }</span></div>
          <div class="sub">${ago(g.at)} · ${fa(g.points)} امتیاز · ${
        (g.winners || []).slice(0, 3).map((w) => w.name).join("، ")
      }</div></div>
        ${
        g.voided ? html`<span class="chip bad">باطل‌شده</span>` : html`
          <div class="flex" style="gap:6px">
            <button class="btn sm" disabled=${!g.winners?.length} onClick=${() =>
              app.sheet(BulkSheet, {
                game: { ...g, players: g.winners.map((w) => ({ id: w.id, name: w.name })) },
              })}>🎁</button>
            <button class="btn sm ghost-danger" disabled=${!g.points} onClick=${() =>
              app.sheet(VoidSheet, { game: g })}>🧯 ابطال</button>
          </div>
        `
      }
      </div>`
    )
  }</div>`;
}

// ── 🏆 league ──────────────────────────────────────────────────────────────
function BoardTab() {
  const app = useApp();
  const [view, setView] = useState("week");
  const [range, setRange] = useState(null);
  const args = view === "range" && range
    ? { chat: app.chat, period: "range", since: range }
    : { chat: app.chat, period: view };
  const [b, reload, err] = useLoad(view === "weeks" ? "weeks" : "board", args, [app.chat, view, range, app.rev]);
  const openWeek = (start) => {
    setRange(start);
    setView("range");
  };
  const rows = b?.rows || [];
  return html`<div class="page">
    <div class="topbar">
      <div class="grow"><h1>🏆 جدول امتیاز</h1><div class="sub">${
    view === "week" || view === "range"
      ? (b?.since ? weekLabel(b.since) : "…")
      : view === "all"
      ? "کل دوران"
      : "آرشیو هفته‌ها"
  }</div></div>
      <button class="icon-btn" aria-label="امتیاز" onClick=${() =>
    app.sheet(FindPersonSheet, {
      title: "± امتیاز برای چه کسی؟",
      onPick: (p) => app.sheet(PointsSheet, { user: p.id, name: p.name, chat: app.chat }),
    })}>±</button>
      <button class="icon-btn" aria-label="اعلام برنده‌ها" onClick=${() =>
    app.sheet(WinnersSheet, { chat: app.chat })}>📣</button>
    </div>
    <${ChatPicker} />
    <${Seg} value=${view === "range" ? "weeks" : view} onChange=${(v) => {
    setRange(null);
    setView(v);
  }} options=${[["week", "این هفته"], ["weeks", "هفته‌ها"], ["all", "کل دوران"]]} />
    <${Err} err=${err} retry=${reload} />
    ${
    view === "weeks" ? html`<${WeeksList} weeks=${b} onOpen=${openWeek} />` : !b
      ? html`
        <div class="mt">
          <${Skel} n=${4} />
        </div>
      `
      : html`
        ${view === "range" &&
          html`<button class="btn sm mt" onClick=${() => setView("weeks")}>› برگشت به هفته‌ها</button>`}
        ${rows.length === 0
          ? html`<${Empty} big="🏁" title="هنوز امتیازی ثبت نشده" text="با اولین بازی، جدول پر می‌شود." />`
          : html`
            <div class="podium mt">${[1, 0, 2].map((i) => rows[i] && html`<${Pod} r=${rows[i]} i=${i} />`)}</div>
            <div class="card list mt">${rows.map((r) => html`<${BoardRow} key=${r.user_id} r=${r} />`)}</div>
            <p class="faint"
              style="font-size:11.5px;text-align:center">همان محاسبه‌ی جدول گروه · ${view === "all"
                ? ""
                : "شروع هفته شنبه ۰۰:۰۰ تهران · "}ردیف را بزن برای پروفایل و ± امتیاز</p>
          `}
      `
  }
  </div>`;
}

function Pod({ r, i }) {
  const app = useApp();
  return html`
    <div class=${"pod" + (i === 0 ? " first" : "")} onClick=${() =>
      app.sheet(ProfileSheet, { user: r.user_id, chat: app.chat })}>
      <div class="medal">${["🥇", "🥈", "🥉"][i]}</div>
      <${Ava} id=${r.user_id} name=${r.name} size="md" />
      <div class="nm">${r.name}</div>
      <div class="pt">${fa(r.total)}</div>
    </div>
  `;
}

function BoardRow({ r }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const games = Object.entries(r.games || {}).sort((a, b) => b[1] - a[1]);
  return html`<div>
    <div class="row tap" onClick=${() => setOpen(!open)}>
      <span class="rank">${r.rank <= 3 ? ["🥇", "🥈", "🥉"][r.rank - 1] : fa(r.rank)}</span>
      <${Ava} id=${r.user_id} name=${r.name} size="md" />
      <div class="grow">
        <div class="name">${r.name} ${r.banned && html`<span class="chip bad">⛔</span>`} ${
    r.streak > 2 && html`<span class="chip good">🔥${fa(r.streak)}</span>`
  }</div>
        <div class="sub">${games.slice(0, 4).map(([g, p]) => `${gico(g)}${fa(p)}`).join("  ")}</div>
      </div>
      <div style="text-align:left"><div class="pts">${fa(r.total)}</div><${Delta} row=${r} /></div>
    </div>
    ${
    open && html`<div style="padding:0 10px 12px">
      <div class="chips">${
      games.map(([g, p]) => html`<span class="chip g" style=${gvar(g)}>${gico(g)} ${gname(g)} ${signed(p)}</span>`)
    }</div>
      ${
      r.prev_total !== undefined &&
      html`<div class="muted" style="font-size:12px;margin-top:6px">هفته‌ی قبل: ${
        r.prev_rank ? `#${fa(r.prev_rank)} با ${fa(r.prev_total)}` : "در جدول نبود"
      }</div>`
    }
      <div class="actions">
        <button class="btn sm good grow" onClick=${() =>
      app.sheet(PointsSheet, { user: r.user_id, name: r.name, chat: app.chat })}>± امتیاز</button>
        <button class="btn sm grow" onClick=${() =>
      app.sheet(ProfileSheet, { user: r.user_id, chat: app.chat })}>👤 پروفایل</button>
        <button class="btn sm ghost-danger grow" onClick=${() =>
      app.sheet(BanSheet, { user: r.user_id, name: r.name, chat: app.chat })}>⛔</button>
      </div>
    </div>`
  }
  </div>`;
}

function WeeksList({ weeks, onOpen }) {
  if (!weeks) {
    return html`
      <div class="mt">
        <${Skel} n=${3} />
      </div>
    `;
  }
  if (!weeks.length) return html`<${Empty} big="🗓" title="هنوز هفته‌ای ثبت نشده" />`;
  return html`<div class="mt">${
    weeks.map((w, i) =>
      html`
        <div class="card tap" onClick=${() => onOpen(w.start)}>
          <div
            class="between"><b>${i === 0
              ? "این هفته"
              : weekLabel(w.start)}</b><span class="muted" style="font-size:12px">${fa(w.players)} نفر · ${fa(
                w.points,
              )} امتیاز ‹</span></div>
          <div class="players">${(w.top || []).map((t, j) =>
            html`<span class="player"><span>${["🥇", "🥈", "🥉"][j]}</span><span>${t.name}</span><b class="num">${
              fa(t.total)
            }</b></span>`
          )}</div>
        </div>
      `
    )
  }</div>`;
}

// ── 👥 people ──────────────────────────────────────────────────────────────
function PeopleTab() {
  const app = useApp();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("total");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 280);
    return () => clearTimeout(t);
  }, [q]);
  const [list, reload, err] = useLoad("people", { chat: app.chat, q: query }, [app.chat, query, app.rev]);
  const sorted = useMemo(() => {
    const l = [...(list || [])];
    if (sort === "week") l.sort((a, b) => b.week - a.week || b.total - a.total);
    if (sort === "recent") l.sort((a, b) => ts(b.last_seen) - ts(a.last_seen));
    if (sort === "banned") return l.filter((p) => p.banned || p.notes > 0);
    return l;
  }, [list, sort]);
  return html`<div class="page">
    <div class="topbar"><div class="grow"><h1>👥 افراد</h1><div class="sub">${
    list ? `${fa(list.length)} نفر` : "…"
  }</div></div></div>
    <${ChatPicker} />
    <div class="search"><span>🔎</span><input placeholder="جستجو: نام، @یوزرنیم یا آیدی" value=${q} onInput=${(e) =>
    setQ(e.target.value)} />${q && html`<button onClick=${() => setQ("")}>✕</button>`}</div>
    <div class="mt"><${Seg} value=${sort} onChange=${setSort} options=${[["total", "امتیاز کل"], ["week", "این هفته"], [
    "recent",
    "تازه‌ها",
  ], ["banned", "⛔/📝"]]} /></div>
    <${Err} err=${err} retry=${reload} />
    ${
    !list
      ? html`
        <div class="mt">
          <${Skel} n=${5} />
        </div>
      `
      : sorted.length === 0
      ? html`<${Empty} big="🔍" title="کسی پیدا نشد" />`
      : html`
        <div class="card list mt">${sorted.slice(0, 300).map((p) =>
          html`
            <div class="row tap" onClick=${() => app.sheet(ProfileSheet, { user: p.user_id, chat: app.chat })}>
              <${Ava} id=${p.user_id} name=${p.name} size="md" />
              <div class="grow">
                <div class="name">${p.name} ${p.banned && html`<span class="chip bad">⛔</span>`} ${p.notes > 0 &&
                  html`<span class="chip">📝${fa(p.notes)}</span>`}</div>
                <div class="sub">${p.username ? "@" + p.username + " · " : ""}${ago(p.last_seen)}</div>
              </div>
              <div style="text-align:left">
                <div class="pts">${fa(sort === "week" ? p.week : p.total)}</div>
                <div class="faint" style="font-size:11px">${sort === "week" ? "این هفته" : `هفته: ${fa(p.week)}`}</div>
              </div>
            </div>
          `
        )}</div>
      `
  }
  </div>`;
}

// ── 🛡 manage ──────────────────────────────────────────────────────────────
function ManageTab() {
  const app = useApp();
  const st = app.live?.settings?.[String(app.chat)] || { disabled: [], multiplier: 1 };
  const [run, busy] = useAction();
  const [bans, reloadBans] = useLoad("bans", { chat: app.chat }, [app.chat, app.rev]);
  const [alerts, reloadAlerts] = useLoad("alerts", { chat: app.chat }, [app.chat, app.rev]);
  const [quiet, setQuiet] = useState(60);
  const [mult, setMult] = useState(2);
  const [hours, setHours] = useState(3);
  const [showHist, setShowHist] = useState(false);
  useTick();
  const unseen = (alerts || []).filter((a) => !a.seen_at).length;
  return html`
    <div class="page">
      <div class="topbar">
        <div class="grow">
          <h1>🛡 مدیریت</h1>
          <div class="sub">همه‌ی کارها ثبت می‌شوند و قابل برگشت‌اند</div>
        </div>
      </div>
      <${ChatPicker} />

      <div class="card">
          <div class="between"><b>🤫 حالت سکوت</b>${st.quiet_until
            ? html`<span class="chip bad">روشن · ${left(st.quiet_until)}</span>`
            : html`<span class="chip">خاموش</span>`}</div>
          <p class="muted" style="font-size:12.5px;margin:6px 0 10px">همه‌ی بازی‌ها و پیام‌های خودکار ربات موقتاً متوقف می‌شوند.</p>
          ${st.quiet_until
            ? html`<button class="btn grow" style="width:100%" disabled=${busy} onClick=${() =>
              run("set_quiet", { minutes: 0 }, { ok: "حالت سکوت خاموش شد" })}>🔔 خاموش کردن سکوت</button>`
            : html`
              <${Pick} value=${quiet} onChange=${setQuiet} options=${[
                [30, "۳۰ دقیقه"],
                [60, "۱ ساعت"],
                [180, "۳ ساعت"],
                [720, "۱۲ ساعت"],
                [1440, "۱ روز"],
              ]} />
              <button class="btn danger mt" style="width:100%" disabled=${busy} onClick=${() =>
                run("set_quiet", { minutes: quiet }, {
                  danger: `توقف همه‌ی بازی‌ها برای ${fa(quiet)} دقیقه`,
                  ok: "حالت سکوت روشن شد",
                })}>🤫 روشن کن</button>
            `}
        </div>

      <div class="card">
          <div class="between"><b>✖️ ضریب امتیاز</b>${st.multiplier > 1
            ? html`<span class="chip gold">×${fa(st.multiplier)} · ${until(st.multiplier_until)}</span>`
            : html`<span class="chip">×۱</span>`}</div>
          <p class="muted" style="font-size:12.5px;margin:6px 0 10px">امتیاز بازی‌ها در این مدت چند برابر می‌شود (جایزه‌ها و مدال‌ها نه).</p>
          ${st.multiplier > 1
            ? html`<button class="btn" style="width:100%" disabled=${busy} onClick=${() =>
              run("set_multiplier", { factor: 1, hours: 0 }, { ok: "ضریب برداشته شد" })}>برداشتن ضریب</button>`
            : html`
              <${Pick} value=${mult} onChange=${setMult} options=${[[1.5, "×۱٫۵"], [2, "×۲"], [3, "×۳"]]} />
              <div class="mt">
                <${Pick} value=${hours} onChange=${setHours} options=${[[1, "۱ ساعت"], [3, "۳ ساعت"], [24, "۱ روز"], [
                  72,
                  "۳ روز",
                ]]} />
              </div>
              <button class="btn primary mt" style="width:100%" disabled=${busy} onClick=${() =>
                run("set_multiplier", { factor: mult, hours }, {
                  danger: `ضریب ×${fa(mult)} برای ${fa(hours)} ساعت`,
                  ok: "ضریب فعال شد",
                })}>فعال کن</button>
            `}
        </div>

      <div class="card">
          <div class="between"><b>🧹 مرتب نگه داشتن گروه</b><span class="chip">موقع بازی</span></div>
          <p class="muted" style="font-size:12.5px;margin:6px 0 10px">حدس‌های قدیمی پاک می‌شوند تا گروه شلوغ نشود؛ پیام‌های عادی دست نمی‌خورند. ادمین‌های گروه هم با /clean می‌توانند عوضش کنند.</p>
          ${CLEAN_GAMES.map(([g, label]) =>
            html`
              <div class="muted" style="font-size:12.5px;margin:8px 0 6px">${label}</div>
              <${Pick} value=${st.clean?.[g] || "best3"} onChange=${(v) =>
                v !== (st.clean?.[g] || "best3") && !busy &&
                run("set_clean", { game: g, mode: v }, {
                  ok: `${label}: ${CLEAN_MODES.find((m) => m[0] === v)[1]}`,
                })} options=${CLEAN_MODES} />
            `
          )}
          <p class="muted" style="font-size:12px;margin:10px 0 0">۳ آخر + بهترین = ۳ حدس آخر و بهترین سرنخ (همیشه ۴ پیام) · ۵ آخر = فقط ۵ حدس آخر · خاموش = زود پاک نمی‌شوند</p>
        </div>

      <${Section} title="🎮 بازی‌ها" sub="خاموش = کسی نمی‌تواند شروعش کند">
        <div class="card list">${PLAY_GAMES.map((g) => {
          const on = !st.disabled?.includes(g);
          return html`
            <div class="row"
              style=${gvar(g)}><span class="game-ico" style="width:34px;height:34px;font-size:17px">${gico(g)}</span>
                      <div class="grow"><div class="name">${gname(g)}</div></div>
                      <${Switch} on=${on} disabled=${busy} onChange=${(v) =>
                        run("set_game", { game: g, on: v }, {
                          danger: v ? null : `خاموش کردن ${gname(g)}`,
                          ok: `${gname(g)} ${v ? "روشن" : "خاموش"} شد`,
                        })} /></div>
          `;
        })}</div>
        <//>

        <${Section} title="🚨 هشدارهای مشکوک" sub="جواب درست خیلی سریع" right=${unseen > 0 &&
          html`<button class="btn sm" onClick=${() =>
            run("alerts_seen", {}, { ok: "دیده شد", after: reloadAlerts })}>همه دیده شد</button>`}>
          <div class="card list">${!alerts
            ? html`<${Skel} n=${1} />`
            : alerts.length === 0
            ? html`<div class="muted" style="padding:10px">هشداری نیست 👌</div>`
            : alerts.slice(0, 30).map((a) =>
              html`
                <div class="row tap" onClick=${() => app.sheet(ProfileSheet, { user: a.user_id, chat: app.chat })}>
                  <span class="game-ico" style=${gvar(a.game) + ";width:34px;height:34px;font-size:17px"}>${gico(
                    a.game,
                  )}</span>
                  <div class="grow">
                    <div class="name">${a.user_name || a.user_id} ${!a.seen_at &&
                      html`<span class="chip bad">جدید</span>`}</div>
                    <div class="sub">${alertText(a)} · ${ago(a.created_at)}</div>
                  </div>
                </div>
              `
            )}</div>
          <//>

          <${Section} title="⛔ محروم‌ها" right=${html`<button class="btn sm" onClick=${() =>
            app.sheet(FindPersonSheet, {
              title: "چه کسی محروم شود؟",
              onPick: (p) => app.sheet(BanSheet, { user: p.id, name: p.name, chat: app.chat }),
            })}>+ محروم</button>`}>
          <div class="card list">
            ${!bans
              ? html`<${Skel} n=${1} />`
              : bans.active.length === 0 && bans.wordle_ac.length === 0
              ? html`<div class="muted" style="padding:10px">کسی محروم نیست.</div>`
              : html`
                ${bans.active.map((b) =>
                  html`<div class="row"><${Ava} id=${b.user_id} name=${b.user_name} size="md" />
            <div class="grow" onClick=${() =>
                    app.sheet(ProfileSheet, { user: b.user_id, chat: app.chat })}><div class="name">${b.user_name}</div>
              <div class="sub">${b.game === "all" ? "همه‌ی بازی‌ها" : gname(b.game)} · ${until(b.until)}${
                    b.reason ? " · " + b.reason : ""
                  }</div></div>
            <button class="btn sm" disabled=${busy} onClick=${() =>
                    run("unban", { ban_id: b.id }, { ok: "برداشته شد", after: reloadBans })}>رفع</button></div>`
                )}
                ${bans.wordle_ac.map((u) =>
                  html`<div class="row"><${Ava} id=${u.user_id} name=${u.name} size="md" />
            <div class="grow"><div class="name">${
                    u.name || u.user_id
                  } <span class="chip">🟩 ضدتقلب وردل</span></div><div class="sub">${fa(u.strikes)} اخطار · ${
                    ago(u.banned_at)
                  }</div></div>
            <button class="btn sm" disabled=${busy} onClick=${() =>
                    run("ac_lift", { user: u.user_id }, {
                      ok: "قفل برداشته شد",
                      after: reloadBans,
                    })}>رفع</button></div>`
                )}
              `}
          </div>
          ${bans?.history?.length > 0 &&
            html`<button class="btn sm mt" onClick=${() => setShowHist(!showHist)}>${
              showHist ? "پنهان کردن سابقه" : "سابقه‌ی محرومیت‌ها"
            }</button>
      ${
              showHist && html`<div class="card list mt">${
                bans.history.map((b) =>
                  html`
                    <div class="row">
                      <div class="grow">
                        <div class="name">${b.user_name}</div>
                        <div class="sub">${b.game === "all" ? "همه" : gname(b.game)} · ${ago(
                          b.created_at,
                        )} · ${b.lifted_at ? "رفع‌شده" : "تمام‌شده"}</div>
                      </div>
                    </div>
                  `
                )
              }</div>`
            }`}
        <//>

        <${AuditLog} />
      </div>
  `;
}

const alertText = (a) =>
  a.kind === "fast_quiz"
    ? `جواب درست کوییز در ${fa(a.detail?.secs)} ثانیه`
    : a.kind === "fast_number"
    ? `کد عددی با ${fa(a.detail?.guesses)} حدس در ${fa(a.detail?.secs)} ثانیه`
    : a.kind;

function AuditRow({ a }) {
  const [run, busy] = useAction();
  const detail = [
    a.game && `${gico(a.game)} ${gname(a.game)}`,
    a.target_name,
    a.points !== null && a.points !== undefined && signed(a.points),
    a.reason,
  ].filter(Boolean).join(" · ");
  return html`<div class="row" style=${a.undone_at ? "opacity:.5" : ""}>
    <div class="grow"><div class="name">${ACTIONS[a.action] || a.action} <span class="muted" style="font-weight:500">${
    detail ? "· " + detail : ""
  }</span></div>
      <div class="sub">${a.admin || "ادمین"} · ${ago(a.at)}${a.undone_at ? " · برگشت خورد" : ""}</div></div>
    ${
    a.can_undo && html`<button class="btn sm" disabled=${busy} onClick=${() =>
      run("undo", { audit_id: a.id }, {
        danger: a.action === "void" ? "برگرداندن ابطال" : null,
        ok: "برگشت خورد",
      })}>↩️</button>`
  }
  </div>`;
}

function AuditLog() {
  const app = useApp();
  const [items, setItems] = useState(null);
  const [more, setMore] = useState(true);
  const load = async (before) => {
    try {
      const page = await call("audit", { chat: app.chat, before });
      setItems((cur) => (before ? [...(cur || []), ...page] : page));
      setMore(page.length >= 50);
    } catch (e) {
      app.toast(errText(e), "bad");
    }
  };
  useEffect(() => {
    load(null);
  }, [app.chat, app.rev]);
  return html`<${Section} title="🧾 دفتر ثبت" sub="هر کار ادمین؛ ↩️ = برگشت">
    <div class="card list">${
    !items
      ? html`<${Skel} n=${2} />`
      : items.length === 0
      ? html`<div class="muted" style="padding:10px">هنوز کاری ثبت نشده.</div>`
      : items.map((a) => html`<${AuditRow} key=${a.id} a=${a} />`)
  }</div>
    ${
    more && items?.length > 0 && html`<button class="btn sm mt" style="width:100%" onClick=${() =>
      load(items[items.length - 1].id)}>بیشتر</button>`
  }
  <//>`;
}

// ── 📊 stats ───────────────────────────────────────────────────────────────
function StatsTab() {
  const app = useApp();
  const [s, reload, err] = useLoad("stats", { chat: app.chat }, [app.chat, app.rev]);
  const [scope, setScope] = useState("week");
  if (err && !s) {
    return html`
      <div class="page">
        <${Err} err=${err} retry=${reload} />
      </div>
    `;
  }
  const k = s?.kpi || {};
  const daily = s?.daily || [];
  const maxD = Math.max(1, ...daily.map((d) => d.games));
  const maxM = Math.max(1, ...daily.map((d) => d.msgs));
  const byGame = Object.entries((scope === "week" ? s?.games_week : s?.games_all) || {}).sort((a, b) => b[1] - a[1]);
  const maxG = Math.max(1, ...byGame.map(([, n]) => n));
  const maxH = Math.max(1, ...(s?.hours || [1]));
  return html`<div class="page">
    <div class="topbar"><div class="grow"><h1>📊 آمار</h1><div class="sub">${
    s ? `هفته از ${weekLabel(s.week_start)}` : "…"
  }</div></div>
      <button class="icon-btn" aria-label="تازه کردن" onClick=${reload}>↻</button></div>
    <${ChatPicker} />
    ${
    !s ? html`<${Skel} n=${4} />` : html`
      <div class="kpis">
        <div class="kpi">
          <div class="v">${fa(k.players_week)}</div>
          <div class="l">بازیکن این هفته</div>
          <div class="h">کل: ${fa(k.players_all)}</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.games_week)}</div>
          <div class="l">بازی این هفته</div>
          <div class="h">امروز: ${fa(k.games_today)}</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.points_week)}</div>
          <div class="l">امتیاز داده‌شده</div>
          <div class="h">این هفته</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.active_7d)}</div>
          <div class="l">فعال در ۷ روز</div>
          <div class="h">اعضای شناخته‌شده: ${fa(k.members)}</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.msgs_24h)}</div>
          <div class="l">پیام در ۲۴ ساعت</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.games_all)}</div>
          <div class="l">کل بازی‌ها</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.bans_active)}</div>
          <div class="l">محروم فعلی</div>
          <div class="h">هشدار ۷ روز: ${fa(k.alerts_7d)}</div>
        </div>
        <div class="kpi">
          <div class="v">${fa(k.admin_actions_7d)}</div>
          <div class="l">کار ادمین در ۷ روز</div>
        </div>
      </div>

      <${Section} title="🎮 بازی در ۱۴ روز اخیر">
        <div class="card">
          <div class="bars">${daily.map((d, i) =>
            html`<div class=${"b" + (i === daily.length - 1 ? " now" : "")} title=${`${
              pdate.format(new Date(d.day))
            }: ${fa(d.games)}`} style=${`height:${Math.max(2, (d.games / maxD) * 100)}%`}></div>`
          )}</div>
          <div class="axis"><span>۱۴ روز پیش</span><span>امروز</span></div>
        </div>
        <//>

        <${Section} title="💬 پیام‌های گروه در ۱۴ روز اخیر">
          <div class="card">
            <div class="bars">${daily.map((d, i) =>
              html`<div class=${"b" + (i === daily.length - 1 ? " now" : "")} title=${fa(d.msgs)} style=${`height:${
                Math.max(2, (d.msgs / maxM) * 100)
              }%`}></div>`
            )}</div>
            <div class="axis"><span>۱۴ روز پیش</span><span>امروز</span></div>
          </div>
          <//>

          <${Section} title="🏅 محبوب‌ترین بازی‌ها" right=${html`
            <div style="width:170px">
              <${Seg} value=${scope} onChange=${setScope} options=${[["week", "هفته"], [
                "all",
                "همیشه",
              ]]} />
            </div>
          `}>
            <div class="card">${byGame.length === 0
              ? html`<div class="muted">بازی‌ای نبوده.</div>`
              : byGame.map(([g, n]) =>
                html`
                  <div class="hbar"
                    style=${gvar(g)}><span>${gico(g)} ${gname(
                      g,
                    )}</span><span class="track"><span class="fill" style=${`width:${
                      (n / maxG) * 100
                    }%`}></span></span><span class="n">${fa(n)}</span></div>
                `
              )}</div>
            <//>

            <${Section} title="🕐 شلوغ‌ترین ساعت‌ها" sub="پیام‌ها · ۳۰ روز · وقت تهران">
              <div class="card">
                <div class="heat">${s.hours.map((n, h) =>
                  html`<i title=${`${fa(h)}:۰۰ — ${fa(n)}`} style=${`opacity:${0.08 + 0.92 * (n / maxH)}`}></i>`
                )}</div>
                <div class="axis"><span>۰</span><span>۶</span><span>۱۲</span><span>۱۸</span><span>۲۳</span></div>
              </div>
              <//>
    `
  }
  </div>`;
}

// ── shell ──────────────────────────────────────────────────────────────────
const TABS = [
  ["live", "🎮", "زنده", LiveTab],
  ["board", "🏆", "جدول", BoardTab],
  ["people", "👥", "افراد", PeopleTab],
  ["manage", "🛡", "مدیریت", ManageTab],
  ["stats", "📊", "آمار", StatsTab],
];

function Gate({ icon = "🛡", title, text, children }) {
  return html`
    <div class="gate">
      <div><div class="logo">${icon}</div><h2 style="margin:0 0 6px">${title}</h2><div class="muted">${text}</div>${children}</div>
    </div>
  `;
}

function App() {
  const [me, setMe] = useState(null);
  const [bootErr, setBootErr] = useState(null);
  const [chat, setChatRaw] = useState(() => Number(localStorage.getItem("uhm.chat")) || null);
  const [tab, setTab] = useState(() => localStorage.getItem("uhm.tab") || "live");
  const [sheets, setSheets] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [live, setLive] = useState(null);
  const [conn, setConn] = useState("connecting");
  const [rev, setRev] = useState(0);
  const sid = useRef(0);

  const toast = useCallback((text, tone = "", undoId = null) => {
    const id = ++sid.current;
    setToasts((t) => [...t.slice(-2), { id, text, tone, undoId }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), undoId ? 6000 : 3200);
  }, []);
  const sheet = useCallback((C, props = {}) => {
    const id = ++sid.current;
    haptic.tap();
    setSheets((s) => [...s, { id, C, props }]);
  }, []);
  const closeTop = useCallback(() => setSheets((s) => s.slice(0, -1)), []);
  const setChat = (c) => {
    setChatRaw(Number(c));
    localStorage.setItem("uhm.chat", String(c));
  };
  const go = (t) => {
    haptic.pick();
    setSheets([]);
    setTab(t);
    localStorage.setItem("uhm.tab", t);
    globalThis.scrollTo?.(0, 0);
  };

  // boot
  useEffect(() => {
    if (tg) {
      tg.ready();
      tg.expand();
      try {
        tg.disableVerticalSwipes?.();
        const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
        tg.setHeaderColor?.(bg);
        tg.setBackgroundColor?.(bg);
        tg.setBottomBarColor?.(bg);
      } catch (_) { /* old clients */ }
      tg.onEvent?.(
        "themeChanged",
        () => document.documentElement.classList.toggle("light", tg.colorScheme === "light"),
      );
    }
    if (!initData && !demo) return setBootErr("outside");
    call("me").then((m) => {
      setMe(m);
      if (!m.chats.some((c) => Number(c.id) === Number(chat))) setChat(m.chats[0]?.id || null);
    }).catch((e) => setBootErr(e?.status === 401 || e?.status === 403 ? "denied" : e));
  }, []);

  // live stream (all chats; filtered per tab)
  useEffect(() => {
    if (!me) return;
    return liveStream(setLive, (s) => {
      setConn(s);
      if (s === "denied") setBootErr("denied");
    });
  }, [me]);

  // Telegram back button closes the top sheet
  useEffect(() => {
    const bb = tg?.BackButton;
    if (!bb) return;
    if (sheets.length) {
      bb.show();
      bb.onClick(closeTop);
      return () => bb.offClick(closeTop);
    }
    bb.hide();
  }, [sheets.length]);

  const undo = async (id) => {
    try {
      await call("undo", { audit_id: id });
      haptic.ok();
      toast("برگشت خورد ↩️", "good");
      setRev((r) => r + 1);
    } catch (e) {
      toast(errText(e), "bad");
    }
  };

  if (bootErr === "outside") {
    return html`<${Gate} title="پنل مدیران" text="این پنل فقط داخل تلگرام و از دکمه‌ی «🛡 پنل» در /admin ربات باز می‌شود.">
      <a class="btn mt" href="?demo">👀 دیدن نسخه‌ی نمایشی</a><//>`;
  }
  if (bootErr === "denied") {
    return html`<${Gate} icon="🔒" title="دسترسی نداری" text="این پنل فقط برای ادمین‌های ربات است." />`;
  }
  if (bootErr) {
    return html`<${Gate} icon="⚠️" title="باز نشد" text=${errText(bootErr)}><button class="btn mt" onClick=${() =>
      location.reload()}>دوباره</button><//>`;
  }
  if (!me) {
    return html`<${Gate} title="در حال باز کردن پنل…" text=${
      demo ? "نسخه‌ی نمایشی با داده‌ی ساختگی" : "بررسی دسترسی"
    } />`;
  }

  const ctx = { me, chat, setChat, tab, go, sheet, toast, live, conn, rev, bump: () => setRev((r) => r + 1) };
  const liveCount = (live?.games || []).filter((g) => Number(g.chat_id) === Number(chat)).length;
  const Tab = TABS.find((t) => t[0] === tab)?.[3] || LiveTab;
  return html`<${Ctx.Provider} value=${ctx}>
    ${
    demo &&
    html`<div class="banner accent" style="margin:10px 14px 0;border-radius:12px">👀 نسخه‌ی نمایشی — همه‌ی داده‌ها ساختگی است</div>`
  }
    <${Tab} key=${tab} />
    <nav class="tabbar">${
    TABS.map(([id, ico, label]) =>
      html`<button class=${"tab" + (tab === id ? " on" : "")} onClick=${() => go(id)}>
        <span class="ico">${ico}</span>${label}
        ${id === "live" && liveCount > 0 && html`<span class="dot" style="background:var(--good)"></span>`}
        ${id === "manage" && live?.alerts > 0 && html`<span class="dot"></span>`}
      </button>`
    )
  }</nav>
    ${
    sheets.map((s, i) =>
      html`<${s.C} key=${s.id} ...${s.props} close=${i === sheets.length - 1 ? closeTop : closeTop} />`
    )
  }
    <div class="toasts">${
    toasts.map((t) =>
      html`<div key=${t.id} class=${"toast " + t.tone + (t.undoId ? " act" : "")}>${t.text}${
        t.undoId && html`<button class="toast-undo" onClick=${() => undo(t.undoId)}>↩️ برگشت</button>`
      }</div>`
    )
  }</div>
  <//>`;
}

render(html`<${App} />`, document.getElementById("app"));
