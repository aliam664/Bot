// Facts about the bot itself.

export const BOT_USERNAME = "UHM009_BOT";

/**
 * Regex for "/name" or "/name@UHM009_BOT" followed by whitespace or end of text.
 * commandRegex(["chain", "medals"]).test("/medals@UHM009_BOT") === true
 */
export const commandRegex = (names: string[]) =>
  new RegExp(`^\\/(?:${names.join("|")})(?:@${BOT_USERNAME})?(?:\\s|$)`, "i");

/**
 * Update types the webhook asks Telegram for: inline_query = inline dooz (@UHM009_BOT in a private
 * chat, see uhm-dooz-gateway/inline.ts). Inline mode itself is switched on with setMySettings
 * (uhm-wordle job {"action": "inline"}).
 */
export const ALLOWED_UPDATES = ["message", "callback_query", "inline_query"];
/** Hint shown after "@UHM009_BOT " in the message field. */
export const INLINE_PLACEHOLDER = "دوز با دوستت یا غول UHM…";
