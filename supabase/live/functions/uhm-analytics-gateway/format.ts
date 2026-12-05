// Parsing and formatting helpers for the statistics screens.
import { tehranDateTimeOrDash } from "../_shared/time.ts";

export const parseUserId = (x) => /^\d{1,16}$/.test(String(x)) ? String(x) : null;
export const parsePage = (x) => /^\d{1,5}$/.test(String(x)) ? Number(x) : 0;
export const shortText = (x) => String(x ?? "").replace(/[\r\n]+/g, " ").slice(0, 300);
export function messageDescription(m) {
  const t = m.content || {};
  let kind = "پیام";
  if (t.photo) kind = "عکس";
  else if (t.video) kind = "ویدئو";
  else if (t.document) kind = "فایل";
  else if (t.voice) kind = "پیام صوتی";
  else if (t.audio) kind = "صدا";
  else if (t.sticker) kind = "استیکر";
  else if (t.animation) kind = "انیمیشن";
  else if (t.video_note) kind = "ویدئوی گرد";
  else if (t.location) kind = "موقعیت مکانی";
  else if (t.contact) kind = "مخاطب";
  else if (t.text) kind = "متن";
  let value = t.text || t.caption || t.document?.file_name || "";
  if (t.location) value = `${t.location.latitude}, ${t.location.longitude}`;
  if (t.contact) value = `${t.contact.first_name || ""} ${t.contact.phone_number || ""}`;
  return `${tehranDateTimeOrDash(m.received_at)} | ${kind}${value ? "\n" + shortText(value) : ""}`;
}
export function media(t) {
  if (t.photo?.length) return ["sendPhoto", "photo", t.photo[t.photo.length - 1].file_id];
  for (
    const [k, method] of [
      ["video", "sendVideo"],
      ["document", "sendDocument"],
      ["voice", "sendVoice"],
      ["audio", "sendAudio"],
      ["sticker", "sendSticker"],
      ["animation", "sendAnimation"],
      ["video_note", "sendVideoNote"],
    ]
  ) if (t[k]?.file_id) return [method, k, t[k].file_id];
  return null;
}
