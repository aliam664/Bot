// One run: queue due booking notices (uhm_enqueue_notifications), send a batch and
// report each result back (uhm_take_notifications → sendMessage → uhm_finish_notification).
import { button, keyboard } from "../_shared/keyboard.ts";
import { createRest } from "../_shared/supabase.ts";
import { callTelegram } from "../_shared/telegram.ts";
import { tehranDateTime } from "../_shared/time.ts";

const db = createRest({ prefer: null, parse: "json", fail: (res) => Error(`database ${res.status}`) });
const rpc = (name: string, body: Record<string, unknown> = {}) => db("rpc/uhm_" + name, { method: "POST", body });

interface Notice {
  id: number;
  lease_id: string;
  booking_id: number;
  event: "reminder" | "expired";
  recipient_type: "customer" | "admin";
  recipient_id: number;
}

const CUSTOMER_KEYBOARD = keyboard([[button("📋 نوبت‌های من", "mine")], [button("📅 درخواست نوبت", "book")]]);

function noticeText(n: Notice, b: any) {
  if (n.event === "expired") return `⌛ درخواست #${n.booking_id} به علت پایان مهلت بررسی منقضی شد.`;
  if (n.recipient_type === "admin") {
    return `🔔 یادآوری نوبت #${n.booking_id}: ${tehranDateTime(b.starts_at)} (ایران) | ${b.display_name}`;
  }
  return `🔔 یادآوری: نوبت #${n.booking_id} در ${tehranDateTime(b.starts_at)} (ساعت ایران) شروع می‌شود.`;
}

async function deliver(n: Notice) {
  const bookings = await db(
    "uhm_bookings?id=eq." + n.booking_id + "&select=id,status,starts_at,display_name&limit=1",
  );
  const b = bookings[0];
  if (!b || (n.event === "reminder" && (b.status !== "confirmed" || new Date(b.starts_at) <= new Date()))) {
    return { sent: false, permanent: true, error: "notice no longer relevant" };
  }
  const text = noticeText(n, b);
  try {
    const payload: Record<string, unknown> = { chat_id: n.recipient_id, text };
    if (n.recipient_type === "customer") payload.reply_markup = CUSTOMER_KEYBOARD;
    const { res, data } = await callTelegram("sendMessage", payload);
    if (res.ok && data.ok) return { sent: true, permanent: false, error: null };
    return { sent: false, permanent: res.status === 403 || res.status === 400, error: `telegram ${res.status}` };
  } catch (_) {
    return { sent: false, permanent: false, error: "network failure" };
  }
}

export async function runNotifications() {
  const queued = await rpc("enqueue_notifications");
  const items: Notice[] = await rpc("take_notifications", { p_limit: 20 });
  let sent = 0, failed = 0;
  for (const n of items) {
    let result;
    try {
      result = await deliver(n);
    } catch (_) {
      result = { sent: false, permanent: false, error: "database read error" };
    }
    await rpc("finish_notification", {
      p_id: n.id,
      p_lease: n.lease_id,
      p_sent: result.sent,
      p_permanent: result.permanent,
      p_error: result.error,
    });
    if (result.sent) sent++;
    else failed++;
  }
  return { queued, leased: items.length, sent, failed };
}
