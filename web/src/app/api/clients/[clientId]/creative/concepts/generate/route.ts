import { json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { getProvider } from "@/lib/ai";
import { aiConfigured } from "@/lib/competitors/ai";
import { assertWithinCap, recordUsage } from "@/lib/usage";
import { gate, NOT_SET_UP } from "@/lib/creative/http";
import { generateConcepts } from "@/lib/creative/concepts";
import { loadConceptContext } from "@/lib/creative/concept-context";
import { conceptView, getConcept, insertConcepts, listConcepts, listLinks } from "@/lib/creative/concept-store";
import { GenerateConceptsBody, type ConceptRow, type GenerateConceptsResponse } from "@/lib/creative/concept-types";

/** One long AI answer. */
export const maxDuration = 120;
type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 3, windowMs: 60_000 });

/** 4 to 6 different concepts, saved as ideas with policy notes. Nothing is published. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot create concepts." });
  if (g instanceof Response) return g;
  const parsed = GenerateConceptsBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Pick a language and ask for 4 to 6 concepts. Notes can be up to 1500 characters." }, 400);
  const b = parsed.data;
  if (!aiConfigured()) return json({ error: "AI is not set up, so concepts cannot be written for you. Use the blank form and the list of angles." }, 409);

  const { a, client } = g;
  const [concepts, links] = await Promise.all([listConcepts(a.db, a.ctx.tenantId, client.id), listLinks(a.db, a.ctx.tenantId, client.id)]);
  if (!concepts.ok) return json({ error: concepts.error }, concepts.status);
  if (!links.ok) return json({ error: links.error }, links.status);
  if (concepts.value === null || links.value === null) return json({ error: NOT_SET_UP }, 409);
  let like: ConceptRow | undefined;
  if (b.like_concept_id) {
    const found = await getConcept(a.db, a.ctx.tenantId, client.id, b.like_concept_id);
    if (!found.ok) return json({ error: found.error }, found.status);
    if (!found.value) return json({ error: "That concept was not found. Reload the page." }, 404);
    like = found.value;
  }
  if (!burst.hit(client.id)) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  try { await assertWithinCap(a.ctx.tenantId); } catch { return json({ error: "The monthly AI limit is used up." }, 429); }
  const context = await loadConceptContext(a, client, { notes: b.notes, concepts: concepts.value, links: links.value });
  if (!context) return json({ error: "There is nothing to write from yet. Fill in the business profile, or describe the offer in the notes." }, 400);

  let set;
  try {
    set = await generateConcepts(getProvider(), { language: b.language, count: b.count, data: context.data, evidence: context.evidence, like, existing: concepts.value.filter((c) => c.id !== like?.id) });
  } catch {
    return json({ error: "The AI service could not answer right now. Try again in a minute." }, 502);
  }
  const svc = createServiceClient();
  try { await recordUsage({ tenantId: a.ctx.tenantId, userId: a.ctx.userId, provider: set.provider, tokensIn: set.tokensIn, tokensOut: set.tokensOut }, { db: svc }); } catch { /* must not lose the concepts */ }
  if (set.concepts.length === 0) {
    return json({ error: set.too_similar > 0 ? "The AI only repeated ideas you already have. Add a new fact or offer to the notes and try again." : "The AI did not return usable concepts. Try again, or ask for fewer." }, 502);
  }
  const saved = await insertConcepts(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, "ai", b.language, set.concepts);
  if (!saved.ok) return json({ error: saved.error }, saved.status);
  const body: GenerateConceptsResponse = { concepts: saved.value.map(conceptView), asked: b.count, too_similar: set.too_similar, unusable: set.unusable };
  return json(body, 201);
}
