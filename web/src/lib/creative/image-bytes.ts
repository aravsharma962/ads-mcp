import type { ImageMime } from "./image-types";

/** The real type from the first bytes. A file name or a header sent by the browser is never trusted. */
export function sniffImage(b: Uint8Array): ImageMime | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length < 16) return null;
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

const word = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const name = (b: Uint8Array, i: number) => String.fromCharCode(...b.subarray(i, i + 4));

/** Every PNG chunk fits in the file, there is a size and picture data, and the end marker arrived. */
function wholePng(b: Uint8Array): boolean {
  if (word(b, 8) !== 13 || name(b, 12) !== "IHDR" || b.length < 33 || !word(b, 16) || !word(b, 20)) return false;
  let data = 0;
  for (let i = 8; i + 12 <= b.length; ) {
    const size = word(b, i), kind = name(b, i + 4);
    if (i + 12 + size > b.length) return false;
    if (kind === "IDAT") data += size;
    if (kind === "IEND") return data > 0;
    i += 12 + size;
  }
  return false;
}

/** A frame with a size, then a scan with data, then the end marker. */
function wholeJpeg(b: Uint8Array): boolean {
  let frame = false;
  for (let i = 2; i + 4 <= b.length; ) {
    if (b[i] !== 0xff) return false;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }                       // filler
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const size = (b[i + 2] << 8) | b[i + 3];
    if (size < 2 || i + 2 + size > b.length) return false;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (size < 8 || !((b[i + 5] << 8) | b[i + 6]) || !((b[i + 7] << 8) | b[i + 8])) return false;
      frame = true;
    }
    if (m === 0xda) {
      if (!frame) return false;
      const from = i + 2 + size;
      for (let j = b.length - 2; j > from; j--) if (b[j] === 0xff && b[j + 1] === 0xd9) return true;   // phones may add data after the end
      return false;
    }
    i += 2 + size;
  }
  return false;
}

/** The announced length arrived and there is a picture in it. */
function wholeWebp(b: Uint8Array): boolean {
  const le = (i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const end = le(4) + 8;
  if (end > b.length) return false;
  for (let i = 12; i + 8 <= end; ) {
    const size = le(i + 4), kind = name(b, i);
    if (i + 8 + size > end) return false;
    if (["VP8 ", "VP8L", "ANMF"].includes(kind)) return size > 10;
    i += 8 + size + (size % 2);
  }
  return false;
}

/** The type of a picture that is all there. null = not a picture, cut off, or only a header. The pixels are not decoded. */
export function checkImage(b: Uint8Array): ImageMime | null {
  const mime = sniffImage(b);
  if (mime === "image/png") return wholePng(b) ? mime : null;
  if (mime === "image/jpeg") return wholeJpeg(b) ? mime : null;
  if (mime === "image/webp") return wholeWebp(b) ? mime : null;
  return null;
}

/** Reads a request body but stops as soon as it is over the limit. null = too large. */
export async function readLimited(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}
