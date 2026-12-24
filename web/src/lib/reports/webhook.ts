import type { SupabaseClient } from "@supabase/supabase-js";
import { deriveSecret, signPayload } from "@/lib/revenue/webhook";
import { safePostJson } from "@/lib/safe-fetch/safe-post";
import { check, isUnique } from "./db";

/**
 * Optional outgoing webhook, one per agency.
 *   secret    = HMAC-SHA256(REPORT_WEBHOOK_MASTER_KEY, `report-webhook:${tenant_id}:${secret_version}`)   (derived, never stored)
 *   signature = "sha256=" + hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))
 */
export type WebhookSettings = { url: string | null; enabled: boolean; secret_version: number };
export const MAX_ATTEMPTS = 3;
const STALE_MS = 10 * 60_000;

const masterKey = (): string | null => { const k = process.env.REPORT_WEBHOOK_MASTER_KEY ?? ""; return k.length >= 16 ? k : null; };
export const webhookConfigured = (): boolean => masterKey() !== null;
export function webhookSecret(tenantId: string, version: number): string | null {
  const k = masterKey();
  return k ? deriveSecret(k, `report-webhook:${tenantId}`, version) : null;
}

export async function loadWebhook(svc: SupabaseClient, tenantId: string): Promise<WebhookSettings> {
  const { data, error } = await svc.from("report_webhooks").select("url, enabled, secret_version").eq("tenant_id", tenantId).maybeSingle();
  check(error, "Could not load the webhook.");
  const r = data as Partial<WebhookSettings> | null;
  const v = Number(r?.secret_version);
  return { url: r?.url ?? null, enabled: r?.enabled === true && !!r.url, secret_version: Number.isInteger(v) && v >= 1 ? v : 1 };
}

/** Service role only; the caller has checked the owner. Conditional on the version read, so a rotation is never undone by a second save. */
export async function saveWebhook(svc: SupabaseClient, tenantId: string, patch: { url?: string | null; enabled?: boolean; rotate?: boolean }): Promise<WebhookSettings> {
  for (let i = 0; i < 5; i++) {
    const cur = await loadWebhook(svc, tenantId);
    const url = patch.url === undefined ? cur.url : patch.url;
    const next: WebhookSettings = { url, enabled: (patch.enabled ?? cur.enabled) && !!url, secret_version: cur.secret_version + (patch.rotate ? 1 : 0) };
    const row = { ...next, updated_at: new Date().toISOString() };
    const { data, error } = await svc.from("report_webhooks").update(row).eq("tenant_id", tenantId).eq("secret_version", cur.secret_version).select("tenant_id");
    check(error, "Could not save the webhook.");
    if (Array.isArray(data) && data.length > 0) return next;
    const ins = await svc.from("report_webhooks").insert({ tenant_id: tenantId, ...row });
    if (!ins.error) return next;
    if (!isUnique(ins.error)) check(ins.error, "Could not save the webhook.");
  }
  throw new Error("Could not save the webhook.");
}

export type SummaryRow = { id: string; tenant_id: string; client_id: string; day: string; language: string; body: string; webhook_status: string; webhook_attempts: number; webhook_at: string | null };
type Post = typeof safePostJson;

/**
 * Sends one stored summary. Claims the row first, so two runs at once send it once. A run that dies half way is retried
 * after 10 minutes, so a receiver can, rarely, get the same delivery id twice and should ignore the second one.
 */
export async function deliver(svc: SupabaseClient, row: SummaryRow, now = new Date(), post: Post = safePostJson): Promise<"sent" | "failed" | "skipped"> {
  if (!webhookConfigured() || row.webhook_attempts >= MAX_ATTEMPTS) return "skipped";
  const stale = row.webhook_status === "sending" && now.getTime() - Date.parse(row.webhook_at ?? "") > STALE_MS;
  if (row.webhook_status !== "pending" && row.webhook_status !== "failed" && !stale) return "skipped";
  const hook = await loadWebhook(svc, row.tenant_id);
  if (!hook.enabled || !hook.url) return "skipped";

  const attempts = row.webhook_attempts + 1;
  const { data, error } = await svc.from("daily_summaries").update({ webhook_status: "sending", webhook_attempts: attempts, webhook_at: now.toISOString() })
    .eq("id", row.id).eq("webhook_attempts", row.webhook_attempts).eq("webhook_status", row.webhook_status).select("id");
  if (error || !Array.isArray(data) || data.length === 0) return "skipped";   // another run has it

  let ok = false;
  try {
    const body = JSON.stringify({ event: "daily_summary", delivery_id: row.id, client_id: row.client_id, day: row.day, language: row.language, text: row.body });
    const ts = String(Math.floor(now.getTime() / 1000));
    const status = await post(hook.url, body, {
      "x-report-timestamp": ts, "x-report-delivery": row.id, "x-report-signature": signPayload(webhookSecret(row.tenant_id, hook.secret_version)!, ts, body),
    });
    ok = status >= 200 && status < 300;
  } catch { /* recorded as failed below; the address is never logged */ }
  const saved = await svc.from("daily_summaries").update({ webhook_status: ok ? "sent" : "failed" }).eq("id", row.id).eq("webhook_attempts", attempts);
  if (saved.error) console.error("daily_summaries webhook status not saved");
  return ok ? "sent" : "failed";
}
