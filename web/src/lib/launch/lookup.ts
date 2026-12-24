import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { ClientRow } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { listInText } from "./id-in-text";
import { Account, HttpsUrl, NOT_ENABLED, PageId, extractId, launchEnabled, plainError } from "./launch";
import { Interest, Place } from "./targeting";

type A = { ctx: { tenantId: string }; db: SupabaseClient };
type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
const WRONG_ACCOUNT = "That ad account is not connected to this client.";
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function ownsAccount(a: A, client: ClientRow, account: string): Promise<boolean> {
  const { data } = await a.db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta");
  return ((data ?? []) as { external_id: string }[]).some((r) => r.external_id === account);
}

// ---- Places and interests (read only: works while creating is switched off) ----

export const SearchQuery = z.object({
  kind: z.enum(["place", "interest"]), account: Account,
  q: z.string().transform((s) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim()).pipe(z.string().min(2).max(80)),
});
export type SearchItems = { kind: "place"; items: Place[] } | { kind: "interest"; items: (Interest & { people: number | null })[] };

const digits = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : undefined);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Rows Meta sent, checked one by one. A row we cannot read is left out. */
export function readPlaces(rows: unknown[]): Place[] {
  return rows.flatMap((r) => {
    const o = rec(r);
    const p = Place.safeParse({ type: o.type, key: digits(o.key), name: o.name, country_code: o.country_code, region: str(o.region), region_id: digits(o.region_id) });
    return p.success ? [p.data] : [];
  });
}
export function readInterests(rows: unknown[]): (Interest & { people: number | null })[] {
  return rows.flatMap((r) => {
    const o = rec(r);
    const p = Interest.safeParse({ id: digits(o.id), name: o.name });
    const n = o.audience_size_upper_bound;
    return p.success ? [{ ...p.data, people: typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null }] : [];
  });
}

export async function search(a: A, client: ClientRow, i: z.infer<typeof SearchQuery>): Promise<({ ok: true } & SearchItems) | Fail> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!(await ownsAccount(a, client, i.account))) return fail(404, WRONG_ACCOUNT);
  const call = i.kind === "place"
    ? { tool: "ads_search_geo_locations", arguments: { query: i.q, location_types: ["city", "region"], limit: 15 } }
    : { tool: "ads_search_interests", arguments: { query: i.q, limit: 15 } };
  let rows: unknown[] | null;
  try {
    rows = listInText((await callTool(a.ctx.tenantId, "meta_build", { external_id: i.account, ...call }))?.data);
  } catch (e) {
    if (/not enabled/i.test(text(e))) return fail(409, "Search is not switched on for this platform yet.");
    if (/do not have access/i.test(text(e))) return fail(409, "Connect this ad account again (Accounts tab), then search.");
    return fail(503, "Search is not available right now. Wait a minute and try again.");
  }
  if (!rows) return fail(502, "Meta's answer could not be read. Try again.");
  return i.kind === "place" ? { ok: true, kind: "place", items: readPlaces(rows) } : { ok: true, kind: "interest", items: readInterests(rows) };
}

// ---- Instant forms. Forms only: people's answers are never read here. ----

export const FormsQuery = z.object({ account: Account, page_id: PageId });
export type LeadFormItem = { id: string; name: string; leads: number | null; questions: string[] };

export function readForms(rows: unknown[]): LeadFormItem[] {
  return rows.flatMap((r) => {
    const o = rec(r);
    const id = digits(o.id), name = str(o.name);
    if (!id || !/^\d{5,30}$/.test(id) || !name || o.status !== "ACTIVE") return [];
    const questions = (Array.isArray(o.questions) ? o.questions : []).slice(0, 10).flatMap((q) => { const l = str(rec(q).label); return l ? [l.slice(0, 100)] : []; });
    return [{ id, name: name.slice(0, 200), leads: typeof o.leads_count === "number" ? o.leads_count : null, questions }];
  });
}

