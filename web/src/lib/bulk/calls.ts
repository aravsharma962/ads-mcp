import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { normAccount } from "@/lib/accounts";
import { CENTS, LaunchBody, plainError, type LaunchInput } from "@/lib/launch/launch";
import { HOUSING_REFUSED, clientTexts, housingCountries, looksLikeProperty } from "@/lib/launch/property";
import { buildTargeting } from "@/lib/launch/targeting";
import { getLatestProfile } from "@/lib/profile/store";
import { checkPlan, countriesOf, goalOf, isConversion, placesOf, planReach, plannedAds, type BulkPlan } from "./plan";

/**
 * The exact requests a bulk run sends to the builder. Each one is a single write, so its outcome can be recorded by itself.
 * Input goes through LaunchBody, the same rules as New campaign. calls.test.ts compares the campaign and ad set requests
 * with the ones New campaign sends, so the two cannot drift apart.
 */
export type Call = { tool: string; arguments: Record<string, unknown> };
type Step<S> = Extract<LaunchInput, { step: S }>;
type Setup = { campaign: Step<"campaign">; adset: Step<"adset">; texts: Step<"ad">[] };
const ANY_ID = "00000", ANY_IMAGE = "https://example.com/picture.jpg";
const EVENT = { OUTCOME_TRAFFIC: null, OUTCOME_SALES: "PURCHASE", OUTCOME_LEADS: "LEAD" } as const;
const GOES_TO = { website: "WEBSITE", form: "ON_AD", whatsapp: "WHATSAPP" } as const;

/** The plan as checked launch steps, or the reasons it cannot start. */
export function readSetup(p: BulkPlan): { ok: true; setup: Setup } | { ok: false; problems: string[] } {
  const problems = checkPlan(p);
  if (problems.length) return { ok: false, problems };
  const goal = goalOf(p), reach = planReach(p), site = p.destination === "website";
  const common = {
    account: p.account, objective: p.objective, destination: p.destination,
    ...(isConversion(p) && site ? { pixel_id: p.pixel_id.trim() } : {}), ...(goal === null ? {} : { cost_goal: goal }),
  };
  const a = p.audience;
  const parsed = [
    { step: "campaign", ...common, name: p.campaign_name, daily_budget: Number(p.daily_budget), countries: reach },
    {
      step: "adset", ...common, campaign_id: ANY_ID, name: p.adset_name, page_id: p.page_id.trim(), countries: countriesOf(p), places: placesOf(p),
      interests: a.interests, similar_people: a.similar, age_min: Number(a.ageMin), age_max: Number(a.ageMax), gender: a.gender,
    },
    ...p.texts.map((t) => ({
      step: "ad", account: p.account, ad_set_id: ANY_ID, name: "Ad", destination: p.destination, countries: reach, page_id: p.page_id.trim(), image_url: ANY_IMAGE,
      message: t.message, headline: t.headline, ...(site ? { link_url: p.link_url.trim() } : {}),
      ...(p.destination === "form" ? { lead_form_id: p.form?.id } : {}), ...(p.destination === "whatsapp" ? {} : { call_to_action_type: p.cta }),
    })),
    // Only checked: is every web address one that may be handed to Meta?
    ...p.pictures.flatMap((x) => (x.source === "url" ? [{ step: "ad", account: p.account, ad_set_id: ANY_ID, name: "Ad", destination: "whatsapp", page_id: ANY_ID, image_url: x.url.trim(), message: "x", headline: "x" }] : [])),
  ].map((b) => LaunchBody.safeParse(b));
  const bad = parsed.flatMap((r) => (r.success ? [] : [`Check the form: ${r.error.issues[0]?.message ?? "invalid input"}.`]));
  if (bad.length) return { ok: false, problems: [...new Set(bad)] };
  const steps = parsed.map((r) => r.data as LaunchInput);
  return { ok: true, setup: { campaign: steps[0] as Step<"campaign">, adset: steps[1] as Step<"adset">, texts: steps.slice(2, 2 + p.texts.length) as Step<"ad">[] } };
}

export function campaignCall(s: Setup): Call {
  const c = s.campaign;
  return { tool: "ads_create_campaign", arguments: {
    name: c.name, objective: c.objective, status: "PAUSED", special_ad_categories: ["NONE"], daily_budget: Math.round(c.daily_budget * 100),
    ...(c.cost_goal === undefined ? {} : { bid_strategy: "COST_CAP" }),
  } };
}

export function adsetCall(s: Setup, campaignId: string): Call {
  const a = s.adset, event = EVENT[a.objective];
  const goal = a.destination !== "website"
    ? { optimization_goal: a.destination === "form" ? "LEAD_GENERATION" : "CONVERSATIONS", promoted_object: { page_id: a.page_id } }
    : event ? { optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { pixel_id: a.pixel_id, custom_event_type: event } }
    : { optimization_goal: "LINK_CLICKS" };
  return { tool: "ads_create_ad_set", arguments: {
    campaign_id: campaignId, name: a.name, status: "PAUSED", destination_type: GOES_TO[a.destination], billing_event: "IMPRESSIONS", ...goal,
    ...(a.cost_goal === undefined ? {} : { bid_amount: Math.round(a.cost_goal * 100) }), targeting: buildTargeting(a),
  } };
}

export const imageCall = (name: string, url: string): Call => ({ tool: "ads_upload_ad_image", arguments: { image_url: url, name } });

