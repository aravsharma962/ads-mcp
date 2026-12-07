import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { rejectDecision } from "@/lib/decisions/store";
import type { DecisionResponse } from "@/lib/decisions/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; id: string }> };
const Body = z.object({ reason: z.string().trim().max(300).optional() });

/** Owner only. A rejected proposal can never be executed. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can reject changes." }, 403);
  if (!UUID_RE.test(p.id)) return json({ error: "Invalid id." }, 400);
  const raw = await readJson(request);
  const parsed = Body.safeParse(raw === undefined ? {} : raw);
  if (!parsed.success) return json({ error: "The reason can be at most 300 characters." }, 400);
  const r = await rejectDecision(createServiceClient(), {
    clientId: client.id, id: p.id, userId: a.ctx.userId, reason: parsed.data.reason || null, now: new Date(),
  });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: DecisionResponse = { decision: r.decision };
  return json(body);
}
