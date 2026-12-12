import { CHUNK_OVERLAP, CHUNK_TARGET } from "./types";

/**
 * Deterministic chunker: packs whole paragraphs (then sentences, then words, then characters) into chunks of at
 * most `target` UTF-16 units, and starts each chunk with a short word-aligned tail of the previous one.
 * Never returns an empty chunk and never splits a surrogate pair or a grapheme cluster.
 */
export type ChunkOptions = { target?: number; overlap?: number };
type Unit = { text: string; joiner: string };

const segmenter: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl ? new (Intl as unknown as { Segmenter: new (l?: string, o?: object) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter("und", { granularity: "grapheme" }) : null;

/** Splits a long run with no spaces into pieces of at most `target` units on grapheme boundaries. */
function hardSplit(word: string, target: number): string[] {
  const parts = segmenter ? Array.from(segmenter.segment(word), (s) => s.segment) : Array.from(word);
  const out: string[] = [];
  let cur = "";
  const push = (s: string) => { if (s) out.push(s); };
  for (const g of parts) {
    if (g.length > target) {   // a single cluster longer than the target (hostile input): fall back to code points
      push(cur); cur = "";
      let piece = "";
      for (const cp of Array.from(g)) {
        if (piece.length + cp.length > target) { push(piece); piece = ""; }
        piece += cp;
      }
      cur = piece;
      continue;
    }
    if (cur.length + g.length > target) { push(cur); cur = ""; }
    cur += g;
  }
  push(cur);
  return out;
}

function toUnits(text: string, target: number): Unit[] {
  const units: Unit[] = [];
  for (const raw of text.split(/\n\s*\n/)) {
    const para = raw.trim();
    if (!para) continue;
    if (para.length <= target) { units.push({ text: para, joiner: "\n\n" }); continue; }
    let first = true;
    for (const sent of para.split(/(?<=[.!?।॥])\s+|\n+/)) {
      const s = sent.trim();
      if (!s) continue;
      const lead = first ? "\n\n" : " ";
      first = false;
      if (s.length <= target) { units.push({ text: s, joiner: lead }); continue; }
      let firstWord = true;
      for (const w of s.split(/\s+/)) {
        if (!w) continue;
        const wl = firstWord ? lead : " ";
        firstWord = false;
        if (w.length <= target) { units.push({ text: w, joiner: wl }); continue; }
        hardSplit(w, target).forEach((p, i) => units.push({ text: p, joiner: i === 0 ? wl : "" }));
      }
    }
  }
  return units;
}

/** The last `overlap` units of `cur`, cut so it starts at a word boundary. Empty when there is no safe cut. */
function overlapTail(cur: string, overlap: number): string {
  if (overlap <= 0 || cur.length <= overlap) return "";
  const tail = cur.slice(cur.length - overlap);
  if (/\s/.test(cur[cur.length - overlap - 1])) return tail.trim();
  const ws = tail.search(/\s/);
  return ws === -1 ? "" : tail.slice(ws).trim();
}

export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const target = Math.max(20, Math.floor(opts.target ?? CHUNK_TARGET));
  const overlap = Math.max(0, Math.min(Math.floor(opts.overlap ?? CHUNK_OVERLAP), Math.floor(target / 2)));
  const out: string[] = [];
  let cur = "";
  for (const u of toUnits(text, target)) {
    if (!cur) { cur = u.text; continue; }
    const add = u.joiner + u.text;
    if (cur.length + add.length <= target) { cur += add; continue; }
    out.push(cur);
    const tail = overlapTail(cur, overlap);
    const withTail = tail ? tail + u.joiner + u.text : "";
    cur = withTail && withTail.length <= target ? withTail : u.text;
  }
  if (cur) out.push(cur);
  return out.map((c) => c.trim()).filter((c) => c.length > 0);
}
