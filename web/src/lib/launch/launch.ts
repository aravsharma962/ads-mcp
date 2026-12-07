import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { normAccount } from "@/lib/accounts";
import { callTool } from "@/lib/hub";

export const NOT_ENABLED = "Creating campaigns in Meta is not enabled on this platform yet.";
const GENERIC = "Meta did not accept this. Nothing was created. Check the details and try again.";

/** Currencies where Meta's minor unit is 1/100. Others are refused until their offset is confirmed. */
const CENTS = new Set(["INR", "USD", "EUR", "GBP", "AED", "AUD", "CAD", "SGD"]);
export const launchEnabled = () => process.env.META_WRITES_ENABLED === "1";

const Account = z.string().trim().min(1).max(64).transform((v, ctx) => {
  const n = normAccount(v);
  if (!n) { ctx.addIssue({ code: "custom", message: "invalid account" }); return z.NEVER; }
  return n;
});
const Name = z.string().trim().min(1).max(200);

export const CTAS = ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "ORDER_NOW"] as const;

/** https only, no credentials, no local or private hosts (the builder fetches the image URL server side). */
export function safeHttpsUrl(v: string): boolean {
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;
  return true;
}
const HttpsUrl = z.string().trim().max(2000).refine(safeHttpsUrl, { message: "must be a public https link" });

export const OBJECTIVES = ["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_LEADS"] as const;
type Objective = (typeof OBJECTIVES)[number];
/** Conversion event Meta optimises for, per objective (Meta ODAX table: Sales -> Purchase, Leads -> Lead, website destination). */
const EVENT: Record<Objective, string | null> = { OUTCOME_TRAFFIC: null, OUTCOME_SALES: "PURCHASE", OUTCOME_LEADS: "LEAD" };
const Objective = z.enum(OBJECTIVES).default("OUTCOME_TRAFFIC");
const PixelId = z.string().trim().regex(/^\d{5,30}$/, "pixel id must be numbers only").optional();
const needsPixel = (v: { objective: Objective; pixel_id?: string }) => EVENT[v.objective] === null || !!v.pixel_id;
const pixelMsg = { message: "A pixel id is required for Sales and Leads", path: ["pixel_id"] };

export const LaunchBody = z.discriminatedUnion("step", [
  z.object({ step: z.literal("campaign"), account: Account, name: Name, daily_budget: z.number().positive().max(1_000_000), objective: Objective, pixel_id: PixelId }).refine(needsPixel, pixelMsg),
  z.object({
    step: z.literal("adset"), account: Account, campaign_id: z.string().regex(/^\d{5,30}$/), name: Name, objective: Objective, pixel_id: PixelId,
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(20),
    age_min: z.number().int().min(18).max(65), age_max: z.number().int().min(18).max(65),
    gender: z.enum(["all", "male", "female"]),
  }).refine((v) => v.age_max >= v.age_min, { message: "age_max must be at least age_min", path: ["age_max"] }).refine(needsPixel, pixelMsg),
  z.object({
    step: z.literal("ad"), account: Account, ad_set_id: z.string().regex(/^\d{5,30}$/), name: Name,
    page_id: z.string().regex(/^\d{5,30}$/), image_url: HttpsUrl, link_url: HttpsUrl,
    message: z.string().trim().min(1).max(500), headline: z.string().trim().min(1).max(100),
    call_to_action_type: z.enum(CTAS),
  }),
]);
export type LaunchInput = z.infer<typeof LaunchBody>;
export type LaunchResult = { status: number; body: { ok: true; id: string; step: string; creative_id?: string } | { error: string } };
const fail = (status: number, error: string): LaunchResult => ({ status, body: { error } });

/** Hub tool names and errors are not for customers; map them to plain messages. */
function plainError(m: string): LaunchResult {
  if (/not enabled/i.test(m)) return fail(409, NOT_ENABLED);
  if (/budget cap is not configured/i.test(m)) return fail(409, "A budget cap is not set up on this platform yet, so campaigns cannot be created.");
  if (/daily_budget must be between/i.test(m)) return fail(400, "That daily budget is above the platform's safety limit.");
  if (/unreachable|rejected the platform key|not configured/i.test(m)) return fail(503, "The campaign builder is not reachable right now. Wait a minute and try again.");
  return fail(502, GENERIC);
}

