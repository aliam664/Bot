// Pinned game-group guide (v1): auto-send/pin once per group, /guide, /pin.
import { GUIDE_VERSION_V1, renderGuidePayload } from "../_shared/games.ts";
import { db, extendCleanup, tg } from "./clients.ts";
import { parseId } from "./config.ts";

const guideCheckedChats = new Set<number>();

export async function ensureGroupGuide(chat: number, force = false): Promise<{ sent: boolean; pinned: boolean }> {
  if (!force && guideCheckedChats.has(chat)) return { sent: false, pinned: false };
  guideCheckedChats.add(chat);

  try {
    const claim = await db("rpc/uhm_guide_claim", {
      method: "POST",
      body: { p_chat: chat, p_target_version: GUIDE_VERSION_V1, p_force: force },
    });
    if (!claim?.should_send) return { sent: false, pinned: false };

    const payload = renderGuidePayload();
    let msgId: number | null = parseId(claim.prev_message_id);
    let editedExisting = false;

    if (force && msgId) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msgId, ...payload }, { skipCleanup: true });
        editedExisting = true;
      } catch (_) {
        msgId = null;
      }
    } else {
      msgId = null;
    }

    if (!editedExisting) {
      const sent = await tg("sendMessage", { chat_id: chat, ...payload }, { skipCleanup: true });
      msgId = sent?.message_id || null;
    }

    let pinned = false;
    if (msgId) {
      try {
        await tg(
          "pinChatMessage",
          { chat_id: chat, message_id: msgId, disable_notification: true },
          { skipCleanup: true },
        );
        pinned = true;
      } catch (_) {
        pinned = false;
      }
    }

    await db("rpc/uhm_guide_complete", {
      method: "POST",
      body: {
        p_chat: chat,
        p_message_id: msgId,
        p_is_pinned: pinned,
        p_version: GUIDE_VERSION_V1,
      },
    });
    return { sent: true, pinned };
  } catch (e) {
    console.error("ensureGroupGuide error", String(e));
    return { sent: false, pinned: false };
  }
}

export async function isChatAdmin(chat: number, userId: number): Promise<boolean> {
  try {
    const cm = await tg("getChatMember", { chat_id: chat, user_id: userId }, { skipCleanup: true });
    return ["creator", "administrator"].includes(cm?.status || "");
  } catch (_) {
    return false;
  }
}

export async function handleGuideCommand(m: any, wantsPin: boolean) {
  const chat = m.chat.id;
  if (wantsPin) {
    const admin = await isChatAdmin(chat, m.from.id);
    if (!admin) {
      await tg("sendMessage", {
        chat_id: chat,
        text: "فقط ادمین‌های گروه می‌تونن پیام راهنما رو پین یا آپدیت کنن. (برای دیدن راهنما /guide رو بزن)",
      });
      return;
    }
    const res = await ensureGroupGuide(chat, true);
    if (res.sent && !res.pinned) {
      await tg("sendMessage", {
        chat_id: chat,
        text: "راهنمای بازی فرستاده شد؛ برای اینکه بالای گروه پین بشه، دسترسی «Pin Messages» رو برای ربات روشن کن.",
      });
    }
    return;
  }

  const sent = await tg("sendMessage", { chat_id: chat, ...renderGuidePayload() });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 10);
}
