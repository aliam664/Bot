// Date formatting in Iran time and the Persian calendar.

const TEHRAN = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
  timeZone: "Asia/Tehran",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** e.g. "۱۴۰۵/۰۹/۱۴، ۱۳:۳۰" */
export const tehranDateTime = (value: string | number | Date) => TEHRAN.format(new Date(value));

/** Same as tehranDateTime but "—" for empty values. */
export const tehranDateTimeOrDash = (value: unknown) => value ? tehranDateTime(value as string) : "—";
