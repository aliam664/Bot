// A small ZIP reader for Custom Shaders Patch crash reports (crash_….report is a ZIP of log.txt,
// custom_shaders_patch.log, race.ini, …). Stored and deflated entries only, in memory, with hard
// limits on entries and unpacked bytes so a hostile archive (zip bomb) cannot exhaust the function.

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface UnzipOptions {
  /** Which entries to unpack (by name and declared unpacked size). */
  want: (name: string, size: number) => boolean;
  /** Unpacked bytes per entry; a bigger entry is skipped. */
  maxEntryBytes: number;
  /** Unpacked bytes for the whole archive; unpacking stops there. */
  maxTotalBytes: number;
  /** Central directory records looked at. */
  maxEntries?: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** True for the "PK\x03\x04" signature every ZIP file starts with. */
export const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

/** Inflates raw deflate data; null when it is broken or unpacks to more than `max` bytes. */
export async function inflateRaw(data: Uint8Array, max: number): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
      new DecompressionStream("deflate-raw"),
    );
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) {
        await reader.cancel().catch(() => null);
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  } catch (_) {
    return null;
  }
}

/**
 * The wanted entries of a ZIP archive, or null when `bytes` is not a readable ZIP.
 * Encrypted, ZIP64 and other compression methods are skipped.
 */
export async function unzip(bytes: Uint8Array, o: UnzipOptions): Promise<ZipEntry[] | null> {
  if (!isZip(bytes)) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: the last 22 bytes plus a comment of up to 64 KB.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  if (at >= bytes.length) return null;

  const names = new TextDecoder("utf-8", { fatal: false });
  const out: ZipEntry[] = [];
  let total = 0;
  for (let n = 0; n < Math.min(count, o.maxEntries ?? 200); n++) {
    if (at + 46 > bytes.length || v.getUint32(at, true) !== CENTRAL) break;
    const flags = v.getUint16(at + 8, true);
    const method = v.getUint16(at + 10, true);
    const packed = v.getUint32(at + 20, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const extraLen = v.getUint16(at + 30, true);
    const commentLen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || flags & 1 || (method !== 0 && method !== 8)) continue;
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) continue; // ZIP64
    if (size > o.maxEntryBytes || total + size > o.maxTotalBytes || !o.want(name, size)) continue;
    if (local + 30 > bytes.length || v.getUint32(local, true) !== LOCAL) continue;
    const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (from + packed > bytes.length) continue;
    const data = bytes.subarray(from, from + packed);

    // The declared size is not trusted: inflation stops at the limits whatever it says.
    const room = Math.min(o.maxEntryBytes, o.maxTotalBytes - total);
    const unpacked = method === 0 ? (data.length <= room ? data.slice() : null) : await inflateRaw(data, room);
    if (!unpacked) continue;
    total += unpacked.length;
    out.push({ name, bytes: unpacked });
  }
  return out;
}
