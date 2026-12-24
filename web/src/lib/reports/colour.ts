/** Report colour. It is used for text and lines on white, so a pale colour falls back to the standard blue. */
export const DEFAULT_ACCENT = "#0b5475";
const HEX = /^#[0-9a-f]{6}$/;

/** WCAG contrast ratio of a #rrggbb colour against white (1 to 21). */
export function contrastOnWhite(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** "#0B5475" and " #0b5475 " become "#0b5475"; anything that is not six hex digits is null. */
export function normHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return HEX.test(s) ? s : null;
}

export const readable = (hex: string) => contrastOnWhite(hex) >= 4.5;

export function safeAccent(v: unknown): string {
  const hex = normHex(v);
  return hex && readable(hex) ? hex : DEFAULT_ACCENT;
}
