import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, UUID_RE } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { SafeFetchError } from "@/lib/safe-fetch/safe-fetch";
import { analyzeLandingPage } from "@/lib/competitors/analyze";
import { aiConfigured } from "@/lib/competitors/ai";
import { ANALYSES_PER_DAY, countAnalysesToday, getCompetitor, insertObservation, observationView } from "@/lib/competitors/store";
import { assertWithinCap, recordUsage } from "@/lib/usage";

type Ctx = { params: Promise<{ clientId: string; competitorId: string }> };

/** Burst guard per client on this server instance; the daily row count below is the real limit. */
const burst = createLimiter({ limit: 5, windowMs: 60_000 });

export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_competitors")) return json({ error: "Your role cannot analyze competitors." }, 403);
  if (!UUID_RE.test(p.competitorId)) return notFound();
  const comp = await getCompetitor(a.db, a.ctx.tenantId, client.id, p.competitorId);
  if (!comp) return notFound();

  if (!burst.hit(client.id)) return json({ error: "Too many analyses in a short time. Wait a minute and try again." }, 429);
  const svc = createServiceClient();
  if ((await countAnalysesToday(svc, a.ctx.tenantId, client.id)) >= ANALYSES_PER_DAY) {
    return json({ error: `The limit of ${ANALYSES_PER_DAY} page analyses per day for this client is used up. Try again tomorrow.` }, 429);
  }

  // The AI step is optional. Without a key, or past the monthly AI limit, the facts are still saved.
  let useAi = aiConfigured();
  if (useAi) {
    try { await assertWithinCap(a.ctx.tenantId); } catch { useAi = false; }
  }
  let analysis;
  try {
    analysis = await analyzeLandingPage(comp.url, useAi ? {} : { provider: null });
  } catch (e) {
    if (e instanceof SafeFetchError) return json({ error: e.message }, 422);
    return json({ error: "Could not read that page right now. Try again later." }, 502);
  }
  if (aiConfigured() && !useAi) analysis = { ...analysis, ai: "not_used" as const };
  if (analysis.usage) {
    try { await recordUsage({ tenantId: a.ctx.tenantId, userId: a.ctx.userId, provider: analysis.usage.provider, tokensIn: analysis.usage.tokensIn, tokensOut: analysis.usage.tokensOut }, { db: svc }); } catch { /* usage logging must not lose the analysis */ }
  }

  const saved = await insertObservation(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, {
    competitorId: comp.id, source: "landing_page", url: analysis.source_url, observed_at: analysis.observed_at, facts: analysis.facts,
    hypotheses: analysis.hypotheses, recommended_tests: analysis.recommended_tests, unknowns: analysis.unknowns, limitations: analysis.limitations,
    ai_status: analysis.ai, raw_excerpt: analysis.raw_excerpt,
  });
  if (!saved.ok) return json({ error: saved.error }, saved.status);
  return json({ observation: observationView(saved.value), dropped: analysis.dropped }, 201);
}
