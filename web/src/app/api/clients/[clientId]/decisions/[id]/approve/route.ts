import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { approveDecision } from "@/lib/decisions/store";
import type { DecisionResponse } from "@/lib/decisions/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; id: string }> };
const Body = z.object({ payload_hash: z.string().regex(/^[0-9a-f]{64}$/i) });

/** Owner only. Approval is bound to the exact payload the approver saw: the browser must send that payload's hash. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can approve changes." }, 403);
  if (!UUID_RE.test(p.id)) return json({ error: "Invalid id." }, 400);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send { \"payload_hash\": \"...\" } (the hash shown with the proposal)." }, 400);
  const r = await approveDecision(createServiceClient(), {
    clientId: client.id, id: p.id, userId: a.ctx.userId, payloadHash: parsed.data.payload_hash.toLowerCase(), now: new Date(),
  });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: DecisionResponse = { decision: r.decision };
  return json(body);
}
