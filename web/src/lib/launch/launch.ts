import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { normAccount } from "@/lib/accounts";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { getLatestProfile } from "@/lib/profile/store";
import { idInText } from "./id-in-text";
import { HOUSING_REFUSED, clientTexts, housingCountries, looksLikeProperty } from "./property";
import { createServiceClient } from "@/lib/supabase/service";
import { readyForAd } from "@/lib/video/for-ad";
import { CountryCode, Interest, MAX_INTERESTS, MAX_PLACES, Place, buildTargeting, placesProblem, reachOf } from "./targeting";

export const NOT_ENABLED = "Creating campaigns in Meta is not enabled on this platform yet.";
const GENERIC = "Meta did not accept this. Nothing was created. Check the details and try again.";

/** Currencies where Meta's minor unit is 1/100. Others are refused until their offset is confirmed. */
export const CENTS = new Set(["INR", "USD", "EUR", "GBP", "AED", "AUD", "CAD", "SGD"]);
export const launchEnabled = () => process.env.META_WRITES_ENABLED === "1";

export const Account = z.string().trim().min(1).max(64).transform((v, ctx) => {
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
export const HttpsUrl = z.string().trim().max(2000).refine(safeHttpsUrl, { message: "must be a public https link" });

export const OBJECTIVES = ["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_LEADS"] as const;
type Objective = (typeof OBJECTIVES)[number];
/** Conversion event Meta optimises for, per objective (Meta ODAX table: Sales -> Purchase, Leads -> Lead, website destination). */
const EVENT: Record<Objective, string | null> = { OUTCOME_TRAFFIC: null, OUTCOME_SALES: "PURCHASE", OUTCOME_LEADS: "LEAD" };
const Objective = z.enum(OBJECTIVES).default("OUTCOME_TRAFFIC");
const PixelId = z.string().trim().regex(/^\d{5,30}$/, "pixel id must be numbers only").optional();
/** Where people go after the ad. Form and WhatsApp exist only for Leads and need the Page instead of a pixel. */
export const DESTINATIONS = ["website", "form", "whatsapp"] as const;
export type Destination = (typeof DESTINATIONS)[number];
const Destination = z.enum(DESTINATIONS).default("website");
export const PageId = z.string().trim().regex(/^\d{5,30}$/, "the Page ID must be numbers only");
/** Meta's button types that suit an instant form. The WhatsApp button is fixed. */
export const FORM_CTAS = ["SIGN_UP", "LEARN_MORE", "GET_QUOTE"] as const;
const needsPixel = (v: { objective: Objective; destination: Destination; pixel_id?: string }) => EVENT[v.objective] === null || v.destination !== "website" || !!v.pixel_id;
const leadsOnly = (v: { objective: Objective; destination: Destination }) => v.destination === "website" || v.objective === "OUTCOME_LEADS";
const leadsOnlyMsg = { message: "forms and WhatsApp work only with Leads", path: ["destination"] };
/** Countries the ads will reach, sent when the ad may be about property. Only checked, never sent to Meta. */
const Reach = z.array(CountryCode).min(1).max(40).optional();
/** "Keep the average cost per result near this" (Meta: COST_CAP). In the account currency, not minor units. */
const CostGoal = z.number().positive().max(1_000_000).optional();
const goalNeedsEvent = (v: { objective: Objective; cost_goal?: number }) => v.cost_goal === undefined || EVENT[v.objective] !== null;
const goalMsg = { message: "a cost goal works only with Sales and Leads", path: ["cost_goal"] };
const pixelMsg = { message: "A pixel id is required for Sales and Leads", path: ["pixel_id"] };

export const LaunchBody = z.discriminatedUnion("step", [
  z.object({ step: z.literal("campaign"), account: Account, name: Name, daily_budget: z.number().positive().max(1_000_000), objective: Objective, destination: Destination, pixel_id: PixelId, cost_goal: CostGoal, countries: Reach }).refine(leadsOnly, leadsOnlyMsg).refine(needsPixel, pixelMsg).refine(goalNeedsEvent, goalMsg)
    .refine((v) => v.cost_goal === undefined || v.cost_goal <= v.daily_budget, { message: "the daily budget must be at least the cost goal", path: ["cost_goal"] }),
  z.object({
    step: z.literal("adset"), account: Account, campaign_id: z.string().regex(/^\d{5,30}$/), name: Name, objective: Objective, destination: Destination, pixel_id: PixelId,
    page_id: PageId.optional(),
    countries: z.array(CountryCode).max(20).default([]), places: z.array(Place).max(MAX_PLACES).default([]), interests: z.array(Interest).max(MAX_INTERESTS).default([]),
    similar_people: z.boolean().default(false),
    age_min: z.number().int().min(18).max(65), age_max: z.number().int().min(18).max(65),
    gender: z.enum(["all", "male", "female"]), cost_goal: CostGoal,
  }).refine((v) => v.age_max >= v.age_min, { message: "age_max must be at least age_min", path: ["age_max"] }).refine(leadsOnly, leadsOnlyMsg).refine(needsPixel, pixelMsg).refine(goalNeedsEvent, goalMsg)
    .refine((v) => v.destination === "website" || !!v.page_id, { message: "the Page ID is needed for forms and WhatsApp", path: ["page_id"] })
    .superRefine((v, ctx) => { const m = placesProblem(v.countries, v.places); if (m) ctx.addIssue({ code: "custom", message: m, path: ["places"] }); }),
  z.object({
    step: z.literal("ad"), account: Account, ad_set_id: z.string().regex(/^\d{5,30}$/), name: Name,
    destination: Destination, lead_form_id: z.string().regex(/^\d{5,30}$/).optional(), countries: Reach,
    page_id: z.string().regex(/^\d{5,30}$/), image_url: HttpsUrl.optional(),
    /** A video of this client's library that was sent to Meta before. Instead of image_url. */
    video: z.string().uuid().optional(), link_url: HttpsUrl.optional(),
    message: z.string().trim().min(1).max(500), headline: z.string().trim().min(1).max(100),
    call_to_action_type: z.enum(CTAS).optional(),
  }).superRefine((v, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (!v.image_url && !v.video) bad("choose a picture or a video");
    if (v.image_url && v.video) bad("choose a picture or a video, not both");
    if (v.destination === "website") {
      if (!v.link_url) bad("the website link is needed");
      if (!v.call_to_action_type) bad("choose a button");
    } else if (v.link_url) bad("a website link does not apply to forms and WhatsApp");
    if (v.destination === "form") {
      if (!v.lead_form_id) bad("choose a form first");
      if (!v.call_to_action_type || !(FORM_CTAS as readonly string[]).includes(v.call_to_action_type)) bad("that button does not work with a form");
    } else if (v.lead_form_id) bad("a form applies only to form ads");
    if (v.destination === "whatsapp" && v.call_to_action_type) bad("the WhatsApp button is fixed");
  }),
]);
const DESTINATION_TYPE: Record<Destination, string> = { website: "WEBSITE", form: "ON_AD", whatsapp: "WHATSAPP" };
export type LaunchInput = z.infer<typeof LaunchBody>;
export type LaunchResult = { status: number; body: { ok: true; id: string; step: string; creative_id?: string } | { error: string } };
const fail = (status: number, error: string): { status: number; body: { error: string } } => ({ status, body: { error } });

/** The request left us but no clear answer came back, so nobody knows whether Meta created anything. */
const noAnswer = (m: string) => /unreachable|unavailable|unreadable|HTTP 5\d\d|error \(5\d\d\)|tool failed/i.test(m);

/** Hub tool names and errors are not for customers; map them to plain messages. */
export function plainError(m: string): { status: number; body: { error: string } } {
  if (/not enabled/i.test(m)) return fail(409, NOT_ENABLED);
  if (/budget cap is not configured/i.test(m)) return fail(409, "A budget cap is not set up on this platform yet, so campaigns cannot be created.");
  if (/bid_amount must be/i.test(m)) return fail(400, "That cost goal is above the platform's safety limit.");
  if (/daily_budget must be between/i.test(m)) return fail(400, "That daily budget is above the platform's safety limit.");
  if (/rejected the platform key|not configured/i.test(m)) return fail(503, "The campaign builder is not reachable right now. Wait a minute and try again.");
  if (noAnswer(m)) return fail(503, "The campaign builder did not answer in time, so this may or may not have been created. Look in Meta first. If it is not there, try again in a minute.");
  if (/Page access token|manage the Page|pages_manage_ads/i.test(m)) return fail(409, "The connected Meta login must manage this Page and be allowed to manage its ads. Fix that in Meta, then try again.");
  if (/lead\w*\s*(?:gen\w*|ads?)\s*terms|terms of service|leadgen_tos/i.test(m)) return fail(409, "Accept Meta's Lead Ads terms for this Page in Meta first, then try again.");
  return fail(502, GENERIC);
}

/** The id Meta returned, from whatever shape the builder answered with. */
export function extractId(data: unknown): string | null {
  if (typeof data === "number") return Number.isSafeInteger(data) && /^\d{5,30}$/.test(String(data)) ? String(data) : null;
  if (typeof data === "string") { try { return extractId(JSON.parse(data)); } catch { return idInText(data); } }
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["id", "campaign_id", "adset_id", "ad_set_id"]) if (typeof o[k] === "string" || typeof o[k] === "number") return String(o[k]);
    for (const v of Object.values(o)) { const r = typeof v === "object" ? extractId(v) : null; if (r) return r; }
  }
  return null;
}

