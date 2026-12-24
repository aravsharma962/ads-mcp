import { UUID_RE, apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { dbFailure } from "@/lib/reports/db";
import { revokeLink } from "@/lib/reports/links";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; linkId: string }> };

/** Owner only. Stops the link at once; it cannot be turned back on. */
export async function DELETE(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const { clientId, linkId } = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can stop links." }, 403);
  if (!UUID_RE.test(linkId)) return notFound();
  try {
    return (await revokeLink(createServiceClient(), a.ctx.tenantId, client.id, linkId)) ? json({ ok: true }) : notFound();
  } catch (e) {
    const f = dbFailure(e, "Could not stop the link.");
    return json({ error: f.error }, f.status);
  }
}
