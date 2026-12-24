import { z } from "zod";
import { apiContext, json, readJson } from "@/lib/api";
import { NOT_SET_UP, NotSetUpError, dbFailure } from "@/lib/reports/db";
import { loadWebhook, saveWebhook, webhookConfigured, webhookSecret, type WebhookSettings } from "@/lib/reports/webhook";
import { SafeFetchError } from "@/lib/safe-fetch/safe-fetch";
import { validateWebhookUrl } from "@/lib/safe-fetch/safe-post";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

const FORBIDDEN = () => json({ error: "Only the agency owner can manage the webhook." }, 403);
const NO_STORE = { "cache-control": "no-store" };
const Body = z.object({ url: z.string().trim().max(2000).optional(), enabled: z.boolean().optional(), rotate: z.literal(true).optional() })
  .strict().refine((v) => v.url !== undefined || v.enabled !== undefined || v.rotate === true);

const answer = (tenantId: string, s: WebhookSettings) => ({
  set_up: true, configured: webhookConfigured(), url: s.url ?? "", enabled: s.enabled, secret_version: s.secret_version, secret: webhookSecret(tenantId, s.secret_version),
});

/** Owner only. The derived signing secret is shown here and nowhere else. */
export async function GET() {
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return FORBIDDEN();
  try {
    return json(answer(a.ctx.tenantId, await loadWebhook(createServiceClient(), a.ctx.tenantId)), 200, NO_STORE);
  } catch (e) {
    if (e instanceof NotSetUpError) return json({ set_up: false, message: NOT_SET_UP, configured: webhookConfigured(), url: "", enabled: false, secret_version: 1, secret: null }, 200, NO_STORE);
    return json({ error: "Could not load the webhook." }, 500);
  }
}

export async function PUT(request: Request) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return FORBIDDEN();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send an address, on or off, or a request for a new secret." }, 400);
  const { url, enabled, rotate } = parsed.data;
  if (enabled && !webhookConfigured()) return json({ error: "The platform has not set REPORT_WEBHOOK_MASTER_KEY yet, so this cannot be turned on. Ask the platform admin." }, 409);
  if (url) {
    try { validateWebhookUrl(url); } catch (e) { return json({ error: e instanceof SafeFetchError ? e.message : "That is not a valid web address." }, 400); }
  }
  try {
    const s = await saveWebhook(createServiceClient(), a.ctx.tenantId, { url: url === undefined ? undefined : url ? new URL(url).toString() : null, enabled, rotate });
    if (enabled && !s.enabled) return json({ error: "Enter the address first." }, 400);
    return json(answer(a.ctx.tenantId, s), 200, NO_STORE);
  } catch (e) {
    const f = dbFailure(e, "Could not save the webhook.");
    return json({ error: f.error }, f.status);
  }
}
