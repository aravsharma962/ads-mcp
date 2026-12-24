import { json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { aiConfigured } from "@/lib/competitors/ai";
import { getLatestProfile } from "@/lib/profile/store";
import { gate } from "@/lib/creative/http";
import { conceptFlags } from "@/lib/creative/concepts";
import { conceptView, insertConcepts, listConcepts } from "@/lib/creative/concept-store";
import { ConceptInput, type ConceptsResponse } from "@/lib/creative/concept-types";
import { POLICY_NOTE } from "@/lib/creative/policy";

type Ctx = { params: Promise<{ clientId: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const g = await gate(request, params);
  if (g instanceof Response) return g;
  const [list, profile] = await Promise.all([listConcepts(g.a.db, g.a.ctx.tenantId, g.client.id), getLatestProfile(g.a.db, g.a.ctx.tenantId, g.client.id)]);
  if (!list.ok) return json({ error: list.error }, list.status);
  const body: ConceptsResponse = { set_up: list.value !== null, concepts: (list.value ?? []).map(conceptView), ai_available: aiConfigured(), has_profile: !!profile, policy_note: POLICY_NOTE };
  return json(body);
}

/** Saves a concept written by a person. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot add concepts." });
  if (g instanceof Response) return g;
  const parsed = ConceptInput.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Fill in the angle, who it speaks to, the opening line, the main text and the headline (up to 80 characters)." }, 400);
  const { language, ...fields } = parsed.data;
  const r = await insertConcepts(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId }, "manual", language, [{ ...fields, policy_flags: conceptFlags(fields) }]);
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ concept: conceptView(r.value[0]) }, 201);
}
