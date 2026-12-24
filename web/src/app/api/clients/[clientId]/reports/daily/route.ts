import { z } from "zod";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { hubFailure } from "@/lib/actions/data";
import { can } from "@/lib/roles/can";
import { createLimiter } from "@/lib/ratelimit";
import { LANGUAGES } from "@/lib/reports/daily-text";
import { ensureDaily, listSummaries, loadDailySettings, saveDailySettings } from "@/lib/reports/daily";
import { NOT_SET_UP, NotSetUpError, dbFailure } from "@/lib/reports/db";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };
const FORBIDDEN = () => json({ error: "Only an owner or manager can change this." }, 403);
const Body = z.object({ daily_enabled: z.boolean(), language: z.enum(LANGUAGES) }).strict();
const perClient = createLimiter({ limit: 10, windowMs: 60 * 60_000 });

export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const base = { can_edit: can(a.ctx.role, "edit_profile"), schedule_ready: !!process.env.CRON_SECRET };
  try {
    const [settings, summaries] = await Promise.all([loadDailySettings(a.db, client.id), listSummaries(a.db, client.id)]);
    return json({ ...base, set_up: true, settings, summaries });
  } catch (e) {
    if (e instanceof NotSetUpError) return json({ ...base, set_up: false, message: NOT_SET_UP, settings: { daily_enabled: false, language: "hinglish" }, summaries: [] });
    return json({ error: "Could not load the daily summaries." }, 500);
  }
}

/** Owner or manager. Whether to write a summary every morning, and in which language. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return FORBIDDEN();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose on or off, and Hinglish or English." }, 400);
  try {
    await saveDailySettings(createServiceClient(), a.ctx.tenantId, client.id, parsed.data);
    return json({ settings: parsed.data });
  } catch (e) {
    const f = dbFailure(e, "Could not save this.");
    return json({ error: f.error }, f.status);
  }
}

/** Owner or manager. Writes yesterday's summary now if it is not there yet. Sends nothing by itself. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return FORBIDDEN();
  if (!perClient.hit(client.id)) return json({ error: "Too many tries. Wait an hour and try again." }, 429);
  try {
    const { language } = await loadDailySettings(a.db, client.id);
    const r = await ensureDaily(createServiceClient(), client, language);
    if (!r) return json({ error: "Connect an ad account first." }, 409);
    return json({ created: r.created, day: r.row.day }, r.created ? 201 : 200);
  } catch (e) {
    return e instanceof NotSetUpError ? json({ error: NOT_SET_UP }, 503) : hubFailure(e);
  }
}
