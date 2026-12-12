import { createHash } from "node:crypto";
import { MAX_TITLE } from "./types";

/** Text clean-up for everything the Brain ingests. Pure, linear time, no dependencies. */

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​⁠﻿]/g;   // keeps \n and \t, and keeps ZWJ/ZWNJ because Hindi and emoji need them

/** NFC form, \n newlines, no control characters, single spaces, at most one blank line between paragraphs. */
export function normalizeText(input: string): string {
  const s = input.replace(/\r\n?/g, "\n").normalize("NFC").replace(CONTROL, "").replace(/ /g, " ");
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const contentHash = (normalized: string): string => createHash("sha256").update(normalized, "utf8").digest("hex");

export function deriveTitle(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return "Untitled";
  const cut = Array.from(line).slice(0, MAX_TITLE).join("").replace(/‍+$/u, "");
  return cut || "Untitled";
}

// ---------------------------------------------------------------- HTML

const SKIP_BLOCKS = new Set(["script", "style", "nav", "iframe", "noscript", "svg", "template", "object", "embed"]);
const BLOCK_TAGS = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "li", "ul", "ol", "dl", "dt", "dd", "tr", "table",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "form", "figure", "figcaption", "hr", "address", "fieldset", "details", "summary"]);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", laquo: "«", raquo: "»", euro: "€", pound: "£", yen: "¥", times: "×", deg: "°",
  eacute: "é", egrave: "è", agrave: "à", aacute: "á", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,8}|#[0-9]{1,8}|[a-z][a-z0-9]{1,10});/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    const v = ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));   // same length as the input, unlike toLowerCase()

export type HtmlText = { text: string; title: string | null; canonical: string | null };

/** Finds the end of a tag starting at `start`, skipping quoted attribute values. -1 when it never closes. */
function tagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < html.length; i++) {
    const c = html[i];
    if (quote) { if (c === quote) quote = null; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

/** Visible text of an HTML page, with title and canonical link. One pass, so hostile input stays linear. */
export function htmlToText(html: string): HtmlText {
  const lower = asciiLower(html);
  const n = html.length;
  const out: string[] = [];
  let title: string | null = null;
  let canonical: string | null = null;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) { out.push(html.slice(i)); break; }
    out.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const next = html[lt + 1] ?? "";
    const isTag = /[a-zA-Z]/.test(next) || (next === "/" && /[a-zA-Z]/.test(html[lt + 2] ?? "")) || next === "!" || next === "?";
    if (!isTag) { out.push("<"); i = lt + 1; continue; }
    const end = tagEnd(html, lt);
    if (end === -1) break;   // a tag that never closes: drop the rest
    const m = /^<(\/?)([a-z][a-z0-9:-]*)/.exec(lower.slice(lt, Math.min(end + 1, lt + 40)));
    const closing = m?.[1] === "/";
    const name = m?.[2] ?? "";
    i = end + 1;
    if (!m || closing) { if (closing && BLOCK_TAGS.has(name)) out.push("\n\n"); continue; }
    if (SKIP_BLOCKS.has(name) || name === "title") {
      const close = lower.indexOf(`</${name}`, i);
      const inner = close === -1 ? html.slice(i) : html.slice(i, close);
      if (name === "title" && title === null) title = normalizeText(decodeEntities(inner)).replace(/\s+/g, " ") || null;
      if (close === -1) break;
      const gt = html.indexOf(">", close);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    if (name === "link") {
      const tag = html.slice(lt, end + 1);
      if (/\brel\s*=\s*["']?canonical\b/i.test(tag)) {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        const raw = href ? decodeEntities(href[1] ?? href[2] ?? href[3] ?? "").trim() : "";
        try {
          const u = new URL(raw);
          if (canonical === null && (u.protocol === "http:" || u.protocol === "https:")) canonical = u.toString().length < 2000 ? raw : null;
        } catch { /* not a usable url */ }
      }
      continue;
    }
    if (name === "br") out.push("\n");
    else if (BLOCK_TAGS.has(name)) out.push("\n\n");
  }
  return { text: normalizeText(decodeEntities(out.join(""))), title, canonical };
}

// ---------------------------------------------------------------- CSV

function detectDelimiter(s: string): string {
  let quoted = false;
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in counts) counts[c]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ",";
}

function parseCsv(input: string): string[][] {
  const s = input.replace(/^﻿/, "");
  const delim = detectDelimiter(s);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let cellStarted = false;
  const endCell = () => { row.push(cell); cell = ""; cellStarted = false; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && !cellStarted) { inQuotes = true; cellStarted = true; }
    else if (c === delim) endCell();
    else if (c === "\n") endRow();
    else if (c === "\r") { if (s[i + 1] === "\n") i++; endRow(); }
    else { cell += c; cellStarted = true; }
  }
  if (cell !== "" || cellStarted || row.length > 0) endRow();
  return rows;
}

/** Each data row becomes "column: value" lines; rows are separated by a blank line. */
export function csvToText(csv: string): string {
  const rows = parseCsv(csv).filter((r) => r.some((c) => c.trim() !== ""));
  if (rows.length < 2) return "";
  const header = rows[0].map((h, i) => h.trim() || `column_${i + 1}`);
  const blocks: string[] = [];
  for (const r of rows.slice(1)) {
    const lines: string[] = [];
    r.forEach((v, i) => {
      const val = v.trim();
      if (val) lines.push(`${header[i] ?? `column_${i + 1}`}: ${val}`);
    });
    if (lines.length) blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}
