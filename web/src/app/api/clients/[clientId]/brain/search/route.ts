import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { getBrainDeps } from "@/lib/brain/deps";
import { searchLimiter } from "@/lib/brain/limits";
import { BrainSearchError, searchBrain } from "@/lib/brain/search";
import { MAX_QUERY, UNTRUSTED_NOTICE, type SearchResponse } from "@/lib/brain/types";

type Ctx = { params: Promise<{ clientId: string }> };

const Body = z.object({ query: z.string().trim().min(2).max(MAX_QUERY), limit: z.number().int().min(1).max(20).optional() });

/** Any member can search. Only approved, ready sources of this agency (this client's or agency-wide) can be returned. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!searchLimiter.hit(a.ctx.userId)) return json({ error: "Too many searches in a short time. Wait a minute and try again." }, 429);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Type at least 2 characters to search." }, 400);
  try {
    const r = await searchBrain(getBrainDeps(), { tenantId: a.ctx.tenantId, clientId: client.id, query: parsed.data.query, limit: parsed.data.limit });
    const body: SearchResponse = { results: r.results, semantic: r.semantic, untrusted_notice: UNTRUSTED_NOTICE };
    return json(body);
  } catch (e) {
    if (e instanceof BrainSearchError) return json({ error: e.message }, 502);
    return json({ error: "Search is unavailable right now." }, 502);
  }
}
