import { z } from "zod";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { hubFailure } from "@/lib/actions/data";
import type { ReportResponse } from "@/lib/actions/types";
import { createLimiter } from "@/lib/ratelimit";
import { MAX_STEPS, MAX_STEP_CHARS, toClientReport } from "@/lib/reports/client-report";
import { dbFailure } from "@/lib/reports/db";
import { LINK_DAYS, MAX_ACTIVE_LINKS, createLink, listLinks } from "@/lib/reports/links";
import { loadReport } from "@/lib/reports/load";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };
const FORBIDDEN = () => json({ error: "Only the agency owner can share reports." }, 403);
const NO_STORE = { "cache-control": "no-store" };
const Body = z.object({
  days: z.union(LINK_DAYS.map((d) => z.literal(d))),
  next_steps: z.array(z.string().trim().min(1).max(MAX_STEP_CHARS)).max(MAX_STEPS).default([]),
  include_google: z.boolean().default(true),
}).strict();
const perTenant = createLimiter({ limit: 30, windowMs: 60 * 60_000 });

/** Owner only. Links that still work. The address itself is shown once, when the link is made. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return FORBIDDEN();
  try {
    return json({ links: await listLinks(createServiceClient(), a.ctx.tenantId, client.id) }, 200, NO_STORE);
  } catch (e) {
    const f = dbFailure(e, "Could not load the links.");
    return json({ error: f.error }, f.status);
  }
}

/** Owner only. Works the report out again on the server and freezes it; only the "what next" lines come from the browser. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return FORBIDDEN();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: `Choose 7, 30 or 90 days, and write at most ${MAX_STEPS} steps of ${MAX_STEP_CHARS} characters.` }, 400);
  if (!perTenant.hit(a.ctx.tenantId)) return json({ error: "Too many links made in the last hour. Try again later." }, 429);

  let report: ReportResponse;
  try { report = await loadReport(a, client); } catch (e) { return hubFailure(e); }
  if (report.ad_account === false) return json({ error: "Connect an ad account first. There is nothing to share yet." }, 409);
  try {
    const made = await createLink(createServiceClient(), {
      tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId, report: toClientReport(report, parsed.data.next_steps, parsed.data.include_google), days: parsed.data.days,
    });
    if (made === "limit") return json({ error: `This client already has ${MAX_ACTIVE_LINKS} working links. Stop one first.` }, 409);
    return json({ path: `/r/${made.token}`, link: made.link }, 201, NO_STORE);
  } catch (e) {
    const f = dbFailure(e, "Could not make the link.");
    return json({ error: f.error }, f.status);
  }
}
