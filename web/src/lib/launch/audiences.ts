import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { normAccount } from "@/lib/accounts";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { getLatestProfile } from "@/lib/profile/store";
import { idInText } from "./id-in-text";
import { clientTexts, housingCountries, looksLikeProperty } from "./property";

export const AUDIENCE_NOT_ENABLED = "Creating audiences in Meta is not enabled on this platform yet.";
const GENERIC = "Meta did not accept this. Nothing was created. Check the details and try again.";
export const PIXEL_EVENTS = ["Purchase", "Lead", "AddToCart", "InitiateCheckout", "ViewContent"] as const;
export const audiencesEnabled = () => process.env.META_WRITES_ENABLED === "1";

const Account = z.string().trim().min(1).max(64).transform((v, ctx) => {
  const n = normAccount(v);
  if (!n) { ctx.addIssue({ code: "custom", message: "invalid account" }); return z.NEVER; }
  return n;
});
const Name = z.string().trim().min(1).max(200);
const Digits = z.string().trim().regex(/^\d{5,30}$/, "must be digits only");

export const AudienceBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pixel"), account: Account, name: Name, pixel_id: Digits,
    event: z.enum(PIXEL_EVENTS), retention_days: z.number().int().min(1).max(180),
  }),
  z.object({
    kind: z.literal("lookalike"), account: Account, name: Name, source_audience_id: Digits,
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "country must be a 2-letter code"),
    ratio_percent: z.number().int().min(1).max(10),
  }),
]);
export type AudienceInput = z.infer<typeof AudienceBody>;
export type AudienceResult = { status: number; body: { ok: true; id: string; kind: string } | { error: string } };
const fail = (status: number, error: string): AudienceResult => ({ status, body: { error } });

function plainError(m: string): AudienceResult {
  if (/not enabled/i.test(m)) return fail(409, AUDIENCE_NOT_ENABLED);
  if (/unreachable|unavailable|rejected the platform key|not configured/i.test(m)) return fail(503, "The campaign builder is not reachable right now. Wait a minute and try again.");
  return fail(502, GENERIC);
}

/** The id Meta returned, from whatever shape the builder answered with. */
export function audienceId(data: unknown): string | null {
  if (typeof data === "number") return /^\d{5,30}$/.test(String(data)) ? String(data) : null;
  if (typeof data === "string") { try { return audienceId(JSON.parse(data)); } catch { return idInText(data); } }
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["id", "audience_id"]) if (typeof o[k] === "string" || typeof o[k] === "number") return audienceId(o[k]);
    for (const v of Object.values(o)) { const r = typeof v === "object" ? audienceId(v) : null; if (r) return r; }
  }
  return null;
}

/** Pixel rule in the shape the builder documents. The subtype is left out on purpose: Meta infers it for rule audiences. */
export function pixelRule(pixelId: string, event: string, days: number): string {
  return JSON.stringify({
    inclusions: {
      operator: "or",
      rules: [{
        event_sources: [{ id: pixelId, type: "pixel" }],
        retention_seconds: days * 86400,
        filter: { operator: "and", filters: [{ field: "event", operator: "=", value: event }] },
      }],
    },
  });
}

export async function createAudience(a: { ctx: { tenantId: string }; db: SupabaseClient }, client: ClientRow, input: AudienceInput): Promise<AudienceResult> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!audiencesEnabled()) return fail(409, AUDIENCE_NOT_ENABLED);
  const { data } = await a.db.from("client_accounts").select("external_id").eq("client_id", client.id).eq("platform", "meta");
  const mine = ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
  if (!mine.includes(input.account)) return fail(404, "That ad account is not connected to this client.");

  if (input.kind === "lookalike" && housingCountries([input.country]).length > 0
    && looksLikeProperty([input.name, ...clientTexts(client.name, await getLatestProfile(a.db, a.ctx.tenantId, client.id))])) {
    return fail(409, "This looks like a property business. In the US, Canada, the UK and Europe, property ads need Meta's Housing category, which does not allow lookalike audiences and which this app does not support yet.");
  }

  const call = input.kind === "pixel"
    ? { tool: "ads_create_custom_audience", args: {
        name: input.name, rule: pixelRule(input.pixel_id, input.event, input.retention_days), prefill: true,
        description: `${input.event} in the last ${input.retention_days} days (pixel ${input.pixel_id})`,
      } }
    : { tool: "ads_create_lookalike_audience", args: {
        name: input.name, origin_audience_id: input.source_audience_id, country: input.country,
        ratio: Math.round(input.ratio_percent) / 100,
      } };
  try {
    const res = await callTool(a.ctx.tenantId, "meta_build", { external_id: input.account, tool: call.tool, arguments: call.args });
    const id = audienceId(res?.data);
    if (!id) return fail(502, "Meta may have created it, but no id came back. Check Ads Manager before trying again.");
    return { status: 201, body: { ok: true, id, kind: input.kind } };
  } catch (e) {
    return plainError(e instanceof Error ? e.message : String(e));
  }
}
