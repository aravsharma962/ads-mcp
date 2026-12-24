import { json, notFound, UUID_RE } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { getProvider } from "@/lib/ai";
import { assertWithinCap, recordUsage } from "@/lib/usage";
import { gate, NOT_SET_UP } from "@/lib/creative/http";
import { aiConfigured } from "@/lib/competitors/ai";
import { LIMITATIONS } from "@/lib/competitors/analyze";
import { adFacts } from "@/lib/competitors/adlibrary";
import { adView, listAds } from "@/lib/competitors/ad-store";
import { generateInsights } from "@/lib/competitors/insights";
import { getCompetitor, insertObservation, observationView } from "@/lib/competitors/store";

type Ctx = { params: Promise<{ clientId: string; competitorId: string }> };
const burst = createLimiter({ limit: 3, windowMs: 60_000 });

/** Test ideas from the saved ads, made and stored the same way as ideas from a landing page. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_competitors", denied: "Your role cannot make test ideas." });
  if (g instanceof Response) return g;
  const { a, client } = g;
  const { competitorId } = await params;
  const comp = UUID_RE.test(competitorId) ? await getCompetitor(a.db, a.ctx.tenantId, client.id, competitorId) : null;
  if (!comp) return notFound();
  if (!aiConfigured()) return json({ error: "AI is not set up, so test ideas cannot be written for you. The saved ads are still here to read." }, 409);
  const ads = await listAds(a.db, a.ctx.tenantId, client.id, comp.id);
  if (!ads.ok) return json({ error: ads.error }, ads.status);
  if (ads.value === null) return json({ error: NOT_SET_UP }, 409);
  const withText = ads.value.filter((x) => x.ad_text);
  if (withText.length === 0) return json({ error: "Paste some of their ads first." }, 409);
  if (!burst.hit(client.id)) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  try { await assertWithinCap(a.ctx.tenantId); } catch { return json({ error: "The monthly AI limit is used up." }, 429); }

  const facts = adFacts(withText.map(adView));
  let ideas;
  try { ideas = await generateInsights(getProvider(), facts.prompt, facts.text); } catch { return json({ error: "The AI service could not answer right now." }, 502); }
  const svc = createServiceClient();
  if (ideas.usage) {
    try { await recordUsage({ tenantId: a.ctx.tenantId, userId: a.ctx.userId, ...ideas.usage }, { db: svc }); } catch { /* must not lose the ideas */ }
  }
  if (ideas.hypotheses.length + ideas.tests.length === 0) return json({ error: "The AI did not return usable ideas. Try again." }, 502);
  const saved = await insertObservation(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, {
    competitorId: comp.id, source: "ad_manual", url: null, observed_at: new Date().toISOString(), facts: facts.saved, hypotheses: ideas.hypotheses, recommended_tests: ideas.tests,
    unknowns: ["The ad budget, targeting, cost per lead or sale and ROAS. These are private.", "Whether these ads are profitable.", "Whether the pasted text is complete."],
    limitations: LIMITATIONS, ai_status: ideas.ai, raw_excerpt: null,
  });
  if (!saved.ok) return json({ error: saved.error }, saved.status);
  return json({ observation: observationView(saved.value) }, 201);
}
