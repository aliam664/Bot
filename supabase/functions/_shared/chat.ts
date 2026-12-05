// Telegram chat / id validation.

/** A group or supergroup (their ids are negative). */
export const isGroupChat = (chat: any): boolean =>
  !!chat && ["group", "supergroup"].includes(chat.type) && Number(chat.id) < 0;

/** Positive Telegram user / message id from callback data, or null. */
export const validUserId = (x: unknown) =>
  /^[1-9]\d{0,15}$/.test(String(x)) && Number.isSafeInteger(Number(x)) ? Number(x) : null;

/** Negative group chat id from callback data, or null. */
export const validGroupId = (x: unknown) =>
  /^-\d{1,16}$/.test(String(x)) && Number.isSafeInteger(Number(x)) ? Number(x) : null;
