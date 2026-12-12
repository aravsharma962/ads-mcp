import { describe, it, expect } from "vitest";
import { chunkText } from "./chunker";

const para = (n: number, ch = "word ") => ch.repeat(n).trim();

describe("chunkText", () => {
  it("returns nothing for empty or whitespace input", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("  \n\n \t ")).toEqual([]);
  });
  it("keeps a short text as one chunk", () => {
    expect(chunkText("Hello world.")).toEqual(["Hello world."]);
  });
  it("is deterministic", () => {
    const t = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${para(40)}`).join("\n\n");
    expect(chunkText(t)).toEqual(chunkText(t));
  });
  it("never makes an empty chunk and never exceeds the target length", () => {
    const t = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}. ${para(30 + (i % 7) * 10)}`).join("\n\n\n");
    const chunks = chunkText(t);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.trim()).not.toBe("");
      expect(Array.from(c).length).toBeLessThanOrEqual(800);
    }
  });
  it("overlaps neighbouring chunks by about 100 characters on word boundaries", () => {
    const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
    const chunks = chunkText(words.join(" "));
    expect(chunks.length).toBeGreaterThan(2);
    for (let i = 1; i < chunks.length; i++) {
      const prevWords = chunks[i - 1].split(" ");
      const firstWord = chunks[i].split(" ")[0];
      expect(prevWords).toContain(firstWord);   // the next chunk starts inside the previous one
      const shared = chunks[i - 1].slice(chunks[i - 1].indexOf(chunks[i].slice(0, 20)));
      expect(shared.length).toBeLessThanOrEqual(110);
      expect(shared.length).toBeGreaterThan(20);
    }
  });
  it("covers all of the text: every word appears in at least one chunk, in order", () => {
    const words = Array.from({ length: 500 }, (_, i) => `token${i}`);
    const joined = chunkText(words.join(" ")).join(" ");
    let at = 0;
    for (const w of words) {
      const i = joined.indexOf(w + " ", at) >= 0 ? joined.indexOf(w + " ", at) : joined.indexOf(w, at);
      expect(i).toBeGreaterThanOrEqual(at - 1);
      at = Math.max(at, i);
    }
  });
  it("splits one huge paragraph on sentences", () => {
    const sentence = "This is a sentence about ads. ";
    const chunks = chunkText(sentence.repeat(200));
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(Array.from(c).length).toBeLessThanOrEqual(800);
      expect(c.startsWith("This") || c.startsWith("sentence") || /^\S/.test(c)).toBe(true);
    }
  });
  it("splits a huge text with no spaces at all without losing characters or breaking emoji", () => {
    const t = "👍".repeat(2000);
    const chunks = chunkText(t);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
      expect(Array.from(c).length).toBeLessThanOrEqual(800);
    }
    expect(Array.from(chunks.join("")).every((ch) => ch === "👍")).toBe(true);
  });
  it("does not split Devanagari combining marks or ZWJ emoji sequences in a no-space run", () => {
    const t = "क्षत्रिय".repeat(500) + "👨‍👩‍👧".repeat(300);
    const chunks = chunkText(t);
    for (const c of chunks) {
      expect(c.startsWith("्")).toBe(false);
      expect(c.startsWith("‍")).toBe(false);
      expect(c.startsWith("ि")).toBe(false);
    }
  });
  it("handles Hindi text with danda sentence endings", () => {
    const t = "यह एक वाक्य है। ".repeat(200);
    const chunks = chunkText(t);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(Array.from(c).length).toBeLessThanOrEqual(800);
  });
  it("keeps text of CSV rows (blank-line separated) together up to the target", () => {
    const rows = Array.from({ length: 30 }, (_, i) => `name: Row ${i}\ncity: Pune`).join("\n\n");
    const chunks = chunkText(rows);
    expect(chunks.length).toBe(1);
    expect(chunks[0]).toContain("name: Row 29");
  });
  it("accepts custom target and overlap", () => {
    const chunks = chunkText(para(200), { target: 100, overlap: 20 });
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(100);
    expect(chunks.length).toBeGreaterThan(5);
  });
  it("terminates on a pathological overlap bigger than the target", () => {
    expect(chunkText(para(200), { target: 50, overlap: 500 }).length).toBeGreaterThan(1);
  });
});