export async function listForms(a: A, client: ClientRow, i: z.infer<typeof FormsQuery>): Promise<{ ok: true; forms: LeadFormItem[] } | Fail> {
  if (!launchEnabled()) return fail(409, NOT_ENABLED);
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!(await ownsAccount(a, client, i.account))) return fail(404, WRONG_ACCOUNT);
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_get_lead_forms",
      arguments: { page_id: i.page_id, limit: 50, fields: ["id", "name", "status", "leads_count", "questions"] },
    });
    const rows = listInText(res?.data);
    return rows ? { ok: true, forms: readForms(rows) } : fail(502, "Meta's list of forms could not be read. Try again.");
  } catch (e) {
    const p = plainError(text(e));
    return p.status === 409 ? fail(409, p.body.error) : fail(p.status, "The forms of this Page could not be loaded. Check the Page ID, then try again.");
  }
}

export const FORM_FIELDS = ["FULL_NAME", "PHONE", "EMAIL", "CITY"] as const;
export const MAX_QUESTIONS = 5;
/** Meta does not allow lead forms to ask for these without its written permission. */
const NOT_ALLOWED = /(?<!\p{L})(?:aadha+r|pan\s*(?:card|no|number)|passport|voter\s*id|(?:bank|account|card|policy)\s*(?:number|no|details?)|cvv|otp|pass\s*(?:word|code)|religion|caste|sexual|political|medical\s+(?:history|condition|problem)s?|health\s+(?:condition|problem|issue)s?|disease|diagnos\w*|illness|medication|pregnan\w*|hiv|आधार|जाति|धर्म|बीमारी)(?!\p{L})/iu;
export const questionProblem = (q: string) => (NOT_ALLOWED.test(q) ? "Meta does not allow questions about health, religion, caste, ID numbers, bank details or passwords" : null);

const short = (min: number, max: number) => z.string().transform((s) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim()).pipe(z.string().min(min).max(max));
export const FormBody = z.object({
  account: Account, page_id: PageId, name: short(1, 100), privacy_url: HttpsUrl,
  fields: z.array(z.enum(FORM_FIELDS)).max(4).refine((f) => new Set(f).size === f.length, "a question is there twice")
    .refine((f) => f.includes("PHONE") || f.includes("EMAIL"), "ask for a phone number or an email, or you cannot reach the person"),
  custom_questions: z.array(short(3, 80).superRefine((q, ctx) => { const m = questionProblem(q); if (m) ctx.addIssue({ code: "custom", message: m }); })).max(4).default([]),
  thank_you: short(3, 200), website_url: HttpsUrl, higher_intent: z.boolean().default(false),
}).strict().refine((v) => v.fields.length + v.custom_questions.length <= MAX_QUESTIONS, `a form can have up to ${MAX_QUESTIONS} questions`);

export async function createForm(a: A, client: ClientRow, i: z.infer<typeof FormBody>): Promise<{ ok: true; id: string } | Fail> {
  if (!launchEnabled()) return fail(409, NOT_ENABLED);
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!(await ownsAccount(a, client, i.account))) return fail(404, WRONG_ACCOUNT);
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_create_lead_form",
      arguments: {
        page_id: i.page_id, name: i.name,
        questions: [...i.fields.map((type) => ({ type })), ...i.custom_questions.map((label, n) => ({ type: "CUSTOM", key: `question_${n + 1}`, label }))],
        privacy_policy_url: i.privacy_url, is_optimized_for_quality: i.higher_intent,
        thank_you_page: { title: "Thank you", body: i.thank_you, button_type: "VIEW_WEBSITE", button_text: "Visit website", website_url: i.website_url },
      },
    });
    const id = extractId(res?.data);
    // A form cannot be deleted, so never invite a blind second try.
    return id ? { ok: true, id } : fail(502, "Meta may have made the form, but no id came back. Load the list of forms before trying again.");
  } catch (e) {
    const p = plainError(text(e));
    return fail(p.status, p.body.error);
  }
}
