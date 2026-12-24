import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { autopilotEnabled, loadRuns, loadSettings, saveSettings } from "@/lib/autopilot/autopilot";
import { AutopilotBody, type AutopilotResponse } from "@/lib/autopilot/types";

type Ctx = { params: Promise<{ clientId: string }> };
const writesEnabled = () => process.env.META_WRITES_ENABLED === "1";

export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const body: AutopilotResponse = {
    settings: await loadSettings(a.db, client.id),
    runs: await loadRuns(a.db, client.id, 30),
    platform_enabled: autopilotEnabled(),
    writes_enabled: writesEnabled(),
  };
  return json(body);
}

/** Owner only. Going live needs the platform switch and Meta writes on, plus confirm_live in the body. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can change autopilot." }, 403);
  const parsed = AutopilotBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, 400);
  const { confirm_live: _confirm, ...settings } = parsed.data;
  if (settings.mode === "live" && client.is_demo) return json({ error: "The demo client cannot use live mode. Choose Dry run to see what autopilot would do." }, 409);
  if (settings.mode === "live" && !(autopilotEnabled() && writesEnabled())) {
    return json({ error: "Live mode is not available: autopilot or changes in Meta are switched off on this platform." }, 409);
  }
  await saveSettings(createServiceClient(), a.ctx.tenantId, client.id, settings);
  return json(settings);
}
