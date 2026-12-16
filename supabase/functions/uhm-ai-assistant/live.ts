// Live replies: the answer appears while the model is still writing.
//
//   edit   (groups) the first few words go out as a normal reply, then the SAME message is edited
//          about once a second with the rest (Telegram allows ~20 edits a minute in a group);
//          the last edit sets the final, polished text (+ buttons).
//   draft  (private chats) sendMessageDraft (Bot API 9.3+) shows the growing text as a draft
//          bubble; the final text is then sent as a real message, which replaces the draft.
//
// Nothing is shown until the text is worth showing (MIN_CHARS), so a reply that is replaced at
// the end (an action, a sticker alone, the behaviour label) usually never appears at all; when
// something was shown and the turn ends without a text, the message is deleted (cancel).
import { keepLonger, sendGroup, tg, tgQuiet } from "./clients.ts";

/** Characters before the first message goes out (a few words). */
export const MIN_CHARS = 18;
/** Pause between two edits of a group message. */
export const EDIT_EVERY_MS = 1000;
/** Pause between two draft updates in a private chat. */
export const DRAFT_EVERY_MS = 350;
/** Shown at the end of a text that is still being written. */
export const CURSOR = " ▍";

export type LiveMode = "edit" | "draft";

export interface LiveOptions {
  mode: LiveMode;
  /** sendMessage fields without the text (chat_id, reply_parameters, message_thread_id …). */
  body: Record<string, unknown>;
  /** Minutes the group message stays (uhm-group-cleanup). */
  keepMin: number;
  /** Clock (tests). */
  now?: () => number;
}

export class LiveReply {
  /** The group message that is being edited (edit mode). */
  messageId: number | null = null;
  /** When the first text became visible (ms since epoch), or null. */
  shownAt: number | null = null;
  /** The send / edit failed: the turn falls back to one normal message. */
  broken = false;
  private shown = "";
  private wanted = "";
  private lastAt = 0;
  private busy: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly draftId = Math.floor(Math.random() * 2_000_000_000) + 1;
  private readonly now: () => number;

  constructor(private readonly o: LiveOptions) {
    this.now = o.now || Date.now;
  }

  /** Something is (or was) on the screen. */
  get started(): boolean {
    return this.shownAt !== null;
  }

  /** The whole text so far (it only grows; a restart after a switch of model is fine too). */
  push(text: string) {
    if (this.closed || this.broken) return;
    const t = String(text || "").trim();
    if (!t || (!this.started && t.length < MIN_CHARS)) return;
    this.wanted = t;
    if (this.timer) return; // an update is already planned
    const every = this.o.mode === "draft" ? DRAFT_EVERY_MS : EDIT_EVERY_MS;
    const wait = Math.max(0, this.lastAt + every - this.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.busy = this.busy.then(() => this.flush());
    }, this.started ? wait : 0);
  }

  private async flush() {
    if (this.closed || this.broken || !this.wanted || this.wanted === this.shown) return;
    const text = this.wanted;
    this.lastAt = this.now();
    try {
      if (this.o.mode === "draft") {
        await tg("sendMessageDraft", {
          chat_id: this.o.body.chat_id,
          draft_id: this.draftId,
          text: text + CURSOR,
          ...(this.o.body.message_thread_id ? { message_thread_id: this.o.body.message_thread_id } : {}),
        });
      } else if (this.messageId === null) {
        const sent = await sendGroup({ ...this.o.body, text: text + CURSOR }, this.o.keepMin);
        this.messageId = Number(sent?.message_id) || null;
        if (this.messageId === null) throw Error("no message");
      } else {
        await tg("editMessageText", {
          chat_id: this.o.body.chat_id,
          message_id: this.messageId,
          text: text + CURSOR,
          link_preview_options: { is_disabled: true },
        });
      }
      this.shown = text;
      this.shownAt ??= this.now();
    } catch (e) {
      console.error("ai live reply", this.o.mode, String(e));
      this.broken = this.messageId === null; // a failed edit only skips this update
    }
  }

  /** Waits for the update that is under way (no new ones). */
  private async settle() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.busy;
  }

  /**
   * The final text (+ reply_markup / parse_mode in `extra`): the last edit of the group message,
   * or the real message after the draft. Null when nothing could be sent (the caller sends
   * normally then — only when `started` is false).
   */
  async finish(text: string, extra: Record<string, unknown> = {}, keepMin = this.o.keepMin): Promise<any> {
    await this.settle();
    if (this.o.mode === "edit" && this.messageId !== null) {
      const chat = Number(this.o.body.chat_id);
      const edited = await tg("editMessageText", {
        chat_id: chat,
        message_id: this.messageId,
        text,
        link_preview_options: { is_disabled: true },
        ...extra,
      }).then(() => true, () => false);
      if (!edited) {
        // the final edit failed (e.g. HTML): the streamed message goes, the text comes again
        await tgQuiet("deleteMessage", { chat_id: chat, message_id: this.messageId });
        this.messageId = null;
        return await sendGroup({ ...this.o.body, text, ...extra }, keepMin).catch(() => null);
      }
      if (keepMin > this.o.keepMin) await keepLonger(chat, this.messageId, keepMin).catch(() => null);
      return { message_id: this.messageId };
    }
    return await sendGroup({ ...this.o.body, text, ...extra }, keepMin).catch(() => null);
  }

  /** The turn ends without this text: the streamed message is deleted (a draft just expires). */
  async cancel() {
    await this.settle();
    if (this.o.mode === "edit" && this.messageId !== null) {
      await tgQuiet("deleteMessage", { chat_id: this.o.body.chat_id, message_id: this.messageId });
      this.messageId = null;
    }
  }
}

/** Streams in groups by editing, in private chats with drafts. */
export const liveMode = (chat: unknown): LiveMode => (Number(chat) > 0 ? "draft" : "edit");
