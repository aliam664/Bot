// Telegram Bot API access.
import { BOT_TOKEN } from "./env.ts";

export const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}/`;

/** POST one Bot API call and return the raw HTTP response. */
export function postTelegram(method: string, body: unknown, init: { signal?: AbortSignal } = {}): Promise<Response> {
  return fetch(TELEGRAM_API + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...init,
  });
}

/** One Bot API call with the JSON answer. Never throws on Telegram errors; network errors still throw. */
export async function callTelegram(
  method: string,
  body: unknown,
  init: { signal?: AbortSignal } = {},
): Promise<{ res: Response; data: any }> {
  const res = await postTelegram(method, body, init);
  const data = await res.json();
  return { res, data };
}

export interface TelegramClientOptions {
  /**
   * Called when Telegram answers with an error. Return the Error to throw, or any
   * other value to ignore the error and resolve the call with that value
   * (e.g. `null` / `true` for "message is not modified").
   */
  fail: (method: string, res: Response, data: any, body: any) => unknown;
  /** Called after every successful call (e.g. to queue bot messages for cleanup). */
  after?: (method: string, body: any, result: any) => unknown | Promise<unknown>;
}

/** `tg(method, body)` → result of the Bot API call. */
export function createTelegram(opts: TelegramClientOptions) {
  return async function tg(method: string, body: Record<string, any>): Promise<any> {
    const { res, data } = await callTelegram(method, body);
    if (!res.ok || !data.ok) {
      const outcome = await opts.fail(method, res, data, body);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }
    if (opts.after) await opts.after(method, body, data.result);
    return data.result;
  };
}

/** True for Telegram's harmless "message is not modified" edit error. */
export const isNotModified = (data: any) => /message is not modified/i.test(data?.description || "");

/** True when deleting failed only because the message is already gone. */
export const isAlreadyDeleted = (status: number, description: unknown) =>
  status === 400 && /message to delete not found/i.test(String(description || ""));
