import { createHash } from "node:crypto";
import type { Fact } from "./types";

/** Turns text a person copied from a Meta Ad Library page into notes. Nothing is fetched. */
export const AD_FORMATS = ["image", "video", "carousel", "unknown"] as const;
export type AdFormat = (typeof AD_FORMATS)[number];
export type PastedAd = { library_id: string | null; advertiser: string; started_on: string | null; ad_text: string; format: AdFormat; dedupe_key: string };

export const MAX_PASTE = 100_000;
export const MAX_ADS_PER_PASTE = 50;
const MAX_TEXT = 3000;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ID_LINE = /^library id:?\s*(\d{5,30})\b/i;
const START = /started running on\s+(.{6,24})/i;
/** Lines the Ad Library adds around an ad. They are not part of the ad. */
const NOISE = /^(?:active|inactive|platforms?|sponsored|open drop-?down|see (?:ad|summary) details|see all|this ad has multiple versions|\d+ ads? use this creative and text|categor(?:y|ies)|eu transparency|low impression count|library id:?.*|started running on.*|total active time.*|\d{1,2}:\d{2}(?:\s*\/\s*\d{1,2}:\d{2})?|[\u200b\s·•|]*)$/i;

/** Phone numbers and email addresses are not needed to learn from an ad, so they are not kept. */
export function dropContacts(t: string): string {
  return t.replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, "[email removed]")
    .replace(/\+?(?<![\d,.])(?:\d[ ().-]{0,2}){9,14}\d(?!\d|,\d)/g, "[phone removed]");
}

/** "5 Dec 2026", "Dec 5, 2026", "5 December 2026". Numeric dates are ambiguous, so they are not guessed. */
export function parseAdDate(text: string): string | null {
  const m = /^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})/i.exec(text.trim());
  const n = m ? null : /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(text.trim());
  const [day, name, year] = m ? [m[1], m[2], m[3]] : n ? [n[2], n[1], n[3]] : [];
  const month = MONTHS.indexOf((name ?? "").slice(0, 3).toLowerCase());
  if (!day || month < 0) return null;
  const d = new Date(Date.UTC(Number(year), month, Number(day)));
  return d.getUTCMonth() === month && d.getUTCDate() === Number(day) && d.getUTCFullYear() >= 2004 ? d.toISOString().slice(0, 10) : null;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Same ad = same library id, or without one, the same advertiser and words. */
function keyOf(a: Omit<PastedAd, "dedupe_key">): string {
  return a.library_id ? `id:${a.library_id}` : `text:${createHash("sha256").update(`${norm(a.advertiser)}\n${norm(a.ad_text)}`).digest("hex")}`;
}

function parseBlock(lines: string[], format: AdFormat): PastedAd | null {
  const all = lines.join("\n");
  const library_id = lines.map((l) => ID_LINE.exec(l)?.[1]).find(Boolean) ?? null;
  const started = START.exec(all);
  const sponsored = lines.findIndex((l) => /^sponsored$/i.test(l));
  // The name stands on the line above "Sponsored".
  let nameAt = -1;
  for (let i = sponsored - 1; i >= 0; i--) if (!NOISE.test(lines[i])) { nameAt = i; break; }
  const advertiser = nameAt >= 0 ? lines[nameAt] : "";
  const ad_text = dropContacts(lines.slice(sponsored + 1).filter((l) => !NOISE.test(l)).join("\n")).slice(0, MAX_TEXT).trim();
  if (!ad_text && !library_id) return null;
  const seen: AdFormat = lines.some((l) => /^\d{1,2}:\d{2}\s*\/\s*\d{1,2}:\d{2}$/.test(l)) ? "video" : format;
  const ad = { library_id, advertiser: dropContacts(advertiser).slice(0, 200), started_on: started ? parseAdDate(started[1]) : null, ad_text, format: seen };
  return { ...ad, dedupe_key: keyOf(ad) };
}

/** Splits the paste at each "Library ID". Without any, a paste with "Sponsored" or a start date is read as one ad. */
export function parseAdLibrary(paste: string, format: AdFormat = "unknown"): { ads: PastedAd[]; repeated: number; cut: number } {
  const lines = paste.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\ufeff]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const starts = lines.flatMap((l, i) => (ID_LINE.test(l) ? [i] : []));
  const blocks = starts.length ? starts.map((s, i) => lines.slice(s, starts[i + 1] ?? lines.length))
    : lines.some((l) => /^sponsored$/i.test(l) || START.test(l)) ? [lines] : [];
  const seen = new Map<string, PastedAd>();
  let repeated = 0, cut = 0;
  for (const b of blocks) {
    const ad = parseBlock(b, format);
    if (!ad) continue;
    if (seen.has(ad.dedupe_key)) repeated++;
    else if (seen.size >= MAX_ADS_PER_PASTE) cut++;
    else seen.set(ad.dedupe_key, ad);
  }
  return { ads: [...seen.values()], repeated, cut };
}

export type AdRow = PastedAd & { id: string; competitor_id: string; created_at: string };
export type AdView = Pick<AdRow, "id" | "library_id" | "advertiser" | "started_on" | "ad_text" | "format" | "created_at">;
export type AdsResponse = { set_up: boolean; ads: AdView[]; ai_available: boolean };

const daysSince = (iso: string, now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000));

/**
 * Facts for the ideas step. `prompt` holds only things this app worked out itself: the advertiser's own words go to the AI
 * as untrusted page text (`text`), never as facts. `saved` is what a person sees next to the ideas.
 */
export function adFacts(ads: AdView[], now = new Date()): { prompt: Fact[]; saved: Fact[]; text: string } {
  const picked = ads.slice(0, 8);
  const info = (a: AdView) => [a.format === "unknown" ? "format not known" : a.format, a.started_on ? `first shown ${daysSince(a.started_on, now)} days ago` : "start date not known"].join(", ");
  return {
    prompt: picked.map((a, i) => ({ id: `ad_${i + 1}`, label: `Ad ${i + 1}`, value: `${info(a)}, ${a.ad_text.length} characters of text` })),
    saved: picked.map((a, i) => ({ id: `ad_${i + 1}`, label: `Ad ${i + 1} (${info(a)})`, value: a.ad_text.slice(0, 300) || "No text" })),
    text: picked.map((a, i) => `Ad ${i + 1}: ${a.ad_text.slice(0, 350)}`).join("\n\n"),
  };
}
