import { z } from "zod";
import { NOT_SET_UP, NotSetUpError } from "@/lib/alerts/db";
import { lastDeliveries } from "@/lib/alerts/deliver";
import { owner, problem } from "@/lib/alerts/http";
import { loadAlertSettings, saveAlertSettings } from "@/lib/alerts/settings";
import { telegramConfigured } from "@/lib/alerts/telegram";
import type { AlertSettingsResponse } from "@/lib/alerts/types";
import { json, readJson } from "@/lib/api";
import { LANGUAGES } from "@/lib/reports/daily-text";
import { loadWebhook, webhookConfigured } from "@/lib/reports/webhook";
import { createServiceClient } from "@/lib/supabase/service";

const Hour = z.number().int().min(0).max(23);
const Body = z.object({ language: z.enum(LANGUAGES), quiet_from: Hour, quiet_to: Hour, telegram_on: z.boolean(), webhook_on: z.boolean() }).partial().strict().refine((v) => Object.keys(v).length > 0);

const hookReady = async (tenantId: string): Promise<boolean> => {
  if (!webhookConfigured()) return false;
  try { return (await loadWebhook(createServiceClient(), tenantId)).enabled; } catch { return false; }       // migration 015 may be missing
};

/** Owner only. Says whether a chat is linked, never which one. */
export async function GET(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  const svc = createServiceClient();
  const base = { schedule_ready: !!process.env.CRON_SECRET };
  try {
    const [s, last, hook] = await Promise.all([loadAlertSettings(svc, a.ctx.tenantId), lastDeliveries(svc, a.ctx.tenantId), hookReady(a.ctx.tenantId)]);
    return json({
      ...base, set_up: true, language: s.language, quiet_from: s.quiet_from, quiet_to: s.quiet_to,
      telegram: { available: telegramConfigured(), linked: s.telegram_chat !== null, on: s.telegram_on, last: last.telegram },
      webhook: { available: hook, on: s.webhook_on, last: last.webhook },
    } satisfies AlertSettingsResponse, 200, { "cache-control": "no-store" });
  } catch (e) {
    if (!(e instanceof NotSetUpError)) return json({ error: "Could not load the alert settings." }, 500);
    return json({
      ...base, set_up: false, message: NOT_SET_UP, language: "hinglish", quiet_from: 21, quiet_to: 8,
      telegram: { available: telegramConfigured(), linked: false, on: false, last: null }, webhook: { available: false, on: false, last: null },
    } satisfies AlertSettingsResponse);
  }
}

export async function PUT(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose a language, two hours from 0 to 23, or on and off." }, 400);
  const svc = createServiceClient();
  try {
    const cur = await loadAlertSettings(svc, a.ctx.tenantId);
    if (parsed.data.telegram_on && !cur.telegram_chat) return json({ error: "Connect a Telegram chat first." }, 409);
    if (parsed.data.webhook_on && !(await hookReady(a.ctx.tenantId))) return json({ error: "Turn on the connection to your other tool first, under Report branding." }, 409);
    await saveAlertSettings(svc, a.ctx.tenantId, parsed.data);
    return json({ ok: true });
  } catch (e) {
    return problem(e, "Could not save the alert settings.");
  }
}
