// ?job=1 — expire unanswered requests and send reminders.
import { tehranDateTime } from "../_shared/time.ts";
import { getConfig, patch, rows } from "./db.ts";
import { mainMenu } from "./keyboards.ts";
import { notify, safe } from "./messaging.ts";

export async function runJobs() {
  const now = new Date(),
    expired = await patch("bookings", `status=eq.pending&expires_at=lte.${encodeURIComponent(now.toISOString())}`, {
      status: "expired",
    });
  for (const b of expired) {
    await safe(b.user_id, `درخواست #${b.id} به علت پایان مهلت بررسی منقضی شد.`, mainMenu);
    await notify(`درخواست #${b.id} منقضی شد.`);
  }
  const c = await getConfig(),
    upper = new Date(now.getTime() + c.reminder_minutes * 60000).toISOString(),
    due = await rows(
      "bookings",
      `status=eq.confirmed&reminder_sent_at=is.null&starts_at=gt.${
        encodeURIComponent(now.toISOString())
      }&starts_at=lte.${encodeURIComponent(upper)}&order=starts_at&limit=100`,
    );
  for (const b of due) {
    if (
      await safe(b.user_id, `🔔 یادآوری: نوبت #${b.id} در ${tehranDateTime(b.starts_at)} (ایران) شروع می‌شود.`, mainMenu)
    ) {
      await patch("bookings", `id=eq.${b.id}&reminder_sent_at=is.null`, { reminder_sent_at: new Date().toISOString() });
      await notify(`🔔 یادآوری نوبت #${b.id}: ${tehranDateTime(b.starts_at)} | ${b.display_name}`);
    }
  }
  return { expired: expired.length, reminders: due.length };
}
