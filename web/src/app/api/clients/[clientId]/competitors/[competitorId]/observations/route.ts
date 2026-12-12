import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { LIMITATIONS } from "@/lib/competitors/analyze";
import { getCompetitor, insertObservation, listObservations, observationView } from "@/lib/competitors/store";
import type { Fact } from "@/lib/competitors/types";

type Ctx = { params: Promise<{ clientId: string; competitorId: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client || !UUID_RE.test(p.competitorId)) return notFound();
  const comp = await getCompetitor(a.db, a.ctx.tenantId, client.id, p.competitorId);
  if (!comp) return notFound();
  const rows = await listObservations(a.db, a.ctx.tenantId, client.id, comp.id);
  return json({ observations: rows.map(observationView) });
}

const Body = z.object({
  source: z.enum(["ad_manual", "note"]),
  note: z.string().trim().min(3).max(2000),
  ad_url: z.string().trim().max(500).optional(),
  observed_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  screenshot_description: z.string().trim().max(500).optional(),
});

/**
 * A note typed or pasted by a person (for example ad copy seen in the public Meta Ad Library). Nothing is fetched:
 * the link is only stored as text, so no Ad Library page is scraped.
 */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_competitors")) return json({ error: "Your role cannot add notes." }, 403);
  if (!UUID_RE.test(p.competitorId)) return notFound();
  const comp = await getCompetitor(a.db, a.ctx.tenantId, client.id, p.competitorId);
  if (!comp) return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Write a note of at least 3 characters. A date, if given, must look like 2026-12-31." }, 400);
  const b = parsed.data;

  let adUrl: string | null = null;
  if (b.ad_url) {
    try {
      const u = new URL(b.ad_url);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("scheme");
      adUrl = u.toString().slice(0, 500);
    } catch { return json({ error: "The link must start with http:// or https://." }, 400); }
  }
  const now = new Date();
  let observedAt = now.toISOString();
  if (b.observed_on) {
    const d = new Date(`${b.observed_on}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== b.observed_on) return json({ error: "That date does not exist." }, 400);
    if (d.getTime() > now.getTime() + 86_400_000) return json({ error: "The date cannot be in the future." }, 400);
    observedAt = d.toISOString();
  }

  const facts: Fact[] = [{ id: "manual_note", label: b.source === "ad_manual" ? "Ad copy or details typed in by a person" : "Note typed in by a person", value: b.note }];
  if (adUrl) facts.push({ id: "manual_link", label: "Link given (not opened by this tool)", value: adUrl });
  if (b.screenshot_description) facts.push({ id: "manual_screenshot", label: "Description of a screenshot", value: b.screenshot_description });
  const saved = await insertObservation(createServiceClient(), { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, {
    competitorId: comp.id, source: b.source, url: adUrl, observed_at: observedAt, facts, hypotheses: [], recommended_tests: [],
    unknowns: ["Whether this was typed in correctly. This tool cannot check it.", "The ad budget, targeting, cost per lead or sale and ROAS. These are private.", "Whether this ad is profitable."],
    limitations: LIMITATIONS, ai_status: "not_used", raw_excerpt: null,
  });
  if (!saved.ok) return json({ error: saved.error }, saved.status);
  return json({ observation: observationView(saved.value) }, 201);
}
