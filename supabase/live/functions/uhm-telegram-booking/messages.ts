// Private text messages: /start, /admin, answers and admin inputs.
import { isAdmin } from "./access.ts";
import { adminInput, showPanel } from "./admin_panel.ts";
import { askQuestion } from "./booking_flow.ts";
import { getConfig, getState, setState } from "./db.ts";
import { mainMenu } from "./keyboards.ts";
import { send } from "./messaging.ts";
import { clean } from "./util.ts";

export async function handleMessage(m) {
  if (m.chat?.type !== "private" || !m.from?.id || typeof m.text !== "string") return;
  const user = m.from.id, chat = m.chat.id, text = clean(m.text, 1500);
  if (!text) return;
  if (/^\/start(?:\s|$)/.test(text)) {
    await setState(user, "idle");
    return send(chat, (await getConfig()).welcome, mainMenu);
  }
  if (/^\/admin(?:\s|$)/.test(text)) {
    if (!isAdmin(user, chat)) return send(chat, "دسترسی مجاز نیست.");
    await setState(user, "idle");
    return showPanel(chat, "menu");
  }
  const s = await getState(user);
  if (s.state === "admin_input" && isAdmin(user, chat)) return adminInput(user, chat, s.data.operation, text);
  if (s.state === "answering") {
    const d = s.data, q = d.questions?.[d.index];
    if (!q) return send(chat, "از دکمه ارسال درخواست استفاده کنید.");
    if (text === "-" && q.required) return send(chat, "پاسخ این سؤال اجباری است.");
    d.answers.push({ q: q.title, a: text === "-" ? "—" : text.slice(0, 1000) });
    d.index++;
    await setState(user, "answering", d);
    return askQuestion(chat, d);
  }
  return send(chat, "از دکمه‌های زیر استفاده کنید.", mainMenu);
}
