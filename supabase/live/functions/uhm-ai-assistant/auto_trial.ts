// Trial of the automatic answers on the group's recent history (nothing is sent to the
// group): which messages would get a ready answer, which questions would be answered from
// the cards (with the AI check for a sample), and why the rest would stay silent. The
// report goes to the bot admins in private. Started from the panel («📈 امتحان روی
// پیام‌های قبلی») or by the job request {"trial": true}.
import { BOT_USERNAME } from "../_shared/bot.ts";
import { notifyAdmins, rpc } from "./clients.ts";
import { BOT_ID, MAX_QUESTION_CHARS } from "./config.ts";
import { AUTO_CARDS, buildAutoMessages, helpersOf, type Level, quickList, threshold } from "./auto.ts";
import { askSignal, mentionsAny, quickMatch, type QuickTopic } from "./auto_signal.ts";
import { embed } from "./embed.ts";
import { isNoAnswer, kbWords, SEM_MIN, takeRefs, topicOf } from "./kb.ts";
import { nearestCards, type SimCard } from "./kb_find.ts";
import { complete } from "./pool.ts";
import { esc, faNum } from "./text.ts";

export interface HistoryRow {
  message_id: number;
  user_id: number | null;
  body: string;
  sent_at: string;
  reply_user: number | null;
  reply_to?: number | null;
  parent?: string | null;
  other_reply_sec?: number | null;
}

export type Route =
  | "helper"
  | "bot"
  | "to_other"
  | "quick"
  | "quick_short"
  | "quick_dup"
  | "chatter"
  | "bot_topic"
  | "answered"
  | "candidate";

export interface Classified {
  row: HistoryRow;
  route: Route;
  level?: Level;
  topic?: QuickTopic;
}

const BOT_MENTION = new RegExp(`@${BOT_USERNAME}(?!\\w)`, "i");

/**
 * The cheap part of the decision for each message, in order (ready-answer repeats within
 * the topic's cooldown are links; the same member again is silence).
 */
export function classify(
  rows: HistoryRow[],
  helpers: { ids: Set<string>; names: string[] },
  topics: QuickTopic[],
  s: { quick?: boolean; owner?: string; plain?: string; delay?: number },
  botId = BOT_ID,
): Classified[] {
  const lastQuick = new Map<number, number>();
  const userQuick = new Map<string, number>();
  const delay = Number(s.delay ?? 60);
  const out: Classified[] = [];
  for (const row of rows) {
    const raw = String(row.body || "");
    const at = Date.parse(row.sent_at);
    if (helpers.ids.has(String(row.user_id))) {
      out.push({ row, route: "helper" });
      continue;
    }
    if (BOT_MENTION.test(raw) || (!!botId && Number(row.reply_user) === botId)) {
      out.push({ row, route: "bot" });
      continue;
    }
    if (s.quick) {
      const m = quickMatch(raw, topics);
      if ("topic" in m) {
        const q = m.topic;
        const key = `${row.user_id}:${q.id}`;
        let route: Route = "quick";
        if (at - (userQuick.get(key) ?? -Infinity) < 30 * 60_000) route = "quick_dup";
        else if (at - (lastQuick.get(q.id) ?? -Infinity) < Number(q.cooldown_min ?? 10) * 60_000) {
          route = "quick_short";
        } else lastQuick.set(q.id, at);
        if (route !== "quick_dup") userQuick.set(key, at);
        out.push({ row, route, topic: q });
        continue;
      }
    }
    const toHelper = mentionsAny(raw, helpers.names) ||
      (row.reply_user !== null && row.reply_user !== undefined && helpers.ids.has(String(row.reply_user)));
    const level: Level = toHelper ? "owner" : "plain";
    const replyOther = !toHelper &&
      (row.reply_user ? Number(row.reply_user) !== Number(row.user_id) : !!row.reply_to && !row.parent); // replied to a message we do not know (the bot, a sticker…)
    if (replyOther) {
      out.push({ row, route: "to_other", level });
      continue;
    }
    if (s[level] !== "on" && s[level] !== "shadow") {
      out.push({ row, route: "chatter", level });
      continue;
    }
    if (!askSignal(raw) || kbWords(raw).length < 2 || raw.length > MAX_QUESTION_CHARS) {
      out.push({ row, route: "chatter", level });
      continue;
    }
    if (topicOf(raw) === "bot") {
      out.push({ row, route: "bot_topic", level });
      continue;
    }
    const other = row.other_reply_sec;
    if (other !== null && other !== undefined && other >= 0 && other <= delay) {
      out.push({ row, route: "answered", level });
      continue;
    }
    out.push({ row, route: "candidate", level });
  }
  return out;
}