/** Property ads that reach the US, Canada, the UK or Europe need a Meta category this app cannot set yet. */
async function housingProblem(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow, i: LaunchInput): Promise<LaunchResult | null> {
  const reach = i.step === "adset" ? reachOf(i.countries, i.places) : i.countries;
  if (reach ? housingCountries(reach).length === 0 : i.step !== "ad") return null;
  const own = i.step === "ad" ? [i.name, i.message, i.headline] : [i.name];
  if (!looksLikeProperty([client.name, ...own]) && !looksLikeProperty(clientTexts("", await getLatestProfile(a.db, a.ctx.tenantId, client.id)))) return null;
  return reach ? fail(409, HOUSING_REFUSED) : fail(400, "This looks like a property ad, so the app must know which countries it reaches. Reload the page and try again.");
}

export async function launch(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow, input: LaunchInput): Promise<LaunchResult> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!launchEnabled()) return fail(409, NOT_ENABLED);
  const { data } = await a.db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta");
  const mine = ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
  if (!mine.includes(input.account)) return fail(404, "That ad account is not connected to this client.");

  const housing = await housingProblem(a, client, input);
  if (housing) return housing;
  if (input.step === "ad") return launchAd(a, client, input);
  let tool: string;
  let args: Record<string, unknown>;
  if (input.step === "campaign") {
    if (!CENTS.has((client.currency ?? "").toUpperCase())) return fail(409, `Budgets in ${client.currency || "this currency"} are not supported yet.`);
    tool = "ads_create_campaign";
    args = {
      name: input.name, objective: input.objective, status: "PAUSED", special_ad_categories: ["NONE"],
      daily_budget: Math.round(input.daily_budget * 100),
      ...(input.cost_goal === undefined ? {} : { bid_strategy: "COST_CAP" }),
    };
  } else {
    if (input.cost_goal !== undefined && !CENTS.has((client.currency ?? "").toUpperCase())) return fail(409, `Cost goals in ${client.currency || "this currency"} are not supported yet.`);
    tool = "ads_create_ad_set";
    const event = EVENT[input.objective];
    args = {
      campaign_id: input.campaign_id, name: input.name, status: "PAUSED",
      destination_type: DESTINATION_TYPE[input.destination], billing_event: "IMPRESSIONS",
      ...(input.destination !== "website"
        ? { optimization_goal: input.destination === "form" ? "LEAD_GENERATION" : "CONVERSATIONS", promoted_object: { page_id: input.page_id } }
        : event
        ? { optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { pixel_id: input.pixel_id, custom_event_type: event } }
        : { optimization_goal: "LINK_CLICKS" }),
      ...(input.cost_goal === undefined ? {} : { bid_amount: Math.round(input.cost_goal * 100) }),
      targeting: buildTargeting(input),
    };
  }
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", { external_id: input.account, tool, arguments: args });
    const id = extractId(res?.data);
    if (!id) return fail(502, "Meta may have created it, but no id came back. Check Ads Manager before trying again.");
    return { status: 201, body: { ok: true, id, step: input.step } };
  } catch (e) {
    const p = plainError(e instanceof Error ? e.message : String(e));
    // Meta refuses circles around cities that lie too close to each other.
    if (p.status === 502 && input.step === "adset" && input.places.filter((x) => x.radius_km).length > 1) {
      return fail(502, `${p.body.error} If two cities are close together, keep one and give it a bigger radius.`);
    }
    return p;
  }
}

