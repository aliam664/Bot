// «🔎 بررسی لاگ»: someone sends Assetto Corsa's log.txt (or errors.txt / custom_shaders_patch.log)
// in the group or in the bot's private chat → a rule-based diagnosis, no AI.
// A Custom Shaders Patch crash report (crash_….report, a ZIP of those logs plus race.ini …) is
// unpacked in memory and its logs go through the same rules, with the car / track of the session.
//
// The file is read in memory and forgotten: only the matching lines (user folder and Steam id
// masked) appear in the reply; nothing is stored. Up to MAX_BYTES; a bigger log is from many
// sessions — the game rewrites log.txt on every start, so a fresh one is asked for.
import { isLogFile, REPORT_NAME } from "../_shared/log_file.ts";
import { tgQuiet } from "./clients.ts";
import { downloadFile } from "./media.ts";
import { esc, faNum } from "./text.ts";
import { isZip, unzip } from "./zip.ts";

export const MAX_BYTES = 2 * 1024 * 1024;
/** Crash reports are usually 0.2–0.7 MB, up to ~4 MB. */
export const MAX_REPORT_BYTES = 8 * 1024 * 1024;
/** Unpacked limits for one report (the logs inside; screenshots / dumps are never unpacked). */
export const MAX_REPORT_ENTRY = 4 * 1024 * 1024;
export const MAX_REPORT_TOTAL = 12 * 1024 * 1024;
/** Lines kept from the end besides every line that matches a rule (the crash is usually last). */
export const TAIL_LINES = 300;
const MAX_FINDINGS = 4;

export { isLogFile };

// ─── links (channel posts, see the KB cards) ────────────────────────────────────────────
const CSP_POST = "https://t.me/UhmChannel009/27";
const PURE_POST = "https://t.me/UhmChannel009/26";
const VIDEO_POST = "https://t.me/UhmChannel009/24";

export interface Finding {
  id: string;
  icon: string;
  title: string;
  advice: string;
  line: string;
}

interface Rule {
  id: string;
  icon: string;
  test: RegExp;
  title: (line: string, all: string[]) => string;
  advice: (line: string, all: string[]) => string;
}

