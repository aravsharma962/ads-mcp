import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { gate } from "@/lib/creative/http";
import { getConcept, setLink } from "@/lib/creative/concept-store";

type Ctx = { params: Promise<{ clientId: string }> };
const Body = z.object({ ad_id: z.string().trim().regex(/^\d{5,30}$/), concept_id: z.string().uuid().nullable() }).strict();

/** Notes which concept an ad was made from. Changes nothing in Meta. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot link ads to concepts." });
  if (g instanceof Response) return g;
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Pick a concept, and give the ad id as numbers only." }, 400);
  const { ad_id, concept_id } = parsed.data;
  if (concept_id) {
    const c = await getConcept(g.a.db, g.a.ctx.tenantId, g.client.id, concept_id);
    if (!c.ok) return json({ error: c.error }, c.status);
    if (!c.value) return json({ error: "That concept was not found. Reload the page." }, 404);
  }
  const r = await setLink(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId }, ad_id, concept_id);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
