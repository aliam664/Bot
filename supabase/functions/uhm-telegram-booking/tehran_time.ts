// Convert "YYYY-MM-DD HH:MM" in Iran local time to an ISO UTC timestamp (DST safe).
export function localToUtc(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) throw Error("زمان را به شکل 2027-01-15 14:30 بفرستید.");
  const [y, mo, d, h, mi] = m.slice(1).map(Number), w = Date.UTC(y, mo - 1, d, h, mi), t = new Date(w);
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || h > 23 || mi > 59) {
    throw Error("تاریخ یا ساعت معتبر نیست.");
  }
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let g = w;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(f.formatToParts(new Date(g)).map((x) => [x.type, x.value]));
    g += w - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(g)).map((x) => [x.type, x.value]));
  if (+p.year !== y || +p.month !== mo || +p.day !== d || +p.hour !== h || +p.minute !== mi) {
    throw Error("ساعت محلی معتبر نیست.");
  }
  return new Date(g).toISOString();
}
