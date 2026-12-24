/** Lays out and draws a simple ad picture on a canvas. The layout is plain arithmetic so it can be tested without a browser. */
export const FORMATS = {
  square: { label: "Square (1:1)", w: 1080, h: 1080 },
  portrait: { label: "Portrait (4:5)", w: 1080, h: 1350 },
  story: { label: "Story and Reel (9:16)", w: 1080, h: 1920 },
} as const;
export type Format = keyof typeof FORMATS;

/** Parts of a 9:16 picture that Instagram and Facebook cover with names and buttons, as shares of its size. */
export const STORY_SAFE = { top: 0.14, bottom: 0.35, side: 0.06 };

/** Page font for English, then the Hindi fonts that Android, Windows, Mac and iPhone come with. */
const FAMILY = '"Schibsted Grotesk", "Noto Sans Devanagari", "Nirmala UI", "Kohinoor Devanagari", "Devanagari Sangam MN", Mangal, system-ui, sans-serif';
export const fontOf = (size: number, weight: number) => `${weight} ${size}px ${FAMILY}`;

export type AdText = { headline: string; offer: string; brand: string };
export type Line = { text: string; x: number; y: number; font: string };
export type Layout = {
  w: number; h: number; picture: { x: number; y: number; w: number; h: number }; panel: { x: number; y: number; w: number; h: number };
  lines: Line[];
  /** Some words did not fit and were cut. */
  cut: boolean;
};
type Measure = (text: string, font: string) => number;

const graphemes = (t: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].map((s) => s.segment);

/** Breaks at spaces. A word wider than the line breaks between whole letters, so a Hindi matra never leaves its letter. */
export function wrap(text: string, max: number, width: (t: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (width(joined) <= max) { line = joined; continue; }
    if (line) lines.push(line);
    line = "";
    for (const g of width(word) <= max ? [word] : graphemes(word)) {
      if (line && width(line + g) > max) { lines.push(line); line = g; } else line += g;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fit(text: string, o: { max: number; lines: number; from: number; to: number; weight: number; measure: Measure }): { lines: string[]; size: number; cut: boolean } {
  if (!text.trim()) return { lines: [], size: 0, cut: false };
  for (let size = o.from; ; size = Math.max(o.to, size - 4)) {
    const width = (t: string) => o.measure(t, fontOf(size, o.weight));
    const lines = wrap(text, o.max, width);
    if (lines.length <= o.lines) return { lines, size, cut: false };
    if (size > o.to) continue;
    const kept = lines.slice(0, o.lines), last = graphemes(kept[o.lines - 1]);
    while (last.length && width(`${last.join("")}…`) > o.max) last.pop();
    kept[o.lines - 1] = `${last.join("").trimEnd()}…`;
    return { lines: kept, size, cut: true };
  }
}

const LEADING = 1.35;   // room for Hindi marks above and below the line

export function layoutAd(format: Format, text: AdText, measure: Measure): Layout {
  const { w, h } = FORMATS[format];
  const story = format === "story";
  const x = story ? Math.round(w * STORY_SAFE.side) : 0, bottom = story ? Math.round(h * (1 - STORY_SAFE.bottom)) : h;
  const pw = w - 2 * x, pad = 56, max = pw - 2 * pad;
  const parts = [
    { weight: 800, ...fit(text.headline, { max, lines: 3, from: 92, to: 48, weight: 800, measure }) },
    { weight: 600, ...fit(text.offer, { max, lines: 2, from: 52, to: 36, weight: 600, measure }) },
    { weight: 700, ...fit(text.brand, { max, lines: 1, from: 36, to: 28, weight: 700, measure }) },
  ].filter((p) => p.lines.length > 0);
  const gap = 20;
  const inner = parts.reduce((s, p) => s + p.lines.length * p.size * LEADING, 0) + gap * Math.max(0, parts.length - 1);
  const ph = parts.length ? Math.round(inner + 2 * 44) : 28;   // no words: just a thin bar in the brand colour
  const top = bottom - ph;
  const lines: Line[] = [];
  let y = top + 44;
  parts.forEach((p, i) => {
    if (i > 0) y += gap;
    for (const t of p.lines) { lines.push({ text: t, x: x + pad, y: Math.round(y + p.size * 1.02), font: fontOf(p.size, p.weight) }); y += p.size * LEADING; }
  });
  return {
    w, h, picture: story ? { x: 0, y: 0, w, h } : { x: 0, y: 0, w, h: top }, panel: { x, y: top, w: pw, h: ph }, lines, cut: parts.some((p) => p.cut),
  };
}

/** The middle part of the picture that fills the area without stretching. */
export function cover(iw: number, ih: number, w: number, h: number): { sx: number; sy: number; sw: number; sh: number } {
  const scale = Math.max(w / iw, h / ih), sw = w / scale, sh = h / scale;
  return { sx: (iw - sw) / 2, sy: (ih - sh) / 2, sw, sh };
}

export const isHex = (c: string) => /^#[0-9a-f]{6}$/i.test(c);
const channel = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** White or near-black, whichever reads better on the brand colour. */
export function textOn(hex: string): string {
  const l = luminance(hex), dark = luminance("#152631");
  return 1.05 / (l + 0.05) >= (l + 0.05) / (dark + 0.05) ? "#ffffff" : "#152631";
}

export type Picture = { image: CanvasImageSource; width: number; height: number };

/** Draws the finished ad. Guides are never drawn here, so they cannot end up in the file. */
export function drawAd(ctx: CanvasRenderingContext2D, format: Format, picture: Picture, text: AdText, color: string): Layout {
  const measure: Measure = (t, font) => { ctx.font = font; return ctx.measureText(t).width; };
  const l = layoutAd(format, text, measure);
  const c = cover(picture.width, picture.height, l.picture.w, l.picture.h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, l.w, l.h);
  ctx.drawImage(picture.image, c.sx, c.sy, c.sw, c.sh, l.picture.x, l.picture.y, l.picture.w, l.picture.h);
  ctx.fillStyle = color;
  ctx.fillRect(l.panel.x, l.panel.y, l.panel.w, l.panel.h);
  ctx.fillStyle = textOn(color);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const line of l.lines) { ctx.font = line.font; ctx.fillText(line.text, line.x, line.y); }
  return l;
}
