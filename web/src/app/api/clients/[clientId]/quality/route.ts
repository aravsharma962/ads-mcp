import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { computeWindows, eventBounds, fetchPerformance, hubFailure, todayIn } from "@/lib/actions/data";
import { validateRange } from "@/lib/performance";
import { loadMarkedLeads, loadQualityEvents, loadQualityLimit, saveQualityLimit } from "@/lib/quality/data";
import { computeQuality, qualityNote } from "@/lib/quality/quality";
import type { QualityResponse } from "@/lib/quality/types";
import { createServiceClient } from "@/lib/supabase/service";
import type { Role } from "@/lib/tenant";

type Ctx = { params: Promise<{ clientId: string }> };
/** Qualifying a lead takes days, so the default is the last 30 days, not 7. */
const DEFAULT_DAYS = 30;
/** Same rule as Targets: owner, manager and the legacy member may change it. */
const canEdit = (role: Role) => role === "owner" || role === "manager" || role === "member";

/** Any member can read. ?from and ?to are optional. Advice only: nothing here changes pause suggestions. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const sp = new URL(request.url).searchParams;
  const range = sp.has("from") || sp.has("to") ? validateRange(sp.get("from"), sp.get("to")) : computeWindows(DEFAULT_DAYS, todayIn(client.timezone)).recent;
  if (!range) return json({ error: "Choose valid from and to dates (at most 366 days)." }, 400);
  try {
    const bounds = eventBounds(range, client.timezone);
    const [perf, ev, marked, saved] = await Promise.all([
      fetchPerformance(a, client, range, "ad"), loadQualityEvents(a.db, client.id, bounds),
      loadMarkedLeads(a.db, client.id, bounds), loadQualityLimit(a.db, client.id),
    ]);
    const currency = perf.currency || client.currency;
    const ads = perf.rows.map((r) => ({ ad_id: r.ad_id ?? r.id, name: r.name, spend: r.spend }));
    const { rows, unmatched } = computeQuality({ ads, events: ev.events, marks: marked.leads, limit: saved.limit });
    const truncated = ev.truncated || marked.truncated;
    const body: QualityResponse = {
      currency, window: range, ad_account: perf.accounts > 0, limit: saved.limit, limit_available: saved.available, can_edit: canEdit(a.ctx.role),
      // With leads missing from the count an ad would look worse than it is, so say nothing about it.
      rows, unmatched, note: truncated ? null : qualityNote(rows, saved.limit, currency), truncated,
    };
    return json(body);
  } catch (e) {
    return hubFailure(e);
  }
}

const Body = z.object({ max_cost_per_qualified_lead: z.number().finite().positive().max(10_000_000).nullable() }).strict();

export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!canEdit(a.ctx.role)) return json({ error: "You do not have permission to change this limit." }, 403);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter an amount above 0, or leave it empty for no limit." }, 400);
  const limit = parsed.data.max_cost_per_qualified_lead;
  const r = await saveQualityLimit(createServiceClient(), a.ctx.tenantId, client.id, limit);
  if (r === "missing") return json({ error: "This cannot be saved yet. The platform admin needs to run database update 014 first." }, 409);
  if (r === "error") return json({ error: "Could not save the limit. Try again in a moment." }, 500);
  return json({ limit });
}
