// Inline keyboard builders.

export interface InlineButton {
  text: string;
  callback_data: string;
}

export const button = (text: string, callback_data: string): InlineButton => ({ text, callback_data });
export const keyboard = (inline_keyboard: unknown[][]) => ({ inline_keyboard });

/** Admin Mini App (GitHub Pages build of panel/, see docs/ADMIN_PANEL.md). */
export const PANEL_URL = "https://aliam664.github.io/Bot/";
/** Button that opens a Mini App (private chats only). */
export const webAppButton = (text: string, url = PANEL_URL) => ({ text, web_app: { url } });
