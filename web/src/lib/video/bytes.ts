import type { VideoMime } from "./types";

/** Brands of real MP4 video files. HEIC and AVIF pictures and M4A sound use the same box with other names. */
const MP4 = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "M4V ", "M4VH", "M4VP", "MSNV", "dash", "3gp4", "3gp5", "3gp6"]);
const NOT_VIDEO = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis", "M4A ", "M4B ", "M4P ", "crx "]);

/** The real type from the "ftyp" box at the start of the file. Needs the first 64 bytes. */
export function sniffVideo(b: Uint8Array): VideoMime | null {
  if (b.length < 16) return null;
  const text = (i: number) => String.fromCharCode(...b.subarray(i, i + 4));
  const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  if (text(4) !== "ftyp" || size < 16 || size > 1024 || size % 4 !== 0) return null;
  const major = text(8);
  if (NOT_VIDEO.has(major)) return null;
  if (major === "qt  ") return "video/quicktime";
  if (MP4.has(major)) return "video/mp4";
  for (let i = 16; i + 4 <= Math.min(size, b.length); i += 4) if (MP4.has(text(i))) return "video/mp4";
  return null;
}
