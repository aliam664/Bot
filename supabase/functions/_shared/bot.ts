// Facts about the bot itself.

export const BOT_USERNAME = "UHM009_BOT";

/**
 * Regex for "/name" or "/name@UHM009_BOT" followed by whitespace or end of text.
 * commandRegex(["chain", "medals"]).test("/medals@UHM009_BOT") === true
 */
export const commandRegex = (names: string[]) =>
  new RegExp(`^\\/(?:${names.join("|")})(?:@${BOT_USERNAME})?(?:\\s|$)`, "i");
