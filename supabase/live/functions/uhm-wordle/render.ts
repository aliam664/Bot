// Board / result / ladder / leaderboard rendering (HTML messages).
import { faNum } from "../_shared/text.ts";
import { clip, esc, RLM, Z } from "./text.ts";

export const SQ: Record<string, string> = { G: "🟩", Y: "🟨", X: "⬜" };
export const ALPHA = [..."ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیئء"];
export const SOLVE_PTS: Record<number, number> = { 3: 3, 4: 4, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10 };
export const LADDER = [3, 4, 5, 6];
export const squares = (
  fb: string,
  len: number,
) => (fb ? [...fb].map((c) => SQ[c] || "⬜").join("") : "▫️".repeat(len));
export const fbs = (g: any): string[] => (Array.isArray(g?.f) ? g.f : [g?.f]).map((x: unknown) => String(x ?? ""));

export function modeLine(v: any) {
  const b: string[] = [];
  if (v.mode === "twin") b.push(Z`👯 دوقلو: ${faNum(2)} کلمه~ی مخفی هم~زمان`);
  if (v.mode === "blitz") b.push(Z`⚡ سرعتی · امتیاز ×۲`);
  if (v.mode === "ladder") b.push(Z`🪜 پله~ی ${faNum(v.stage)} از ${faNum(v.stages || LADDER.length)}`);
  if (v.mode === "custom") b.push(Z`👑 کلمه~ی انتخابیِ ${esc(clip(v.setter_name))}`);
  if (v.golden) b.push(Z`⭐️ کلمه~ی طلایی · امتیاز ×۲`);
  return b.join("\n");
}
export function guessRows(v: any) {
  return (v.guesses || []).map((g: any) => {
    const sq = fbs(g).map((f) => squares(f, v.len)).join("  ");
    return `${RLM}${sq}  <b>${esc(g.w)}</b> <i>${esc(clip(g.n, 12))}</i>`;
  });
}
export function letterInfo(v: any) {
  const present = new Set<string>(), seen = new Set<string>();
  const greens: (string | null)[][] = [];
  for (const g of v.guesses || []) {
    const k = [...String(g.k || "")];
    fbs(g).forEach((f, b) => {
      if (!f || (v.boards > 1 && Number(v.solved_at?.[b] || 0) > 0)) return;
      greens[b] ||= Array(v.len).fill(null);
      k.forEach((ch, i) => {
        seen.add(ch);
        if (f[i] === "G") {
          present.add(ch);
          greens[b][i] = ch;
        }
        if (f[i] === "Y") present.add(ch);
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
  const L: string[] = [Z`🟩 <b>وردل گروهی</b> · ${faNum(v.len)} حرفی`];
  const ml = modeLine(v);
  if (ml) L.push(ml);
  L.push("");
  const rows = guessRows(v);
  if (rows.length) L.push(...rows);
  else L.push(`${RLM}${Array(v.boards || 1).fill("⬜".repeat(v.len)).join("  ")}  ` + Z`<i>منتظر اولین حدس…</i>`);
  L.push("");
  const li = letterInfo(v);
  if (rows.length) {
    (v.boards > 1 ? li.greens : li.greens.slice(0, 1)).forEach((gr, b) => {
      if (!gr || !gr.some(Boolean) || (v.solved_at?.[b] ?? 0) > 0) return;
      L.push(`🧩 ${v.boards > 1 ? faNum(b + 1) + ": " : ""}${RLM}${gr.map((c) => c || "◽").join(" ")}`);
    });
    if (li.present.length) L.push(`✅ هست: ${li.present.join(" ")}`);
    if (li.absent.length) L.push(`❌ نیست: ${li.absent.join(" ")}`);
    if (li.untested.length && li.untested.length < 32) L.push(Z`🔠 امتحان~نشده: ${li.untested.join(" ")}`);
  }
  if (v.boards > 1) {
    (v.solved_name || []).forEach((n: string | null, i: number) => {
      if (n) L.push(Z`🎉 کلمه~ی ${faNum(i + 1)} رو ${esc(clip(n))} حل کرد`);
    });
  }
  const hints = (Array.isArray(v.hints) ? v.hints : []).filter((h: unknown) => h);
  if (hints.length) L.push(`💡 راهنما: ${esc(hints.join(" / "))}`);
  else if (v.has_hint) L.push(Z`💡 راهنما از حدس ${faNum(v.hint_from)} باز می~شه`);
  const used = Number(v.count || 0), max = Number(v.max || 0);
  let prog = Z`🎯 حدس ${faNum(used)} از ${faNum(max)}`;
  if (max - used <= 2 && max > used) prog += Z` · فقط ${faNum(max - used)} حدس مونده!`;
  L.push(prog);
  if (v.deadline_left != null) L.push(Z`⏱ ${faNum(v.deadline_left)} ثانیه مونده`);
  const pts = Math.ceil((SOLVE_PTS[v.len] || 6) * (v.golden ? 2 : 1) * (v.mode === "blitz" ? 2 : 1));
  L.push("");
  L.push(Z`✍️ هر کلمه~ی ${faNum(v.len)} حرفی بفرستی یه حدسه — بدون دکمه`);
  L.push(Z`🔥 حرف سبز تازه +۱ · حل کردن +${faNum(pts)}`);
  return L.join("\n");
}
export function renderResult(v: any) {
  const titles: Record<string, string> = {
    won: Z`🏆 <b>حل شد!</b>`,
    lost: Z`💀 <b>این دست کلمه برد!</b>`,
    expired: Z`⌛ <b>وردل به خاطر بی~فعالیتی بسته شد</b>`,
    cancelled: Z`🛑 <b>وردل متوقف شد</b>`,
  };
  const L: string[] = [titles[v.state] || titles.cancelled, Z`🟩 وردل ${faNum(v.len)} حرفی`];
  const ml = modeLine(v);
  if (ml) L.push(ml);
  L.push("");
  const ans: string[] = Array.isArray(v.answers) ? v.answers : [];
  const hints: string[] = Array.isArray(v.hints) ? v.hints : [];
  ans.forEach((a, i) => {
    let line = Z`🔑 کلمه${ans.length > 1 ? " " + faNum(i + 1) : ""}: <b>${esc(a)}</b>`;
    const sn = v.solved_name?.[i];
    if (sn) line += Z` — 🥇 ${esc(clip(sn))} (حدس ${faNum(v.solved_at?.[i])})`;
    L.push(line);
    if (hints[i]) L.push(`💡 ${esc(hints[i])}`);
  });
  const rows = guessRows(v);
  if (rows.length) L.push("", ...rows);
  const aw = Array.isArray(v.result?.awards) ? v.result.awards : [];
  if (aw.length) {
    L.push(
      "",
      Z`🎖 امتیازها: ` + aw.slice(0, 8).map((a: any) => `${esc(clip(a.name, 14))} +${faNum(a.pts)}`).join(" · "),
    );
  }
  if (v.result?.notes) L.push("", esc(v.result.notes));
  if (v.mode === "ladder" && ["won", "lost"].includes(v.state) && Number(v.stage) < Number(v.stages || LADDER.length)) {
    L.push(
      "",
      Z`🪜 پله~ی بعد (${faNum(LADDER[Number(v.stage)] || Number(v.len) + 1)} حرفی) چند ثانیه دیگه شروع می~شه…`,
    );
  } else {
    L.push("", Z`🔁 دست بعد: «وردل» · «وردل ۷» · «وردل سرعتی» · «وردل پلکانی»`);
  }
  return L.join("\n");
}
export function renderLadderSummary(x: any) {
  const st: any[] = Array.isArray(x.standings) ? x.standings : [];
  const medal = ["🥇", "🥈", "🥉"];
  const L = [Z`🪜 <b>پایان وردل پلکانی!</b>`, ""];
  if (!st.length) L.push(Z`این دور کسی امتیاز نگرفت 😅`);
  st.slice(0, 10).forEach((s, i) =>
    L.push(Z`${medal[i] || faNum(i + 1) + "."} ${esc(clip(s.name))} — ${faNum(s.pts)} امتیاز · ${faNum(s.solves)} حل`)
  );
  if (x.champion) L.push("", Z`👑 قهرمان پله~ها: <b>${esc(clip(x.champion.name))}</b> (+${faNum(x.bonus || 5)} جایزه)`);
  L.push("", Z`🔁 یه دور دیگه؟ «وردل پلکانی»`);
  return L.join("\n");
}
export function renderTop(t: any) {
  const medal = ["🥇", "🥈", "🥉"];
  const L = [Z`🟩 <b>برترین~های وردل</b>`, "", Z`📅 این هفته:`];
  const wk: any[] = t?.week || [];
  if (!wk.length) L.push(Z`هنوز کسی این هفته وردل نزده — اولین نفر باش! «وردل»`);
  wk.forEach((s, i) =>
    L.push(Z`${medal[i] || faNum(i + 1) + "."} ${esc(clip(s.name))} — ${faNum(s.pts)} امتیاز · ${faNum(s.solves)} حل`)
  );
  const all: any[] = t?.all || [];
  if (all.length) {
    L.push(
      "",
      Z`🏛 بیشترین حل از اول: ` + all.map((s) => `${esc(clip(s.name, 14))} ${faNum(s.solves)}`).join(" · "),
    );
  }
  const rounds = Number(t?.rounds || 0), wins = Number(t?.wins || 0);
  if (rounds) L.push(Z`📊 ${faNum(rounds)} دست بازی شده · گروه ${faNum(Math.round((wins * 100) / rounds))}٪ برده`);
  return L.join("\n");
}
