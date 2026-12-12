import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, UUID_RE } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { getCompetitor, softDeleteCompetitor } from "@/lib/competitors/store";

type Ctx = { params: Promise<{ clientId: string; competitorId: string }> };

/** Stops tracking a competitor. Past observations stay on record. */
export async function DELETE(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_competitors")) return json({ error: "Your role cannot remove competitors." }, 403);
  if (!UUID_RE.test(p.competitorId)) return notFound();
  const comp = await getCompetitor(a.db, a.ctx.tenantId, client.id, p.competitorId);
  if (!comp) return notFound();
  if (!(await softDeleteCompetitor(createServiceClient(), a.ctx.tenantId, client.id, comp.id))) return json({ error: "Could not remove it. Try again." }, 500);
  return json({ ok: true });
}
