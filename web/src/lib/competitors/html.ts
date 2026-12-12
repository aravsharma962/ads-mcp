/**
 * Tiny, dependency-free HTML reader for competitor pages. It is a tokenizer, not a browser:
 * it only needs titles, headings, button text, form counts and the text a visitor would see.
 * It never runs scripts, never loads anything, and every loop is linear in the page size.
 */
export type ParsedPage = {
  title: string; metaDescription: string; viewport: boolean;
  h1: string[]; h2: string[]; ctas: string[];
  forms: number; fields: number; telLinks: number; whatsappLinks: number;
  text: string;
};

const MAX_TEXT = 200_000, MAX_TAG = 5000, MAX_ITEM = 160;
const CAPS = { h1: 5, h2: 10, ctas: 12 };
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const SKIP = new Set(["script", "style", "noscript", "template", "svg", "iframe", "object", "textarea", "select"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|em|rem|%|pt)?\s*(?:;|$)|opacity\s*:\s*0(?:\.0*)?\s*(?:;|$)|(?:left|top|text-indent)\s*:\s*-\d{3,}/i;
const CTA_WORDS = /\b(get|book|buy|shop|start|sign\s?up|register|call|download|try|contact|enquire|inquire|apply|schedule|request|claim|order|subscribe|join|learn more|talk|demo|quote|reserve|whatsapp)\b/i;
const BUTTONISH = /\b(btn|button|cta)\b/i;

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const squash = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();
const clip = (s: string) => (s.length > MAX_ITEM ? s.slice(0, MAX_ITEM).trimEnd() : s);

function tagEnd(html: string, from: number): number {
  let quote = "";
  const stop = Math.min(html.length, from + MAX_TAG);
  for (let i = from; i < stop; i++) {
    const c = html[i];
    if (quote) { if (c === quote) quote = ""; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

type Frame = { name: string; hidden: boolean; skip: boolean };
type Capture = { name: "h1" | "h2" | "a" | "button"; idx: number; buf: string[]; cls: string };

export function parseHtml(html: string): ParsedPage {
  const out: ParsedPage = { title: "", metaDescription: "", viewport: false, h1: [], h2: [], ctas: [], forms: 0, fields: 0, telLinks: 0, whatsappLinks: 0, text: "" };
  const lower = html.toLowerCase();
  const stack: Frame[] = [];
  const captures: Capture[] = [];
  const parts: string[] = [];
  let textLen = 0, hiddenDepth = 0, skipDepth = 0, formDepth = 0;

  const addText = (raw: string) => {
    if (hiddenDepth > 0 || skipDepth > 0) return;
    const t = squash(raw);
    if (!t) return;
    for (const c of captures) c.buf.push(t);
    if (textLen < MAX_TEXT) { const piece = t.slice(0, MAX_TEXT - textLen); parts.push(piece); textLen += piece.length + 1; }
  };
  const pushCta = (t: string) => { const v = clip(t); if (v && out.ctas.length < CAPS.ctas && !out.ctas.includes(v)) out.ctas.push(v); };
  const finish = (c: Capture) => {
    const t = clip(c.buf.join(" ").replace(/\s+/g, " ").trim());
    if (!t) return;
    if (c.name === "h1") { if (out.h1.length < CAPS.h1) out.h1.push(t); }
    else if (c.name === "h2") { if (out.h2.length < CAPS.h2) out.h2.push(t); }
    else if (c.name === "button") { if (t.length <= 40) pushCta(t); }
    else if (t.length >= 2 && t.length <= 40 && (CTA_WORDS.test(t) || BUTTONISH.test(c.cls))) pushCta(t);
  };
  const popTo = (target: number) => {
    while (stack.length > target) {
      const f = stack.pop()!;
      if (f.hidden) hiddenDepth--;
      if (f.skip) skipDepth--;
      if (f.name === "form") formDepth--;
      for (let i = captures.length - 1; i >= 0; i--) if (captures[i].idx === stack.length) finish(captures.splice(i, 1)[0]);
    }
  };

  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { addText(html.slice(i)); break; }
    if (lt > i) addText(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) { const e = html.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
    const next = html[lt + 1];
    if (next === "!" || next === "?") { const e = html.indexOf(">", lt); i = e < 0 ? n : e + 1; continue; }
    const closing = next === "/";
    const nameStart = lt + (closing ? 2 : 1);
    const nm = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(nameStart, nameStart + 40));
    if (!nm) { addText("<"); i = lt + 1; continue; }
    const end = tagEnd(html, nameStart + nm[0].length);
    if (end < 0) { addText("<"); i = lt + 1; continue; }
    const name = nm[0].toLowerCase();
    i = end + 1;
    if (closing) {
      for (let k = stack.length - 1; k >= 0; k--) if (stack[k].name === name) { popTo(k); break; }
      continue;
    }
    const attrText = html.slice(nameStart + nm[0].length, end);
    const selfClose = attrText.trimEnd().endsWith("/");
    const a = attrsOf(attrText);
    const hidden = "hidden" in a || a["aria-hidden"] === "true" || HIDDEN_STYLE.test(a.style ?? "");
    const vis = hiddenDepth === 0 && skipDepth === 0 && !hidden;

    if (name === "meta") {
      const key = (a.name ?? "").toLowerCase();
      if (key === "description" && !out.metaDescription) out.metaDescription = clip(squash(a.content ?? ""));
      if (key === "viewport" && /width\s*=\s*device-width/i.test(a.content ?? "")) out.viewport = true;
      continue;
    }
    if (name === "title") {
      const close = lower.indexOf("</title", i);
      const stop = close < 0 ? n : close;
      if (!out.title) out.title = clip(squash(html.slice(i, Math.min(stop, i + 2000))));
      i = close < 0 ? n : close;
      continue;
    }
    if (RAW.has(name)) {
      // Contents are code or form data, never visible text. A textarea is still a form field.
      if (name === "textarea" && vis && formDepth > 0) out.fields++;
      const close = lower.indexOf(`</${name}`, i);
      i = close < 0 ? n : close;
      continue;
    }
    if (name === "a" && vis) {
      const href = (a.href ?? "").trim().toLowerCase();
      if (href.startsWith("tel:")) out.telLinks++;
      if (href.startsWith("whatsapp:") || /(^|\/\/)(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\b/.test(href)) out.whatsappLinks++;
    }
    if (name === "input" && vis) {
      const type = (a.type ?? "text").toLowerCase();
      if (type === "submit" || type === "button") { if (a.value) pushCta(squash(a.value)); }
      else if (formDepth > 0 && type !== "hidden" && type !== "image" && type !== "reset") out.fields++;
    }
    if (name === "select" && vis && formDepth > 0) out.fields++;
    if (name === "form" && vis) out.forms++;
    if (VOID.has(name) || selfClose) continue;

    stack.push({ name, hidden, skip: SKIP.has(name) });
    if (hidden) hiddenDepth++;
    if (SKIP.has(name)) skipDepth++;
    if (name === "form") formDepth++;
    if (vis && (name === "h1" || name === "h2" || name === "a" || name === "button")) captures.push({ name, idx: stack.length - 1, buf: [], cls: a.class ?? "" });
  }
  popTo(0);
  for (const c of captures.splice(0)) finish(c);
  out.text = parts.join(" ").slice(0, MAX_TEXT);
  return out;
}
