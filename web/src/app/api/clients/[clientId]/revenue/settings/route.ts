import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { getSettings, saveSettings } from "@/lib/revenue/store";
import { deriveSecret } from "@/lib/revenue/webhook";
import type { RevenueSettingsResponse } from "@/lib/revenue/types";

type Ctx = { params: Promise<{ clientId: string }> };
const FORBIDDEN = () => json({ error: "Only the agency owner can manage revenue feedback." }, 403);
const NO_STORE = { "cache-control": "no-store" };

const PutBody = z.object({ enabled: z.boolean().optional(), rotate: z.literal(true).optional() })
  .strict().refine((v) => v.enabled !== undefined || v.rotate === true, { message: "Nothing to change." });

function webhookUrl(request: Request): string {
  const host = (request.headers.get("x-forwarded-host")?.split(",")[0] ?? request.headers.get("host") ?? new URL(request.url).host).trim();
  const proto = (request.headers.get("x-forwarded-proto")?.split(",")[0] ?? new URL(request.url).protocol.replace(":", "")).trim();
  return `${proto === "http" ? "http" : "https"}://${host}/api/webhooks/entylo`;
}

/** Owner only. The derived signing secret is shown here and nowhere else. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "manage_revenue")) return FORBIDDEN();
  const s = await getSettings(a.db, client.id);
  const master = process.env.ENTYLO_WEBHOOK_MASTER_KEY ?? "";
  const configured = master.length >= 16;
  const body: RevenueSettingsResponse = {
    ...s, webhook_url: webhookUrl(request), configured, secret: configured ? deriveSecret(master, client.id, s.secret_version) : null,
  };
  return json(body, 200, NO_STORE);
}

/** Owner only. { enabled?: boolean, rotate?: true }. Rotating replaces the secret at once; the old one stops working. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "manage_revenue")) return FORBIDDEN();
  const parsed = PutBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send { \"enabled\": true | false } or { \"rotate\": true }." }, 400);
  try {
    const s = await saveSettings(createServiceClient(), a.ctx.tenantId, client.id, parsed.data);
    return json(s, 200, NO_STORE);
  } catch {
    return json({ error: "Could not save the revenue settings." }, 500);
  }
}
