import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { resolveStuckDecision } from "@/lib/decisions/store";
import type { DecisionResponse } from "@/lib/decisions/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; id: string }> };
const Body = z.object({ outcome: z.enum(["done", "not_done"]) }).strict();

/** Owner only. Settles a change that got stuck, after the owner has looked in Meta. Never contacts Meta. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can settle a change." }, 403);
  if (!UUID_RE.test(p.id)) return json({ error: "Invalid id." }, 400);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Say whether the change was done or not done in Meta." }, 400);
  const r = await resolveStuckDecision(createServiceClient(), { clientId: client.id, id: p.id, userId: a.ctx.userId, outcome: parsed.data.outcome, now: new Date() });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: DecisionResponse = { decision: r.decision };
  return json(body);
}
