import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, UUID_RE } from "@/lib/api";
import { NOT_ENABLED_MESSAGE, writesEnabled } from "@/lib/actions/apply";
import { executeDecision } from "@/lib/decisions/store";
import type { DecisionResponse } from "@/lib/decisions/types";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

/** Owner only. Runs an approved proposal; the store re-checks status, expiry and hash, and the apply path recomputes the verdict. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can change ads in Meta." }, 403);
  if (!UUID_RE.test(p.id)) return json({ error: "Invalid id." }, 400);
  // The demo client is simulated inside this app, so it does not need the switch.
  if (!client.is_demo && !writesEnabled()) return json({ error: NOT_ENABLED_MESSAGE }, 409);
  try {
    const r = await executeDecision(a, client, { id: p.id, now: new Date() });
    if (!r.ok) return json({ error: r.error }, r.status);
    const body: DecisionResponse = { decision: r.decision };
    return json(body);
  } catch {
    return json({ error: "Could not reach Meta right now. Nothing was confirmed; check the approvals list before trying again." }, 502);
  }
}
