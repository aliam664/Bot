// Photos of knowledge cards. Photos are never analysed: a card just keeps the Telegram
// file ids of the screenshots that belong to its solution. Approved cards get a copy in
// the private storage bucket "uhm-ai-kb", because a Telegram file can disappear once the
// original group message is deleted; sending falls back to that copy (and refreshes the
// file id) when Telegram no longer knows the file.
import { BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { rpc, tg, tgQuiet, trackGroup } from "./clients.ts";
import type { Photo } from "./kb.ts";

export const BUCKET = "uhm-ai-kb";
/** The bot's own copies of the photo-contest entries. */
export const PHOTO_BUCKET = "uhm-ai-photos";
const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTOS = 3;

const storageHeaders = (extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  apikey: SERVICE_ROLE_KEY,
  ...extra,
});

/** Downloads a file the bot received (Bot API: at most 20 MB). */
export async function downloadFile(
  fileId: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; path: string } | null> {
  const f = await tgQuiet("getFile", { file_id: fileId });
  if (!f?.file_path || Number(f.file_size || 0) > maxBytes) return null;
  try {
    const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${f.file_path}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length && bytes.length <= maxBytes ? { bytes, path: String(f.file_path) } : null;
  } catch (e) {
    console.error("telegram file download failed", String(e));
    return null;
  }
}

async function download(fileId: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string; ext: string } | null> {
  const f = await downloadFile(fileId, MAX_BYTES);
  if (!f) return null;
  return { bytes: f.bytes, ...imageType(f.path) };
}

/** "photos/file_9.png" → the storage extension and content type. */
export function imageType(path: string): { ext: string; type: string } {
  const ext = /\.png$/i.test(path) ? "png" : /\.webp$/i.test(path) ? "webp" : "jpg";
  return { ext, type: ext === "jpg" ? "image/jpeg" : `image/${ext}` };
}

/** Uploads one object to a private bucket (overwrites). True when stored. */
export async function uploadObject(bucket: string, path: string, bytes: Uint8Array, type: string): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${path}`, {
      method: "POST",
      headers: storageHeaders({ "Content-Type": type, "x-upsert": "true" }),
      body: bytes as unknown as BodyInit,
      signal: AbortSignal.timeout(15_000),
    });
    await res.body?.cancel();
    if (!res.ok) console.error("storage upload failed", bucket, res.status);
    return res.ok;
  } catch (e) {
    console.error("storage upload failed", bucket, String(e));
    return false;
  }
}

/** Copies the not yet archived photos of a card to storage (best effort). */
export async function archivePhotos(cardId: number, photos: Photo[]): Promise<Photo[]> {
  const out = photos.slice(0, MAX_PHOTOS).map((p) => ({ ...p }));
  let changed = false;
  for (const p of out) {
    if (p.path || !p.file_id) continue;
    const d = await download(p.file_id);
    if (!d) continue;
    const name = String(p.uid || crypto.randomUUID()).replace(/[^\w-]/g, "").slice(0, 60);
    const path = `cards/${cardId}/${name}.${d.ext}`;
    if (await uploadObject(BUCKET, path, d.bytes, d.type)) {
      p.path = path;
      changed = true;
    }
  }
  if (changed) await rpc("kb_card_update", { p_id: cardId, p_photos: out }).catch(() => null);
  return out;
}

/** Reads a stored object back (the bot's own copy of a photo). Null when missing / too big. */
export async function downloadObject(
  bucket: string,
  path: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; path: string } | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${path}`, {
      headers: storageHeaders(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length && bytes.length <= maxBytes ? { bytes, path } : null;
  } catch (e) {
    console.error("storage download failed", bucket, String(e));
    return null;
  }
}

/** A link to a stored object, valid for 10 minutes (Telegram can fetch it). */
export async function signedUrl(path: string, bucket = BUCKET): Promise<string | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${path}`, {
      method: "POST",
      headers: storageHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ expiresIn: 600 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const data = await res.json();
    return data?.signedURL ? `${SUPABASE_URL}/storage/v1${data.signedURL}` : null;
  } catch (_) {
    return null;
  }
}

const fileIdOf = (m: any) => m?.photo?.[m.photo.length - 1]?.file_id || null;

/**
 * Sends the photos of a card (as one album) to `base.chat_id`. Returns how many were sent.
 * Group messages are queued for the usual clean-up after `keepMin` minutes.
 */
export async function sendPhotos(
  cardId: number,
  photos: Photo[],
  base: Record<string, unknown>,
  keepMin: number,
): Promise<number> {
  const list = (photos || []).filter((p) => p?.file_id).slice(0, MAX_PHOTOS);
  if (!list.length) return 0;
  const chat = Number(base.chat_id);
  const send = (media: string[]) =>
    media.length === 1 ? tg("sendPhoto", { ...base, photo: media[0] }) : tg("sendMediaGroup", {
      ...base,
      media: media.map((m) => ({ type: "photo", media: m })),
    });
  let sent: any;
  try {
    sent = await send(list.map((p) => p.file_id));
  } catch (_) {
    // Telegram lost a file: use the archived copies.
    const urls: string[] = [];
    for (const p of list) {
      const u = p.path ? await signedUrl(p.path) : null;
      if (u) urls.push(u);
    }
    if (!urls.length || urls.length !== list.length) return 0;
    try {
      sent = await send(urls);
    } catch (_) {
      return 0;
    }
    const fresh = (Array.isArray(sent) ? sent : [sent]).map(fileIdOf);
    if (fresh.every(Boolean)) {
      const updated = list.map((p, i) => ({ ...p, file_id: fresh[i] }));
      await rpc("kb_card_update", { p_id: cardId, p_photos: updated }).catch(() => null);
    }
  }
  await trackGroup(chat, sent, keepMin);
  return Array.isArray(sent) ? sent.length : 1;
}
