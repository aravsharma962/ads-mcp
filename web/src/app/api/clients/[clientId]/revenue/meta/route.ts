import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, type Api, type ClientRow } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { capiEnabled, clientAccounts, isDemo, loadFeedbackCounts, loadFeedbackSettings, saveFeedbackSettings } from "@/lib/revenue/meta-feedback";
import type { FeedbackResponse } from "@/lib/revenue/types";

type Ctx = { params: Promise<{ clientId: string }> };
const FORBIDDEN = () => json({ error: "Only the agency owner can manage what is sent to Meta." }, 403);
const NO_STORE = { "cache-control": "no-store" };
const MISSING = "This is not set up yet. The platform admin needs to run database update 014 first.";

const PutBody = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }).strict(),
  z.object({
    enabled: z.literal(true),
    dataset_id: z.string().trim().regex(/^\d{5,30}$/),
    external_id: z.string().max(40),
    people_agreed: z.literal(true),
  }).strict(),
]);

async function status(a: Api, client: ClientRow): Promise<FeedbackResponse> {
  const s = await loadFeedbackSettings(a.db, client.id);
  const accounts = await clientAccounts(a.db, client.id);
  const base = { platform_on: capiEnabled(), accounts, demo: isDemo(client) };
  if (s === "missing") return { ...base, available: false, enabled: false, dataset_id: null, external_id: null, counts: { sent: 0, waiting: 0, failed: 0, skipped: {}, last_problem: null } };
  return {
    ...base, available: true, enabled: s?.enabled === true, dataset_id: s?.dataset_id ?? null, external_id: s?.external_id ?? null,
    counts: await loadFeedbackCounts(a.db, client.id, s),
  };
}

/** Owner only. */
export async function GET(_request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "manage_revenue")) return FORBIDDEN();
  try { return json(await status(a, client), 200, NO_STORE); } catch { return json({ error: "Could not load this right now. Try again in a moment." }, 500); }
}

/** Owner only. Turning on needs the dataset id, one of this client's ad accounts and the owner's word that people agreed. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "manage_revenue")) return FORBIDDEN();
  const parsed = PutBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter the dataset id (numbers only), choose the ad account and confirm that people agreed." }, 400);
  try {
    if (parsed.data.enabled) {
      if (isDemo(client)) return json({ error: "This is a demo client, so nothing can be sent to Meta." }, 409);
      if (!(await clientAccounts(a.db, client.id)).includes(parsed.data.external_id)) return json({ error: "That ad account is not connected to this client." }, 404);
    }
    const r = await saveFeedbackSettings(createServiceClient(), a.ctx.tenantId, client.id, a.ctx.userId, parsed.data);
    if (r === "missing") return json({ error: MISSING }, 409);
    if (r === "error") return json({ error: "Could not save this. Try again in a moment." }, 500);
    return json(await status(a, client), 200, NO_STORE);
  } catch {
    return json({ error: "Could not save this. Try again in a moment." }, 500);
  }
}