/** The car / track folder a line points at (content\cars\<name>\…). */
export function contentOf(line: string): { kind: "car" | "track"; name: string } | null {
  const m = /content[\\/]+(cars|tracks)[\\/]+([^\\/\s"'<>:|]+)/i.exec(line);
  return m ? { kind: m[1].toLowerCase() === "cars" ? "car" : "track", name: m[2] } : null;
}
const what = (line: string, all: string[]) => {
  const c = contentOf(line) || all.map(contentOf).find(Boolean) || null;
  return c ? `${c.kind === "car" ? "ماشین" : "پیست"} «${c.name}»` : "یه ماشین یا پیست";
};
const pyApp = (all: string[]) => {
  for (const l of all) {
    const m = /apps[\\/]+python[\\/]+([^\\/\s"']+)/i.exec(l);
    if (m) return m[1];
  }
  return "";
};

/** Most specific first; one finding per rule. */
export const RULES: Rule[] = [
  {
    id: "oom",
    icon: "🧠",
    test: /out of memory|E_OUTOFMEMORY|bad_alloc|not enough memory|insufficient memory|failed to allocate/i,
    title: () => "حافظه (رم یا حافظه‌ی کارت گرافیک) پر شده",
    advice: () =>
      "کیفیت بافت‌ها (Texture) و آینه‌ها رو پایین بیارید، تعداد ماشین‌ها/ترافیک رو کم کنید، برنامه‌های اضافه (مرورگر، دیسکورد) رو ببندید " +
      "و اگه رم ۸ گیگ یا کمتره، فایل Page File ویندوز رو بزرگ‌تر کنید. پک کامل روی سیستم ضعیف سنگینه؛ نسخه‌ی سبک Pure هم هست: " +
      PURE_POST,
  },
  {
    id: "gpu",
    icon: "🎮",
    test: /DXGI_ERROR_DEVICE_(REMOVED|HUNG|RESET)|device (removed|hung)|TDR|nvlddmkm|atikmdag/i,
    title: () => "درایور کارت گرافیک وسط بازی قطع شده (Device Removed)",
    advice: () =>
      "درایور کارت گرافیک رو آپدیت کنید (یا یه نسخه‌ی پایدارتر نصب کنید)، اورکلاک کارت گرافیک رو بردارید و تنظیمات گرافیک رو یه پله پایین بیارید. " +
      "اگه فقط با پک پیش میاد، اول Pure و لایت‌پچ رو با نسخه‌های کانال یکی کنید.",
  },
  {
    id: "dll",
    icon: "🧩",
    test: /\b(dwrite|dxgi|d3d11|d3dcompiler_\d+|reshade)\.dll\b|reshade/i,
    title: () => "فایل‌های لایت‌پچ خراب شده‌اند یا با ReShade تداخل دارن",
    advice: () =>
      "اگه ReShade نصب کردید، فایل‌های dxgi.dll / d3d11.dll ش رو از پوشه‌ی بازی بردارید. بعد لایت‌پچ (CSP) رو کامل پاک کنید و نسخه‌ی کانال رو " +
      `از نو نصب کنید: ${CSP_POST}`,
  },
  {
    id: "weather",
    icon: "☁️",
    test:
      /(weather|pure|sol)[^\n]{0,80}(error|failed|not found|missing|exception|crash)|(error|failed)[^\n]{0,60}(weather|pure)\b/i,
    title: () => "اسکریپت آب‌وهوا (Pure) با نسخه‌ی لایت‌پچ جور نیست",
    advice: () =>
      `پک V8 فقط با این دوتا درست کار می‌کنه: لایت‌پچ 0.3.0 preview595 (${CSP_POST}) و Pure 3.21 (${PURE_POST}). ` +
      `هر دو رو با همین نسخه‌ها دوباره نصب کنید، بعد پک رو. 🎬 ویدیوی نصب: ${VIDEO_POST}`,
  },
  {
    id: "python",
    icon: "🐍",
    test:
      /Traceback \(most recent call last\)|File "?apps[\\/]+python|python[^\n]{0,40}(error|exception|failed)|apps[\\/]+python[\\/][^\n]*(error|exception)/i,
    title: (_l, all) => `یکی از اپ‌های پایتون خطا داده${pyApp(all) ? ` («${pyApp(all)}»)` : ""}`,
    advice: (_l, all) =>
      `از Content Manager ← Settings ← Assetto Corsa ← Apps، ${
        pyApp(all) ? `اپ «${pyApp(all)}»` : "اپ‌های پایتون"
      } رو خاموش کنید ` +
      "(اگه مسابقه خودبه‌خود «Race cancelled» می‌شه هم معمولاً همینه). بعد یکی‌یکی روشنشون کنید تا مقصر پیدا بشه.",
  },
  {
    id: "ai_line",
    icon: "🛣",
    test: /fast_lane\.ai|ai spline|ai[\\/]+fast_lane/i,
    title: (l, all) => `${what(l, all)} خط هوش مصنوعی (AI line) نداره`,
    advice: () =>
      "روی این پیست ماشین‌های هوش مصنوعی و ترافیک کار نمی‌کنن. یا تنها (Practice / Hotlap) برونید یا پیستی رو انتخاب کنید که AI داره " +
      "(مثلاً Shutoko برای مود ترافیک).",
  },
  {
    id: "mod",
    icon: "🚗",
    test:
      /\.kn5[^\n]{0,60}(not found|missing|cannot|failed|error)|(cannot|can't|failed to|unable to) (load|find|open)[^\n]{0,80}\.kn5|could not find suspension object|KEY_NOT_FOUND|missing (car|track) data|data\.acd[^\n]{0,40}(error|failed|corrupt)/i,
    title: (l, all) => `مود ${what(l, all)} خراب یا ناقص نصب شده`,
    advice: (l, all) =>
      `${what(l, all)} رو یه بار دیگه کامل نصب کنید (پوشه‌ی قبلی رو پاک کنید) یا با یه ماشین/پیست دیگه امتحان کنید. ` +
      "مودهای سایت‌های نامعتبر زیاد این‌طوری‌ان.",
  },
  {
    id: "steam",
    icon: "🟦",
    test: /SteamAPI_Init|steam[^\n]{0,30}(not running|failed|error)/i,
    title: () => "بازی به استیم وصل نشده",
    advice: () => "استیم رو باز کنید و وارد حساب بشید، بعد بازی رو از Content Manager اجرا کنید.",
  },
  {
    id: "crash",
    icon: "💥",
    test: /CRASH in|Unhandled exception|ACCESS_VIOLATION|EXCEPTION_[A-Z_]+|crash(ed)? at/i,
    title: (l, all) =>
      (contentOf(l) || all.some((x) => contentOf(x))) ? `بازی کرش کرده — احتمالاً از ${what(l, all)}` : "بازی کرش کرده",
    advice: (l, all) =>
      (contentOf(l) || all.some((x) => contentOf(x)))
        ? `همون ${what(l, all)} رو پاک یا دوباره نصب کنید و با یه ماشین/پیست دیگه امتحان کنید.`
        : "اول با یه ماشین و پیست اصلی بازی (Kunos) امتحان کنید؛ اگه درست بود، مشکل از مودیه که انتخاب کرده بودید. " +
          "اگه نه، لایت‌پچ و Pure رو با نسخه‌های کانال دوباره نصب کنید.",
  },
];

/** User folder, Steam id and long hex ids masked — the reply quotes lines publicly. */
export function mask(line: string): string {
  return line
    .replace(/([a-z]:[\\/]+users[\\/]+)[^\\/"'\n]+/gi, "$1…")
    .replace(/(\/home\/|\/Users\/)[^/\s"']+/g, "$1…")
    .replace(/\b7656119\d{10}\b/g, "7656119…")
    .replace(/\b[0-9a-f]{24,}\b/gi, "…")
    .replace(/\s+/g, " ")
    .trim();
}

/** The graphics card, when the log names it. */
export function gpuOf(lines: string[]): string {
  for (const l of lines.slice(0, 400)) {
    const m =
      /(NVIDIA GeForce [^\n,;()]{2,30}|NVIDIA [A-Z]+ ?\d{3,4}[^\n,;()]{0,20}|AMD Radeon [^\n,;()]{2,30}|Radeon [^\n,;()]{2,30}|Intel\(R\) (?:UHD|HD|Iris)[^\n,;()]{0,30})/i
        .exec(l);
    if (m) return m[1].replace(/\s+/g, " ").trim().slice(0, 50);
  }
  return "";
}

export interface Report {
  lines: number;
  findings: Finding[];
  gpu: string;
  /** Crash reports only. */
  crash?: CrashInfo;
}

export interface CrashInfo {
  /** The logs that were checked, best first. */
  files: string[];
  car: string;
  track: string;
  csp: string;
}

/** Rule-based diagnosis of a log's text. */
export function analyzeLog(text: string): Report {
  const all = text.replace(/\r/g, "").split("\n");
  const tailFrom = Math.max(0, all.length - TAIL_LINES);
  const keep = all.filter((l, i) =>
    i >= tailFrom || /error|fail|crash|exception|not found|missing|cannot|memory/i.test(l)
  );
  const findings: Finding[] = [];
  for (const r of RULES) {
    // the last matching line: the crash / error that ended the session
    let hit = "";
    for (let i = keep.length - 1; i >= 0; i--) {
      if (r.test.test(keep[i])) {
        hit = keep[i];
        break;
      }
    }
    if (!hit) continue;
    const near = keep.slice(Math.max(0, keep.indexOf(hit) - 15), keep.indexOf(hit) + 15);
    findings.push({
      id: r.id,
      icon: r.icon,
      title: r.title(hit, near),
      advice: r.advice(hit, near),
      line: mask(hit).slice(0, 160),
    });
  }
  // a crash explained by a more specific rule needs no separate entry
  const specific = findings.some((f) => f.id !== "crash" && f.id !== "steam");
  const out = specific ? findings.filter((f) => f.id !== "crash") : findings;
  return { lines: all.length, findings: out.slice(0, MAX_FINDINGS), gpu: gpuOf(all) };
}

// ─── crash reports ───────────────────────────────────────────────────────────────────────
/** Text entries of a report that are checked, best first; any other .txt / .log comes after. */
const REPORT_LOGS = ["log.txt", "custom_shaders_patch.log", "errors.txt", "py_log.txt"];
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const logRank = (name: string) => {
  const i = REPORT_LOGS.indexOf(baseName(name).toLowerCase());
  return i < 0 ? REPORT_LOGS.length : i;
};
/** Entries worth unpacking: the logs and race.ini (never screenshots, dumps or configs). */
export const wantEntry = (name: string) => /\.(txt|log)$/i.test(name) || /(^|[\\/])race\.ini$/i.test(name);

/** `KEY=value` of a section of an .ini file. */
export function iniValue(ini: string, section: string, key: string): string {
  let inside = false;
  for (const raw of ini.replace(/\r/g, "").split("\n")) {
    const l = raw.trim();
    const sec = /^\[([^\]]+)\]/.exec(l);
    if (sec) {
      inside = sec[1].trim().toUpperCase() === section;
      continue;
    }
    const kv = inside ? /^([A-Z_0-9]+)\s*=\s*(.*)$/i.exec(l) : null;
    if (kv && kv[1].toUpperCase() === key) return kv[2].replace(/\s*;.*$/, "").trim();
  }
  return "";
}

/** "0.3.0-preview595" from the first lines of a CSP log. */
export function cspOf(text: string): string {
  const m = /Custom Shaders Patch,? v?(\d+\.\d+[\w.\-]*)/i.exec(text.slice(0, 20_000));
  return m ? m[1].replace(/[.,]+$/, "").slice(0, 30) : "";
}

const safeName = (s: string) => s.replace(/[^\w.\- ]/g, "").slice(0, 60);

/** The rules over every log of a crash report; one finding per rule, from the best log. */
export function analyzeReport(entries: { name: string; text: string }[]): Report {
  const logs = entries.filter((e) => /\.(txt|log)$/i.test(e.name))
    .sort((a, b) => logRank(a.name) - logRank(b.name));
  const race = entries.find((e) => /(^|[\\/])race\.ini$/i.test(e.name))?.text || "";
  const byId = new Map<string, Finding>();
  let lines = 0;
  let gpu = "";
  let csp = "";
  for (const e of logs) {
    const r = analyzeLog(e.text);
    lines += r.lines;
    gpu ||= r.gpu;
    csp ||= cspOf(e.text);
    for (const f of r.findings) if (!byId.has(f.id)) byId.set(f.id, f);
  }
  const order = (f: Finding) => RULES.findIndex((r) => r.id === f.id);
  let findings = [...byId.values()].sort((a, b) => order(a) - order(b));
  if (findings.some((f) => f.id !== "crash" && f.id !== "steam")) findings = findings.filter((f) => f.id !== "crash");
  const config = iniValue(race, "RACE", "CONFIG_TRACK");
  const track = safeName(iniValue(race, "RACE", "TRACK"));
  return {
    lines,
    findings: findings.slice(0, MAX_FINDINGS),
    gpu,
    crash: {
      files: logs.map((e) => baseName(e.name)),
      car: safeName(iniValue(race, "RACE", "MODEL")),
      track: track && config ? `${track} (${safeName(config)})` : track,
      csp,
    },
  };
}

const NUM = ["①", "②", "③", "④"];
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${faNum((bytes / 1024 / 1024).toFixed(1)).replace(".", "٫")} مگ`
    : `${faNum(Math.max(1, Math.round(bytes / 1024)))} کیلوبایت`;

export function reportText(name: string, bytes: number, r: Report): string {
  const c = r.crash;
  const head = c
    ? `🔎 <b>بررسی گزارش کرش</b> · <code>${esc(name)}</code> · ${size(bytes)} · ${
      faNum(c.files.length)
    } فایل لاگ\n━━━━━━━━━━━━━━`
    : `🔎 <b>بررسی لاگ</b> · <code>${esc(name)}</code> · ${size(bytes)} · ${faNum(r.lines)} خط\n━━━━━━━━━━━━━━`;
  const facts = [
    c?.car || c?.track
      ? `🏁 موقع کرش: ${
        [c.car && `ماشین «${esc(c.car)}»`, c.track && `پیست «${esc(c.track)}»`].filter(Boolean).join(" · ")
      }`
      : "",
    c?.csp ? `🧩 لایت‌پچ (CSP): ${esc(c.csp)}` : "",
    r.gpu ? `🖥 کارت گرافیک: ${esc(r.gpu)}` : "",
  ].filter(Boolean);
  const gpu = facts.length ? `\n${facts.join("\n")}` : "";
  const foot = `━━━━━━━━━━━━━━\n🤖 بررسی خودکار (بدون هوش مصنوعی) · اگه حل نشد، ادمین‌ها همین ${
    c ? "گزارش" : "لاگ"
  } رو بررسی می‌کنن.`;
  if (!r.findings.length && c) {
    return `${head}${gpu}\n\nتو لاگ‌های این گزارش خطای شناخته‌شده‌ای پیدا نکردم 🤔\n` +
      "یه بار با یه ماشین و پیست اصلی بازی (Kunos) امتحان کنید؛ اگه کرش نکرد، مشکل از همون ماشین یا پیستیه که بالا اومده.\n\n" +
      `ادمین‌ها بررسی می‌کنن 🙏\n${foot}`;
  }
  if (!r.findings.length) {
    return `${head}${gpu}\n\nتو این لاگ خطای شناخته‌شده‌ای پیدا نکردم 🤔\n` +
      "اگه بازی کرش کرده، درست بعد از کرش (قبل از اجرای دوباره‌ی بازی) لاگ رو بفرستید — هر بار اجرا، لاگ از نو نوشته می‌شه.\n\n" +
      `ادمین‌ها بررسی می‌کنن 🙏\n${foot}`;
  }
  const items = r.findings.map((f, i) =>
    `${NUM[i]} ${f.icon} <b>${esc(f.title)}</b>\n<blockquote>${esc(f.line)}</blockquote>\n✅ ${esc(f.advice)}`
  );
  return `${head}${gpu}\n\n${items.join("\n\n")}\n\n${foot}`;
}

export const HOW_TO = "📄 لاگ بازی این‌جاست:\n<code>Documents\\Assetto Corsa\\logs\\log.txt</code>\n" +
  "بعد از کرش (قبل از اجرای دوباره‌ی بازی) همین فایل رو بفرستید.";

// ─── handler ─────────────────────────────────────────────────────────────────────────
const recent = new Map<number, number>();

/** Replies to a log file in a group or in private. */
export async function checkLog(m: any) {
  const doc = m.document;
  const name = String(doc.file_name || "log.txt");
  const reply = (text: string) =>
    tgQuiet("sendMessage", {
      chat_id: m.chat.id,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(m.message_thread_id && m.is_topic_message ? { message_thread_id: m.message_thread_id } : {}),
      reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
    });
  const who = Number(m.from?.id || m.chat.id);
  const last = recent.get(who) || 0;
  if (Date.now() - last < 20_000) return; // a burst of files: answer the first
  recent.set(who, Date.now());
  if (recent.size > 500) recent.clear();

  const isReport = REPORT_NAME.test(name.trim());
  const limit = isReport ? MAX_REPORT_BYTES : MAX_BYTES;
  if (Number(doc.file_size || 0) > limit) {
    return reply(
      isReport
        ? `📦 این گزارش کرش خیلی بزرگه (${size(Number(doc.file_size))}). به‌جاش log.txt رو بفرستید.\n\n${HOW_TO}`
        : `📄 این لاگ خیلی بزرگه (${
          size(Number(doc.file_size))
        }). بازی رو یه بار اجرا کنید تا مشکل پیش بیاد، بعد همون log.txt تازه رو بفرستید.\n\n${HOW_TO}`,
    );
  }
  const file = await downloadFile(String(doc.file_id), limit);
  if (!file) return reply("⚠️ نتونستم فایل رو باز کنم؛ یه بار دیگه بفرستید.");
  if (isZip(file.bytes)) {
    await tgQuiet("sendChatAction", { chat_id: m.chat.id, action: "typing" });
    const entries = await unzip(file.bytes, {
      want: wantEntry,
      maxEntryBytes: MAX_REPORT_ENTRY,
      maxTotalBytes: MAX_REPORT_TOTAL,
    });
    const decode = new TextDecoder("utf-8", { fatal: false });
    const texts = (entries || []).map((e) => ({ name: e.name, text: decode.decode(e.bytes) }))
      .filter((e) => !e.text.slice(0, 2000).includes("\0"));
    if (!texts.some((e) => /\.(txt|log)$/i.test(e.name))) {
      return reply(`⚠️ نتونستم لاگ‌های داخل این فایل رو بخونم.\n\n${HOW_TO}`);
    }
    return reply(reportText(name, file.bytes.length, analyzeReport(texts)));
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(file.bytes);
  if (text.slice(0, 2000).includes("\0")) return reply(`⚠️ این فایل متنی نیست.\n\n${HOW_TO}`);
  await tgQuiet("sendChatAction", { chat_id: m.chat.id, action: "typing" });
  return reply(reportText(name, file.bytes.length, analyzeLog(text)));
}
