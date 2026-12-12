import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { SafeFetchError, validatePublicUrl } from "@/lib/safe-fetch/safe-fetch";
import { aiConfigured } from "@/lib/competitors/ai";
import { ANALYSES_PER_DAY, MAX_COMPETITORS, competitorViews, countAnalysesToday, insertCompetitor, listCompetitors } from "@/lib/competitors/store";
import type { CompetitorsResponse } from "@/lib/competitors/types";

type Ctx = { params: Promise<{ clientId: string }> };

const Body = z.object({ name: z.string().trim().min(1).max(120), url: z.string().trim().min(8).max(2000), notes: z.string().trim().max(1000).optional() });

/** Any member of the agency can read the list. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const body: CompetitorsResponse = {
    competitors: await competitorViews(a.db, a.ctx.tenantId, client.id), ai_available: aiConfigured(),
    analyses_today: await countAnalysesToday(a.db, a.ctx.tenantId, client.id), analyses_per_day: ANALYSES_PER_DAY,
  };
  return json(body);
}

/** Adds a public page to watch. The address is checked here and again on every fetch. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_competitors")) return json({ error: "Your role cannot add competitors." }, 403);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send a name (up to 120 characters) and a web address." }, 400);

  let url: string;
  try {
    const u = validatePublicUrl(parsed.data.url);
    u.hash = "";
    url = u.toString();
  } catch (e) {
    if (e instanceof SafeFetchError) return json({ error: e.message }, 422);
    throw e;
  }
  const existing = await listCompetitors(a.db, a.ctx.tenantId, client.id);
  if (existing.some((c) => c.url === url)) return json({ error: "You already track this address." }, 409);
  if (existing.length >= MAX_COMPETITORS) return json({ error: `You can track up to ${MAX_COMPETITORS} competitors per client. Remove one first.` }, 409);

  const r = await insertCompetitor(createServiceClient(), { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, { name: parsed.data.name, url, notes: parsed.data.notes || null });
  if (!r.ok) return json({ error: r.error }, r.status);
  const c = r.value;
  return json({ competitor: { id: c.id, name: c.name, url: c.url, notes: c.notes, created_at: c.created_at, observation_count: 0, last_observed_at: null } }, 201);
}
