import { describe, it, expect, vi } from "vitest";
import { cover, drawAd, FORMATS, layoutAd, STORY_SAFE, textOn, wrap, type Format } from "./compose";

const size = (font: string) => Number(/(\d+)px/.exec(font)![1]);
const measure = (t: string, font: string) => [...t].length * size(font) * 0.55;
const long = { headline: "Apni dukaan ka naya board sirf do din mein lagwayein", offer: "Free design visit this week in Pune", brand: "Bright Signs" };

describe("layoutAd", () => {
  it.each(Object.keys(FORMATS) as Format[])("%s: every line stays inside the panel and the picture", (f) => {
    const l = layoutAd(f, long, measure);
    expect(l.cut).toBe(false);
    for (const line of l.lines) {
      expect(line.x + measure(line.text, line.font)).toBeLessThanOrEqual(l.panel.x + l.panel.w);
      expect(line.y - size(line.font)).toBeGreaterThanOrEqual(l.panel.y);
      expect(line.y + size(line.font) * 0.3).toBeLessThanOrEqual(l.panel.y + l.panel.h);
    }
    expect(l.panel.y + l.panel.h).toBeLessThanOrEqual(l.h);
  });
  it("9:16 keeps the words inside the safe area; the others do not cover the picture", () => {
    const s = layoutAd("story", { headline: "x ".repeat(40), offer: "y ".repeat(40), brand: "z" }, measure);
    expect(s.panel.y).toBeGreaterThanOrEqual(1920 * STORY_SAFE.top);
    expect(s.panel.y + s.panel.h).toBeLessThanOrEqual(1920 * (1 - STORY_SAFE.bottom));
    expect(s.panel.x).toBeGreaterThanOrEqual(Math.floor(1080 * STORY_SAFE.side));
    const q = layoutAd("square", long, measure);
    expect(q.picture.h).toBe(q.panel.y);
  });
  it("shrinks before it cuts, and says when it cut", () => {
    expect(size(layoutAd("square", { ...long, headline: "Short" }, measure).lines[0].font)).toBe(92);
    const l = layoutAd("square", { headline: "word ".repeat(60), offer: "", brand: "" }, measure);
    expect(l.cut).toBe(true);
    expect(l.lines).toHaveLength(3);
    expect(l.lines[2].text.endsWith("…")).toBe(true);
  });
  it("no words leaves a thin colour bar", () => {
    const l = layoutAd("portrait", { headline: " ", offer: "", brand: "" }, measure);
    expect(l.lines).toEqual([]);
    expect(l.panel.h).toBe(28);
  });
});

describe("wrap", () => {
  it("keeps Hindi letters and their marks together", () => {
    const word = "किफ़ायती";
    const parts = wrap(word, 3, (t) => [...new Intl.Segmenter("hi", { granularity: "grapheme" }).segment(t)].length);
    expect(parts.join("")).toBe(word);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p).not.toMatch(/^\p{M}/u);
  });
});

describe("colour and crop", () => {
  it("picks readable text", () => {
    expect(textOn("#000000")).toBe("#ffffff");
    expect(textOn("#0b5475")).toBe("#ffffff");
    expect(textOn("#f5e04a")).toBe("#152631");
    expect(textOn("#ffffff")).toBe("#152631");
  });
  it("fills without stretching", () => {
    const c = cover(2000, 1000, 1080, 1080);
    expect(c.sw / c.sh).toBeCloseTo(1);
    expect(c.sx).toBeCloseTo(500);
    expect(c.sy).toBeCloseTo(0);
  });
  it("draws picture, bar, then words", () => {
    const calls: string[] = [];
    const ctx = { measureText: (t: string) => ({ width: t.length * 20 }), fillRect: () => calls.push("rect"), drawImage: () => calls.push("image"), fillText: (t: string) => calls.push(t) } as unknown as CanvasRenderingContext2D;
    drawAd(ctx, "square", { image: {} as CanvasImageSource, width: 100, height: 100 }, { headline: "Hello", offer: "", brand: "" }, "#0b5475");
    expect(calls).toEqual(["rect", "image", "rect", "Hello"]);
    vi.restoreAllMocks();
  });
});