export interface TrialResult {
  messages: number;
  routes: Record<string, number>;
  quick: Record<string, number>;
  candidates: Record<Level, number>;
  answer: Record<Level, number>;
  checked: number;
  confirmed: number;
  sims: Record<string, number>;
  samples: { level: Level; body: string; card: number; sim: number; ok?: boolean; text?: string }[];
  near: { level: Level; body: string; card: number; sim: number }[];
}

const cut = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;
};

export async function runTrial(o: { hours?: number; ai?: number; notify?: boolean } = {}): Promise<TrialResult | null> {
  const v = await rpc("auto_view");
  const s = v?.settings || {};
  if (!s.chat) return null;
  const rows: HistoryRow[] = await rpc("auto_history", { p_chat: s.chat, p_hours: o.hours ?? 24 * 7, p_limit: 8000 });
  const helpers = await helpersOf(Number(s.chat));
  const topics = (await quickList())?.items || [];
  const all = classify(rows || [], helpers, topics, { ...s, quick: true, owner: "on", plain: "on" });

  const r: TrialResult = {
    messages: all.length,
    routes: {},
    quick: {},
    candidates: { owner: 0, plain: 0 },
    answer: { owner: 0, plain: 0 },
    checked: 0,
    confirmed: 0,
    sims: {},
    samples: [],
    near: [],
  };
  for (const c of all) {
    r.routes[c.route] = (r.routes[c.route] || 0) + 1;
    if (c.route === "quick") r.quick[c.topic!.title] = (r.quick[c.topic!.title] || 0) + 1;
    if (c.route === "candidate") r.candidates[c.level!]++;
  }

  // Nearest cards for every candidate (embeddings in batches of 100).
  const cands = all.filter((c) => c.route === "candidate");
  const hits: { c: Classified; top: SimCard[] }[] = [];
  for (let i = 0; i < cands.length; i += 100) {
    const part = cands.slice(i, i + 100);
    const e = await embed(part.map((c) => c.row.body), 20_000);
    if (!e) break;
    for (let j = 0; j < part.length; j++) {
      const top = e.vectors[j] ? await nearestCards(e.vectors[j], e.model, "approved", AUTO_CARDS, SEM_MIN) : null;
      if (top) hits.push({ c: part[j], top });
    }
  }
  const pass: { c: Classified; cards: SimCard[] }[] = [];
  for (const h of hits) {
    const best = h.top[0]?.sim || 0;
    const bucket = best >= 0.85
      ? "85+"
      : best >= 0.8
      ? "80-85"
      : best >= 0.75
      ? "75-80"
      : best >= 0.7
      ? "70-75"
      : "<70";
    r.sims[bucket] = (r.sims[bucket] || 0) + 1;
    const min = threshold(s.strict, h.c.level!);
    const cards = h.top.filter((x) => x.sim >= min);
    if (cards.length) {
      r.answer[h.c.level!]++;
      pass.push({ c: h.c, cards });
    } else if (best >= min - 0.06 && r.near.length < 8) {
      r.near.push({ level: h.c.level!, body: cut(h.c.row.body, 90), card: h.top[0].id, sim: best });
    }
  }

  // The AI check for a sample (the real answers need it too).
  const budget = Math.max(0, Math.min(o.ai ?? 20, 40));
  for (const p of pass) {
    const sample: TrialResult["samples"][number] = {
      level: p.c.level!,
      body: cut(p.c.row.body, 110),
      card: p.cards[0].id,
      sim: p.cards[0].sim,
    };
    if (r.checked < budget) {
      r.checked++;
      const parent = p.c.row.parent && Number(p.c.row.reply_user) !== Number(p.c.row.user_id) ? p.c.row.parent : "";
      const res = await complete(buildAutoMessages(p.c.row.body, p.cards, String(parent || ""), p.c.level!), {
        maxTokens: 600,
        budgetMs: 15_000,
        callTimeoutMs: 10_000,
        attempts: 2,
        temperature: 0.2,
        tier: "bg",
      });
      if (res.ok) {
        const t = isNoAnswer(res.text) ? null : takeRefs(res.text, p.cards.length);
        sample.ok = !!t?.text && t.used.length > 0;
        if (sample.ok) {
          r.confirmed++;
          sample.text = cut(t!.text, 160);
        }
      }
    }
    if (r.samples.length < 12) r.samples.push(sample);
  }
  if (o.notify !== false) await sendReport(r, o.hours ?? 24 * 7);
  return r;
}

