import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { recommend } from "@/lib/recommendations/recommend";
import { loadTouched } from "@/lib/recommendations/data";
import { buildPayload, createDecision } from "@/lib/decisions/store";
import type { DecisionResponse } from "@/lib/decisions/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

const Body = z.object({ ad_id: z.string().min(1).max(200), action: z.enum(["scale", "pause", "reduce"]) }).strict();

/**
 * Owner only. Turns one current dry-run recommendation into a pending Approvals item. Nothing runs here: Approvals still needs a
 * separate approval and re-checks every rule. The recommendation is recomputed on the server; the browser only names the ad
 * and the action, and a mismatch (or a hold) is a 409. A repeat click returns the existing open proposal.
 */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can send a suggestion to Approvals." }, 403);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) {
    return json({ error: "Only pause, scale and reduce suggestions can be sent to Approvals. Send { \"ad_id\": \"...\", \"action\": \"scale\" | \"pause\" | \"reduce\" }." }, 409);
  }

  let data;
  try {
    data = await loadActionsData(a, client);
  } catch (e) {
    return hubFailure(e);
  }
  const now = new Date();
  const touched = await loadTouched(a.db, client.id, now.getTime());
  const rec = recommend({ actions: data.actions, rules: data.rules, touched, now: now.getTime() }).recommendations.find((r) => r.ad_id === parsed.data.ad_id);
  if (!rec) return json({ error: "That ad was not found in the current data. Refresh the page and try again." }, 404);
  if (rec.action !== parsed.data.action) {
    return json({ error: `This ad is no longer suggested for ${{ pause: "pausing", scale: "scaling", reduce: "a budget cut" }[parsed.data.action]}. Refresh the list.` }, 409);
  }
  const ad = data.actions.find((x) => x.ad_id === rec.ad_id);
  if (!ad) return json({ error: "That ad was not found in the current data. Refresh the page and try again." }, 404);

  const built = buildPayload(ad, parsed.data.action, { currency: data.currency, windowDays: data.rules.window_days, now });
  if (!built.ok) return json({ error: built.error }, built.status);
  const r = await createDecision(createServiceClient(), {
    tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId, payload: built.payload, hash: built.hash, now,
  });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: DecisionResponse = { decision: r.decision };
  return json(body, r.created ? 201 : 200);
}
