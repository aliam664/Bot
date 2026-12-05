// Callback buttons: customer flow, admin decisions and admin panel.
import { button, keyboard } from "../_shared/keyboard.ts";
import { tehranDateTime } from "../_shared/time.ts";
import { isAdmin } from "./access.ts";
import { prompts, showPanel } from "./admin_panel.ts";
import { askQuestion, bookingInfo, showSlots } from "./booking_flow.ts";
import { getConfig, getState, rows, rpc, setState } from "./db.ts";
import { adminMenu, mainMenu } from "./keyboards.ts";
import { checkMembership } from "./membership.ts";
import { notify, safe, send, tg } from "./messaging.ts";
import { clean } from "./util.ts";

export async function handleCallback(q) {
  const user = q.from?.id, chat = q.message?.chat?.id, v = q.data || "";
  if (!user || !chat) return;
  try {
    await tg("answerCallbackQuery", { callback_query_id: q.id });
  } catch (_) { /* best effort */ }
  if (q.message?.chat?.type !== "private") return;
  if (v === "home") {
    await setState(user, "idle");
    return send(chat, (await getConfig()).welcome, mainMenu);
  }
  if (v === "join") {
    if (await checkMembership(user, chat)) return send(chat, "✅ عضویت تأیید شد.", mainMenu);
    return;
  }
  if (v === "book") {
    await setState(user, "idle");
    return showSlots(user, chat);
  }
  if (v.startsWith("page:")) return showSlots(user, chat, Number(v.slice(5)) || 0);
  if (v === "mine") {
    const list = await rows(
      "bookings",
      `user_id=eq.${user}&status=in.(pending,confirmed)&starts_at=gt.${
        encodeURIComponent(new Date().toISOString())
      }&order=starts_at&limit=20`,
    );
    if (!list.length) return send(chat, "نوبت فعالی ندارید.", mainMenu);
    for (const b of list) {
      await send(
        chat,
        `#${b.id}\n${tehranDateTime(b.starts_at)}\n${b.status === "pending" ? "در انتظار تأیید" : "تأیید شده"}`,
        keyboard([[button("❌ لغو نوبت", `cancel:${b.id}`)]]),
      );
    }
    return;
  }
  if (v.startsWith("cancel:")) {
    const id = Number(v.slice(7));
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const b = await rpc("decide", { p_id: id, p_action: "cancelled", p_user_id: user });
    if (b.error) return send(chat, "نوبت قابل لغو نیست.", mainMenu);
    await send(chat, "نوبت لغو شد.", mainMenu);
    await notify(`نوبت توسط کاربر لغو شد:\n${bookingInfo(b)}`);
    return;
  }
  if (v.startsWith("slot:")) {
    if (!await checkMembership(user, chat)) return;
    const seconds = Number(v.slice(5));
    if (!Number.isSafeInteger(seconds) || seconds < 0) return;
    const start = new Date(seconds * 1000).toISOString(), all = await rpc("available_slots");
    if (!all.some((s) => new Date(s.starts_at).getTime() === seconds * 1000)) {
      return send(chat, "این زمان دیگر در دسترس نیست.", mainMenu);
    }
    const questions = await rows("questions", "enabled=eq.true&order=position,id"),
      data = { start, questions, index: 0, answers: [] };
    await setState(user, "answering", data);
    return askQuestion(chat, data);
  }
  if (v === "submit") {
    if (!await checkMembership(user, chat)) return;
    const s = await getState(user), d = s.data;
    if (s.state !== "answering" || !d.start || d.index !== d.questions.length) {
      return send(chat, "درخواست منقضی شده؛ دوباره شروع کنید.", mainMenu);
    }
    const b = await rpc("claim", {
      p_user_id: user,
      p_name: clean([q.from.first_name, q.from.last_name].filter(Boolean).join(" "), 200),
      p_username: q.from.username || null,
      p_start: d.start,
      p_answers: d.answers,
    });
    await setState(user, "idle");
    if (b.error) return send(chat, "این زمان دیگر آزاد نیست. زمان دیگری انتخاب کنید.", mainMenu);
    await send(
      chat,
      `✅ درخواست #${b.id} ثبت شد و منتظر تأیید مدیر است.\nزمان: ${tehranDateTime(b.starts_at)}\nمهلت تأیید تا: ${
        tehranDateTime(b.expires_at)
      } (ایران)`,
      mainMenu,
    );
    await notify(
      `📥 درخواست جدید:\n${bookingInfo(b)}\nمهلت: ${tehranDateTime(b.expires_at)}`,
      keyboard([[button("✅ تأیید", `approve:${b.id}`), button("❌ رد", `reject:${b.id}`)]]),
    );
    return;
  }
  if (
    v.startsWith("a:") || v.startsWith("approve:") || v.startsWith("reject:") || v.startsWith("acancel:") ||
    v.startsWith("acancel_yes:")
  ) {
    if (!isAdmin(user, chat)) return send(chat, "دسترسی مجاز نیست.");
    if (v.startsWith("acancel:")) {
      const id = Number(v.slice(8));
      if (!Number.isSafeInteger(id) || id <= 0) return;
      return send(
        chat,
        `آیا از لغو نوبت #${id} مطمئن هستید؟`,
        keyboard([[button("بله، لغو کن", `acancel_yes:${id}`), button("خیر", "a:menu")]]),
      );
    }
    if (v.startsWith("acancel_yes:")) {
      const id = Number(v.slice(12));
      if (!Number.isSafeInteger(id) || id <= 0) return;
      const b = await rpc("decide", { p_id: id, p_action: "admin_cancelled", p_user_id: null });
      if (b.error) return send(chat, "این نوبت قابل لغو نیست.", adminMenu);
      await send(chat, `نوبت #${id} لغو شد.`, adminMenu);
      await safe(b.user_id, `نوبت #${id} برای ${tehranDateTime(b.starts_at)} توسط مدیر لغو شد.`, mainMenu);
      return;
    }
    if (v.startsWith("approve:") || v.startsWith("reject:")) {
      const [action, idtext] = v.split(":"), id = Number(idtext);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      const b = await rpc("decide", {
        p_id: id,
        p_action: action === "approve" ? "confirmed" : "rejected",
        p_user_id: null,
      });
      if (b.error) return send(chat, "این درخواست منقضی شده یا قبلاً بررسی شده است.", adminMenu);
      await send(chat, `درخواست #${id} ${action === "approve" ? "تأیید" : "رد"} شد.`, adminMenu);
      await safe(
        b.user_id,
        `درخواست #${id} برای ${tehranDateTime(b.starts_at)} ${action === "approve" ? "✅ تأیید شد" : "❌ رد شد"}.`,
        mainMenu,
      );
      return;
    }
    const section = v.slice(2);
    if (section === "reset") {
      await setState(user, "idle");
      return send(chat, "عملیات فعلی لغو شد.", adminMenu);
    }
    if (prompts[section]) {
      await setState(user, "admin_input", { operation: section });
      return send(chat, prompts[section] + "\n\nبرای انصراف /admin را بزنید.");
    }
    return showPanel(chat, section);
  }
}
