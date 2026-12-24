import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { writesEnabled } from "@/lib/actions/apply";
import { buildPayload, createDecision, listDecisions } from "@/lib/decisions/store";
import { DECISION_STATUSES, PROPOSAL_KINDS, type DecisionResponse, type DecisionsResponse, type DecisionStatus } from "@/lib/decisions/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

const CreateBody = z.object({ ad_id: z.string().min(1).max(200), kind: z.enum(PROPOSAL_KINDS) });

/** Any member of the tenant can read the approvals list. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const raw = new URL(request.url).searchParams.get("status");
  let statuses: DecisionStatus[] | undefined;
  if (raw) {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0 || parts.some((s) => !(DECISION_STATUSES as readonly string[]).includes(s))) {
      return json({ error: "Unknown status filter." }, 400);
    }
    statuses = parts as DecisionStatus[];
  }
  const now = new Date();
  const decisions = await listDecisions(createServiceClient(), client.id, { statuses, now });
  const body: DecisionsResponse = { decisions, now: now.toISOString(), writes_enabled: client.is_demo === true || writesEnabled(), ...(client.is_demo ? { demo: true } : {}) };
  return json(body);
}

/** Owner only. Body: { ad_id, kind }. The verdict is recomputed here; the browser only names the ad and the kind. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can propose changes." }, 403);
  const parsed = CreateBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send { \"ad_id\": \"...\", \"kind\": \"pause\" | \"scale\" | \"reduce\" }." }, 400);

  let data;
  try {
    data = await loadActionsData(a, client);
  } catch (e) {
    return hubFailure(e);
  }
  const ad = data.actions.find((x) => x.ad_id === parsed.data.ad_id);
  if (!ad) return json({ error: "That ad was not found in the current data. Refresh the page and try again." }, 404);

  const now = new Date();
  const built = buildPayload(ad, parsed.data.kind, { currency: data.currency, windowDays: data.rules.window_days, now });
  if (!built.ok) return json({ error: built.error }, built.status);

  const r = await createDecision(createServiceClient(), {
    tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId, payload: built.payload, hash: built.hash, now,
  });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: DecisionResponse = { decision: r.decision };
  return json(body, r.created ? 201 : 200);
}