/** The id Meta returned, from whatever shape the builder answered with. */
export function extractId(data: unknown): string | null {
  if (typeof data === "number") return Number.isSafeInteger(data) && /^\d{5,30}$/.test(String(data)) ? String(data) : null;
  if (typeof data === "string") { try { return extractId(JSON.parse(data)); } catch { return /^\d{5,30}$/.test(data.trim()) ? data.trim() : null; } }
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["id", "campaign_id", "adset_id", "ad_set_id"]) if (typeof o[k] === "string" || typeof o[k] === "number") return String(o[k]);
    for (const v of Object.values(o)) { const r = typeof v === "object" ? extractId(v) : null; if (r) return r; }
  }
  return null;
}

export async function launch(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow, input: LaunchInput): Promise<LaunchResult> {
  if (!launchEnabled()) return fail(409, NOT_ENABLED);
  const { data } = await a.db.from("client_accounts").select("external_id").eq("client_id", client.id);
  const mine = ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
  if (!mine.includes(input.account)) return fail(404, "That ad account is not connected to this client.");

  if (input.step === "ad") return launchAd(a, input);
  let tool: string;
  let args: Record<string, unknown>;
  if (input.step === "campaign") {
    if (!CENTS.has((client.currency ?? "").toUpperCase())) return fail(409, `Budgets in ${client.currency || "this currency"} are not supported yet.`);
    tool = "ads_create_campaign";
    args = {
      name: input.name, objective: input.objective, status: "PAUSED", special_ad_categories: ["NONE"],
      daily_budget: Math.round(input.daily_budget * 100),
    };
  } else {
    tool = "ads_create_ad_set";
    const event = EVENT[input.objective];
    args = {
      campaign_id: input.campaign_id, name: input.name, status: "PAUSED",
      destination_type: "WEBSITE", billing_event: "IMPRESSIONS",
      ...(event
        ? { optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { pixel_id: input.pixel_id, custom_event_type: event } }
        : { optimization_goal: "LINK_CLICKS" }),
      targeting: {
        geo_locations: { countries: input.countries }, age_min: input.age_min, age_max: input.age_max,
        ...(input.gender === "all" ? {} : { genders: [input.gender === "male" ? 1 : 2] }),
        targeting_automation: { advantage_audience: 0 },
      },
    };
  }
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", { external_id: input.account, tool, arguments: args });
    const id = extractId(res?.data);
    if (!id) return fail(502, "Meta may have created it, but no id came back. Check Ads Manager before trying again.");
    return { status: 201, body: { ok: true, id, step: input.step } };
  } catch (e) {
    return plainError(e instanceof Error ? e.message : String(e));
  }
}

/** Two calls: creative, then the PAUSED ad. If the ad fails the creative id is shown so nothing is lost silently. */
async function launchAd(a: { ctx: { tenantId: string } }, i: Extract<LaunchInput, { step: "ad" }>): Promise<LaunchResult> {
  let creativeId: string | null = null;
  try {
    const c = await callTool(a.ctx.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_create_ad_creative",
      arguments: {
        name: i.name, page_id: i.page_id, image_url: i.image_url, link_url: i.link_url,
        message: i.message, headline: i.headline, call_to_action_type: i.call_to_action_type,
      },
    });
    creativeId = extractId(c?.data);
    if (!creativeId) return fail(502, "Meta may have created the creative, but no id came back. Check Ads Manager before trying again.");
    const r = await callTool(a.ctx.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_create_ad",
      arguments: { name: i.name, ad_set_id: i.ad_set_id, creative_id: creativeId, status: "PAUSED" },
    });
    const id = extractId(r?.data);
    if (!id) return fail(502, `The creative was made (ID ${creativeId}) but no ad id came back. Check Ads Manager before trying again.`);
    return { status: 201, body: { ok: true, id, step: "ad", creative_id: creativeId } };
  } catch (e) {
    const p = plainError(e instanceof Error ? e.message : String(e));
    if (creativeId && "error" in p.body) return fail(p.status, `${p.body.error} The creative was made (ID ${creativeId}); no ad was created.`);
    return p;
  }
}
