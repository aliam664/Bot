// Small parsing helpers.
import { BOT_TOKEN } from "../_shared/env.ts";

export const BOT_ID_TEXT = String(BOT_TOKEN).split(":")[0];

export const cleanText = (x: unknown) => String(x ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
export const isCommand = (s: unknown, n: string) =>
  new RegExp("^/" + n + "(?:@UHM009_BOT)?(?:\\s|$)", "i").test(String(s || ""));
export const parseUserId = (x: unknown) => (/^[1-9]\d{0,15}$/.test(String(x)) ? Number(x) : null);
