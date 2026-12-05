// Inline keyboard builders.

export interface InlineButton {
  text: string;
  callback_data: string;
}

export const button = (text: string, callback_data: string): InlineButton => ({ text, callback_data });
export const keyboard = (inline_keyboard: unknown[][]) => ({ inline_keyboard });
