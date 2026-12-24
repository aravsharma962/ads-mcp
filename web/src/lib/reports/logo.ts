/** Logo checks. The type comes from the bytes, never from the file name or what the sender claims. No SVG: it can carry scripts. */
export const MAX_LOGO_BYTES = 200 * 1024;
export const LOGO_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type LogoMime = (typeof LOGO_MIMES)[number];

export function sniffImage(b: Buffer): LogoMime | null {
  if (b.length < 16) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString("latin1", 12, 16) === "IHDR") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export type LogoResult = { ok: true; mime: LogoMime; base64: string } | { ok: false; error: string };

export function checkLogo(bytes: Buffer): LogoResult {
  if (bytes.length > MAX_LOGO_BYTES) return { ok: false, error: "The logo is larger than 200 KB. Save a smaller version and try again." };
  const mime = sniffImage(bytes);
  if (!mime) return { ok: false, error: "The logo must be a PNG, JPEG or WebP image." };
  return { ok: true, mime, base64: bytes.toString("base64") };
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
export function decodeLogo(data: string): LogoResult {
  if (data.length > Math.ceil(MAX_LOGO_BYTES / 3) * 4) return { ok: false, error: "The logo is larger than 200 KB. Save a smaller version and try again." };
  if (data.length % 4 !== 0 || !BASE64.test(data)) return { ok: false, error: "The logo file could not be read. Choose it again." };
  return checkLogo(Buffer.from(data, "base64"));
}