const ROUTE_LABEL: Record<string, string> = {
  helper: "از ادمین‌ها",
  bot: "از خود ربات پرسیدن (مثل الان)",
  to_other: "جواب به یه نفر دیگه",
  chatter: "گپ / سوال نیست",
  bot_topic: "درباره‌ی خود ربات",
  answered: `یکی زودتر جواب داد`,
};

export function reportText(r: TrialResult, hours: number) {
  const n = (k: string) => faNum(r.routes[k] || 0);
  const pct = (x: number) => `${faNum(Math.round(x * 100))}٪`;
  const quick = Object.entries(r.quick).map(([k, v]) => `${esc(k)} ${faNum(v)}`).join("، ");
  const lines = [
    `📈 <b>امتحان جواب خودکار روی ${faNum(Math.round(hours / 24))} روز اخیر گروه</b>`,
    `(هیچ پیامی تو گروه فرستاده نشد)`,
    ``,
    `📨 ${faNum(r.messages)} پیام بررسی شد.`,
    `📦 جواب آماده: ${n("quick")} بار کامل${quick ? ` (${quick})` : ""} · ${n("quick_short")} بار فقط لینک «👆» · ${
      n("quick_dup")
    } بار تکراری (ساکت)`,
    `❓ سوال‌های ممکن: ${faNum(r.candidates.owner)} با تگ/ریپلای ادمین · ${faNum(r.candidates.plain)} بدون تگ`,
    `🎯 کارت با شباهت کافی: ${faNum(r.answer.owner)} با تگ · ${faNum(r.answer.plain)} بدون تگ`,
    r.checked
      ? `🤖 هوش مصنوعی از ${faNum(r.checked)} مورد نمونه ${faNum(r.confirmed)} تا رو تأیید کرد (${
        pct(r.confirmed / r.checked)
      })`
      : `🤖 بررسی هوش مصنوعی انجام نشد`,
    ``,
    `🤫 ساکت: ${
      ["answered", "chatter", "to_other", "bot", "helper", "bot_topic"].map((k) => `${ROUTE_LABEL[k]} ${n(k)}`).join(
        " · ",
      )
    }`,
    `📊 شباهت نزدیک‌ترین کارت: ${Object.entries(r.sims).sort().map(([k, v]) => `${k}: ${faNum(v)}`).join(" · ") || "—"}`,
  ];
  if (r.samples.length) {
    lines.push("", "<b>نمونه‌ی جواب‌ها:</b>");
    for (const x of r.samples) {
      const mark = x.ok === undefined ? "▫️" : x.ok ? "✅" : "🚫";
      lines.push(
        `${mark} ${x.level === "owner" ? "👤" : "💬"} «${esc(x.body)}» → کارت #${x.card} (${pct(x.sim)})` +
          (x.text ? `\n   ↳ ${esc(x.text)}` : ""),
      );
    }
    lines.push("✅ تأیید شد و جواب می‌دادم · 🚫 هوش مصنوعی رد کرد و ساکت می‌موندم · ▫️ بررسی نشد");
  }
  if (r.near.length) {
    lines.push("", "<b>نزدیک به حد (جواب نمی‌دادم):</b>");
    for (const x of r.near) lines.push(`• «${esc(x.body)}» → #${x.card} (${pct(x.sim)})`);
  }
  return lines.join("\n").slice(0, 4000);
}

async function sendReport(r: TrialResult, hours: number) {
  await notifyAdmins(reportText(r, hours), { inline_keyboard: [[{ text: "🙋 جواب خودکار", callback_data: "ai:au" }]] });
}
