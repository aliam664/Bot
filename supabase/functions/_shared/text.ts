// Text helpers (Persian digits, safe one-line strings).

export const FA_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

/** 123 → "۱۲۳" (any non-digit characters are kept). */
export const faNum = (n: unknown) => String(n ?? "").replace(/\d/g, (d) => FA_DIGITS[Number(d)]);

/** "۱۲۳" / "١٢٣" → "123". */
export const enDigits = (s: string) =>
  s
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660));

/** Any value → single line string of at most `max` characters. */
export const oneLine = (x: unknown, max: number) => String(x ?? "").replace(/[\r\n]+/g, " ").slice(0, max);

/** "First Last" of a Telegram user, one line, max 80 chars, "بازیکن" (player) when empty. */
export const playerName = (u: any) =>
  [u?.first_name, u?.last_name]
    .filter(Boolean)
    .join(" ")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 80) || "بازیکن";