/** Two calls: creative, then the PAUSED ad. If the ad fails the creative id is shown so nothing is lost silently. */
async function launchAd(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow, i: Extract<LaunchInput, { step: "ad" }>): Promise<LaunchResult> {
  let media: Record<string, string> = { image_url: i.image_url ?? "" };
  if (i.video) {
    // Meta's id and the cover come from our own records, never from the request.
    const v = await readyForAd(a.db, createServiceClient(), { tenantId: a.ctx.tenantId, clientId: client.id, account: i.account, video: i.video });
    if (!v.ok) return fail(v.status, v.error);
    media = v.value.cover ? { video_id: v.value.metaVideoId, image_url: v.value.cover } : { video_id: v.value.metaVideoId };
  }
  let creativeId: string | null = null;
  try {
    const c = await callTool(a.ctx.tenantId, "meta_build", {
      external_id: i.account, tool: "ads_create_ad_creative",
      arguments: {
        name: i.name, page_id: i.page_id, ...media, message: i.message, headline: i.headline,
        // Meta sets the link of form and WhatsApp ads itself; the builder refuses link_url there.
        ...(i.destination === "website" ? { link_url: i.link_url, call_to_action_type: i.call_to_action_type }
          : i.destination === "form" ? { destination: { type: "lead_form", lead_form_id: i.lead_form_id }, call_to_action_type: i.call_to_action_type }
          : { destination: { type: "whatsapp" }, call_to_action_type: "WHATSAPP_MESSAGE" }),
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
    const m = e instanceof Error ? e.message : String(e);
    const p = plainError(m);
    if (!creativeId) return p;
    return noAnswer(m) ? fail(p.status, `${p.body.error} The creative was made (ID ${creativeId}).`)
      : fail(p.status, `Meta did not accept the ad. The creative was made (ID ${creativeId}); no ad was created. Check the details and try again.`);
  }
}
