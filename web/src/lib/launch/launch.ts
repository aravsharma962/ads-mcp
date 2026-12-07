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

export const LaunchBody = z.discriminatedUnion("step", [
  z.object({ step: z.literal("campaign"), account: Account, name: Name, daily_budget: z.number().positive().max(1_000_000) }),
  z.object({
    step: z.literal("adset"), account: Account, campaign_id: z.string().regex(/^\d{5,30}$/), name: Name,
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(20),
    age_min: z.number().int().min(18).max(65), age_max: z.number().int().min(18).max(65),
    gender: z.enum(["all", "male", "female"]),
  }).refine((v) => v.age_max >= v.age_min, { message: "age_max must be at least age_min", path: ["age_max"] }),
]);
export type LaunchInput = z.infer<typeof LaunchBody>;
export type LaunchResult = { status: number; body: { ok: true; id: string; step: string } | { error: string } };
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

  let tool: string;
  let args: Record<string, unknown>;
  if (input.step === "campaign") {
    if (!CENTS.has((client.currency ?? "").toUpperCase())) return fail(409, `Budgets in ${client.currency || "this currency"} are not supported yet.`);
    tool = "ads_create_campaign";
    args = {
      name: input.name, objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: ["NONE"],
      daily_budget: Math.round(input.daily_budget * 100),
    };
  } else {
    tool = "ads_create_ad_set";
    args = {
      campaign_id: input.campaign_id, name: input.name, status: "PAUSED",
      destination_type: "WEBSITE", optimization_goal: "LINK_CLICKS", billing_event: "IMPRESSIONS",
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
