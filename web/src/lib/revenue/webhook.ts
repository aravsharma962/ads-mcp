import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { EVENT_NAMES, type EventName } from "./types";

/**
 * ENTYLO webhook helpers. Authentication is a signature, not a session:
 *   secret    = HMAC-SHA256(ENTYLO_WEBHOOK_MASTER_KEY, `${client_id}:${secret_version}`)   (derived, never stored)
 *   signature = "sha256=" + hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))
 */
export const MAX_SKEW_SECONDS = 300;
export const MAX_BODY_BYTES = 32 * 1024;

export function deriveSecret(masterKey: string, clientId: string, version: number): string {
  return createHmac("sha256", masterKey).update(`${clientId}:${version}`).digest("hex");
}

export function signPayload(secret: string, timestamp: string, rawBody: string): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

const SIG_RE = /^sha256=[0-9a-f]{64}$/;

/** Constant-time comparison. Anything that is not exactly `sha256=` + 64 lowercase hex characters is false. */
export function verifySignature(secret: string, timestamp: string, rawBody: string, header: string | null | undefined): boolean {
  if (typeof header !== "string" || !SIG_RE.test(header)) return false;
  const want = Buffer.from(signPayload(secret, timestamp, rawBody).slice(7), "hex");
  const got = Buffer.from(header.slice(7), "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Unix seconds as plain digits, within 5 minutes of now either way. */
export function timestampOk(ts: string | null | undefined, nowMs: number): boolean {
  if (typeof ts !== "string" || !/^\d{1,12}$/.test(ts)) return false;
  return Math.abs(nowMs / 1000 - Number(ts)) <= MAX_SKEW_SECONDS;
}

const ALLOWED = ["dedup_key", "lead_ref", "campaign_id", "adset_id", "ad_id", "event_name", "event_time", "revenue", "currency", "consent", "meta_lead_id"] as const;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const DAY = 86_400_000;
/** Meta's own id for one instant form entry: 15 to 17 digits, sent as text (a JSON number this long loses digits). */
export const META_LEAD_ID_RE = /^[1-9]\d{14,16}$/;

/** A reference that is only digits (and separators) with phone-number length is refused: ids must be opaque. */
const looksLikePhone = (s: string) => {
  const digits = s.replace(/[-.:_]/g, "");
  return /^\d+$/.test(digits) && digits.length >= 10 && digits.length <= 15;
};

/** Something that reads like an email address: has an @, or ends in a common domain such as "john.doe:gmail.com". */
const looksLikeEmail = (s: string) => s.includes("@") || /[A-Za-z0-9-]+\.(com|net|org|in|co|io|edu|gov|info|biz|me|us|uk)$/i.test(s);

/** Ids that must stay opaque: dedup_key and lead_ref both end up in our database and reports. */
const opaque = (v: string) => !looksLikePhone(v) && !looksLikeEmail(v);

function schemaFor(nowMs: number) {
  return z.object({
    dedup_key: z.string().regex(KEY_RE).refine(opaque),
    lead_ref: z.string().regex(KEY_RE).refine(opaque).nullish(),
    campaign_id: z.string().regex(ID_RE).nullish(),
    adset_id: z.string().regex(ID_RE).nullish(),
    ad_id: z.string().regex(ID_RE).nullish(),
    event_name: z.enum(EVENT_NAMES),
    event_time: z.string().regex(TIME_RE).transform((s, ctx) => {
      const t = Date.parse(s);
      if (!Number.isFinite(t) || t > nowMs + DAY || t < nowMs - 730 * DAY) { ctx.addIssue({ code: "custom", message: "out of range" }); return z.NEVER; }
      return new Date(t).toISOString();
    }),
    revenue: z.number().min(0).max(1e9).nullish(),
    currency: z.string().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase()).nullish(),
    consent: z.boolean(),
    meta_lead_id: z.string().regex(META_LEAD_ID_RE).nullish(),
  }).superRefine((v, ctx) => {
    if (v.revenue != null && !v.currency) ctx.addIssue({ code: "custom", path: ["currency"], message: "currency is required with revenue" });
    if (v.revenue != null && v.event_name !== "sale") ctx.addIssue({ code: "custom", path: ["revenue"], message: "revenue is only accepted on a sale" });
  });
}

export type ParsedEvent = {
  dedup_key: string; lead_ref: string | null; campaign_id: string | null; adset_id: string | null; ad_id: string | null;
  event_name: EventName; event_time: string; revenue: number | null; currency: string | null; consent: boolean;
  meta_lead_id: string | null;
};
export type ParseResult = { ok: true; event: ParsedEvent } | { ok: false; fields: string[] };

const safeName = (k: string) => (k.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "invalid_field");

/** Allowlist only. Unknown fields fail the whole event; the result names fields, never values. */
export function parseEvent(body: unknown, nowMs: number): ParseResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, fields: ["body"] };
  const unknown = Object.keys(body).filter((k) => !(ALLOWED as readonly string[]).includes(k));
  if (unknown.length > 0) return { ok: false, fields: [...new Set(unknown.map(safeName))].slice(0, 10) };
  const r = schemaFor(nowMs).safeParse(body);
  if (!r.success) {
    const fields = [...new Set(r.error.issues.map((i) => (typeof i.path[0] === "string" ? i.path[0] : "body")))];
    return { ok: false, fields: fields.slice(0, 10) };
  }
  const v = r.data;
  return {
    ok: true,
    event: {
      dedup_key: v.dedup_key, lead_ref: v.lead_ref ?? null, campaign_id: v.campaign_id ?? null, adset_id: v.adset_id ?? null, ad_id: v.ad_id ?? null,
      event_name: v.event_name, event_time: v.event_time, revenue: v.revenue ?? null, currency: v.currency ?? null, consent: v.consent,
      meta_lead_id: v.meta_lead_id ?? null,
    },
  };
}
