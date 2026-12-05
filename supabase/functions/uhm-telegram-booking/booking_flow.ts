// Customer side: free slots, questions, booking summary text.
import { button, keyboard } from "../_shared/keyboard.ts";
import { tehranDateTime } from "../_shared/time.ts";
import { rpc } from "./db.ts";
import { mainMenu } from "./keyboards.ts";
import { checkMembership } from "./membership.ts";
import { send } from "./messaging.ts";

export const answersSummary = (a) => Array.isArray(a) ? a.map((x) => `${x.q}: ${x.a}`).join("\n") : "";
export const bookingInfo = (b) =>
  `#${b.id} | ${tehranDateTime(b.starts_at)} (ایران)\n${b.display_name || "کاربر"}${
    b.username ? " | @" + b.username : ""
  }\nشناسه: ${b.user_id}\nوضعیت: ${b.status}\n${answersSummary(b.answers)}`;
export async function showSlots(user, chat, page = 0) {
  if (!await checkMembership(user, chat)) return;
  const all = await rpc("available_slots"), size = 8, max = Math.max(0, Math.ceil(all.length / size) - 1);
  page = Math.max(0, Math.min(page, max));
  if (!all.length) return send(chat, "در حال حاضر وقت خالی وجود ندارد. لطفاً بعداً بررسی کنید.", mainMenu);
  const list = all.slice(page * size, (page + 1) * size).map(
      (s) => [button(tehranDateTime(s.starts_at), `slot:${Math.floor(new Date(s.starts_at).getTime() / 1000)}`)],
    ),
    nav: any[] = [];
  if (page > 0) nav.push(button("◀️ قبلی", `page:${page - 1}`));
  if (page < max) nav.push(button("بعدی ▶️", `page:${page + 1}`));
  if (nav.length) list.push(nav);
  list.push([button("🏠 منوی اصلی", "home")]);
  return send(chat, `یک زمان انتخاب کنید (ساعت ایران؛ صفحه ${page + 1} از ${max + 1}):`, keyboard(list));
}
export async function askQuestion(chat, data) {
  const q = data.questions[data.index];
  if (!q) {
    return send(
      chat,
      `اطلاعات را بررسی کنید:\nزمان: ${tehranDateTime(data.start)}\n${
        answersSummary(data.answers)
      }\n\nدرخواست پس از ارسال منتظر تأیید مدیر می‌ماند.`,
      keyboard([[button("✅ ارسال درخواست", "submit"), button("❌ انصراف", "home")]]),
    );
  }
  return send(chat, `${data.index + 1}. ${q.title}${q.required ? " (اجباری)" : " (اختیاری؛ برای رد کردن - بفرستید)"}`);
}
