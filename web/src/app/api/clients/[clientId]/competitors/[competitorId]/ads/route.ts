import { z } from "zod";
import { json, notFound, readJson, UUID_RE } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { NOT_SET_UP, gate } from "@/lib/creative/http";
import { aiConfigured } from "@/lib/competitors/ai";
import { AD_FORMATS, MAX_PASTE, parseAdLibrary, type AdsResponse } from "@/lib/competitors/adlibrary";
import { adView, insertAds, listAds } from "@/lib/competitors/ad-store";
import { getCompetitor } from "@/lib/competitors/store";

type Ctx = { params: Promise<{ clientId: string; competitorId: string }> };
const MAX_SAVED = 500;

export async function GET(request: Request, { params }: Ctx) {
  const g = await gate(request, params);
  if (g instanceof Response) return g;
  const { competitorId } = await params;
  const comp = UUID_RE.test(competitorId) ? await getCompetitor(g.a.db, g.a.ctx.tenantId, g.client.id, competitorId) : null;
  if (!comp) return notFound();
  const r = await listAds(g.a.db, g.a.ctx.tenantId, g.client.id, comp.id);
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: AdsResponse = { set_up: r.value !== null, ads: (r.value ?? []).map(adView), ai_available: aiConfigured() };
  return json(body);
}

const Body = z.object({ text: z.string().trim().min(20).max(MAX_PASTE), format: z.enum(AD_FORMATS).default("unknown") }).strict();

/** Text a person copied from the Ad Library. It is only read here; no page is opened. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await gate(request, params, { mutate: true, cap: "write_competitors", denied: "Your role cannot add competitor notes." });
  if (g instanceof Response) return g;
  const { competitorId } = await params;
  const comp = UUID_RE.test(competitorId) ? await getCompetitor(g.a.db, g.a.ctx.tenantId, g.client.id, competitorId) : null;
  if (!comp) return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Paste the text of the page, up to 100,000 characters." }, 400);
  const found = parseAdLibrary(parsed.data.text, parsed.data.format);
  if (found.ads.length === 0) return json({ error: "No ads were found in this text. Copy the page so that it includes the lines \"Library ID\" and \"Sponsored\"." }, 422);
  const have = await listAds(g.a.db, g.a.ctx.tenantId, g.client.id, comp.id);
  if (!have.ok) return json({ error: have.error }, have.status);
  if (have.value === null) return json({ error: NOT_SET_UP }, 409);
  const keys = new Set(have.value.map((a) => a.dedupe_key));
  const fresh = found.ads.filter((a) => !keys.has(a.dedupe_key));
  if (keys.size + fresh.length > MAX_SAVED) return json({ error: `Up to ${MAX_SAVED} ads can be kept per competitor.` }, 409);
  const r = await insertAds(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId }, comp.id, fresh);
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ added: r.value.added, already_saved: found.ads.length - fresh.length + r.value.known + found.repeated, left_out: found.cut }, 201);
}
