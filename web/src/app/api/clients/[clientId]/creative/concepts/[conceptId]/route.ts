import { json, notFound, UUID_RE } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { gate } from "@/lib/creative/http";
import { archiveConcept, getConcept } from "@/lib/creative/concept-store";

type Ctx = { params: Promise<{ clientId: string; conceptId: string }> };

/** Hides a concept from the list. The row stays on record. */
export async function DELETE(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot remove concepts." });
  if (g instanceof Response) return g;
  const { conceptId } = await params;
  if (!UUID_RE.test(conceptId)) return notFound();
  const c = await getConcept(g.a.db, g.a.ctx.tenantId, g.client.id, conceptId);
  if (!c.ok) return json({ error: c.error }, c.status);
  if (!c.value) return notFound();
  const r = await archiveConcept(createServiceClient(), g.a.ctx.tenantId, g.client.id, conceptId);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