export function creativeCall(s: Setup, p: BulkPlan, textNo: number, name: string, imageHash: string): Call {
  const t = s.texts[textNo - 1], description = p.texts[textNo - 1].description.trim();
  return { tool: "ads_create_ad_creative", arguments: {
    name, page_id: t.page_id, image_hash: imageHash, message: t.message, headline: t.headline, ...(description ? { description } : {}),
    // Meta sets the link of form and WhatsApp ads itself; the builder refuses link_url there.
    ...(t.destination === "website" ? { link_url: t.link_url, call_to_action_type: t.call_to_action_type }
      : t.destination === "form" ? { destination: { type: "lead_form", lead_form_id: t.lead_form_id }, call_to_action_type: t.call_to_action_type }
      : { destination: { type: "whatsapp" }, call_to_action_type: "WHATSAPP_MESSAGE" }),
  } };
}

export const adCall = (name: string, adSetId: string, creativeId: string): Call =>
  ({ tool: "ads_create_ad", arguments: { name, ad_set_id: adSetId, creative_id: creativeId, status: "PAUSED" } });

/** Changes nothing in Meta. Used to wake the builder before the first write. */
export const WAKE_CALL: Call = { tool: "ads_search_interests", arguments: { query: "shopping", limit: 1 } };

type A = { ctx: { tenantId: string }; db: SupabaseClient };
export async function ownsMetaAccount(a: A, client: ClientRow, account: string): Promise<boolean> {
  const { data } = await a.db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta");
  return !!normAccount(account) && ((data ?? []) as { external_id: string }[]).some((r) => r.external_id === normAccount(account));
}

/** Reasons that depend on the client: currency, the ad account, and property ads in countries with a housing category. */
export async function clientProblem(a: A, client: ClientRow, p: BulkPlan): Promise<string | null> {
  if (!CENTS.has((client.currency ?? "").toUpperCase())) return `Budgets in ${client.currency || "this currency"} are not supported yet.`;
  if (!(await ownsMetaAccount(a, client, p.account))) return "That ad account is not connected to this client.";
  if (housingCountries(planReach(p)).length) {
    const own = [client.name, p.campaign_name, p.adset_name, ...plannedAds(p).map((x) => x.name), ...p.texts.flatMap((t) => [t.message, t.headline, t.description])];
    if (looksLikeProperty([...own, ...clientTexts("", await getLatestProfile(a.db, a.ctx.tenantId, client.id))])) return HOUSING_REFUSED;
  }
  return null;
}

/** The hash of an uploaded picture. In the builder's text answer only the line straight after the success line counts. */
export function extractHash(data: unknown): string | null {
  const ok = (v: unknown) => (typeof v === "string" && /^[0-9A-Za-z]{16,128}$/.test(v) ? v : null);
  if (typeof data === "string") return ok(/^Image uploaded\b[^\n]*\r?\nHash: ([^\s]+)[ \t]*(?:\r?\n|$)/.exec(data.trim())?.[1]);
  if (data && typeof data === "object") return ok((data as { hash?: unknown }).hash);
  return null;
}

/**
 * What an error means for a write.
 * refused: it certainly did not happen. halt: the same, and every next step would fail too. unknown: nobody can tell.
 * Only answers known to mean "not done" count as refused; anything unfamiliar is unknown.
 */
export type Outcome = { kind: "refused" | "halt" | "unknown"; text: string };
export const UNKNOWN = "No clear answer came back, so this may or may not have been made in Meta.";
const HALT: [RegExp, string | null][] = [
  [/page access token|manage the page|pages_manage_ads/i, null],
  [/service secret|unknown tenant/i, "The campaign builder is not set up correctly on this platform. Ask the platform admin."],
  [/rate limit|request volume|temporarily blocked|circuit open/i, "Meta asked this ad account to slow down. Wait an hour, then continue."],
  [/access token|insufficient permissions|authentication required/i, "The connection to Meta no longer works or lacks a permission. Connect the ad account again (Accounts tab), then continue."],
  [/do not have access to this account/i, "Connect this ad account again (Accounts tab), then continue."],
  [/not enabled|budget cap is not configured|rejected the platform key|not configured/i, null],
];
export function readError(e: unknown): Outcome {
  const m = e instanceof Error ? e.message : String(e);
  // -32600 and -32602: Meta answered and said no, or it was never sent. Any other MCP code may hide a write that went through.
  const answered = /^MCP error -3260[02]\b/.test(m) || /^(?:Invalid parameter|Object not found|Duplicate): /.test(m);
  const early = /^(?:forbidden\b|Invalid (?:arguments|page_id|daily_budget|bid_amount|or missing service secret)|Unknown tenant|Refusing to |Not sent:|Builder is not configured|The data service is not configured|Changes in Meta are not enabled|Write tools are not available|Builder rejected the platform key|You do not have access|Builder error \(HTTP 4\d\d\))/.test(m);
  if (!answered && !early) return { kind: "unknown", text: UNKNOWN };
  const halt = HALT.find(([re]) => re.test(m));
  if (halt) return { kind: "halt", text: halt[1] ?? plainError(m).body.error };
  if (/^Refusing to /.test(m)) return { kind: "refused", text: "The picture could not be opened. Use a JPG or PNG that anyone can open with its https address." };
  return { kind: "refused", text: plainError(m).body.error };
}
