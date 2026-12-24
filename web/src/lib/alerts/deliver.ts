import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows, todayIn } from "@/lib/actions/data";
import type { Language } from "@/lib/reports/daily-text";
import { loadWebhook, webhookConfigured, webhookSecret } from "@/lib/reports/webhook";
import { signPayload } from "@/lib/revenue/webhook";
import { safePostJson } from "@/lib/safe-fetch/safe-post";
import { check } from "./db";
import type { Facts } from "./evaluate";
import { loadAlertSettings } from "./settings";
import { TelegramError, sendTelegram, telegramConfigured } from "./telegram";
import { alertMessage, type MessageAlert } from "./text";

export const MAX_TRIES = 3;
const DAY_MS = 86_400_000, STALE_MS = 10 * 60_000;
/** Alerts read per run. More than this in one go would not fit in a message anyway; the app shows them all. */
const BATCH = 200;

/** True between the two hours in the given time zone. The same hour twice means there are no quiet hours. */
export function isQuiet(timezone: string, from: number, to: number, now: Date): boolean {
  if (from === to) return false;
  let h: number;
  try { h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC", hour: "2-digit", hourCycle: "h23" }).format(now)); } catch { h = now.getUTCHours(); }
  return from < to ? h >= from && h < to : h >= from || h < to;
}

type Waiting = { id: string; client_id: string; ad_id: string; ad_name: string | null; facts: Facts; proposal: string };
type ClientInfo = { id: string; name: string; timezone: string; is_demo?: boolean };
type Delivery = { id: string; tenant_id: string; client_id: string | null; channel: "telegram" | "webhook"; timezone: string; day: string; language: Language; body: string; status: string; attempts: number; attempt_at: string | null };
export type Sent = { sent: number; failed: number };

const appLink = (): string | null => { try { const u = new URL(process.env.APP_URL ?? ""); return u.protocol === "https:" ? `${u.origin}/clients` : null; } catch { return null; } };

/** Agencies with at least one channel switched on. */
export async function listDeliveryTenants(svc: SupabaseClient): Promise<string[]> {
  const { rows } = await fetchAllRows<{ tenant_id: string; telegram_on: boolean; webhook_on: boolean }>((from, to) =>
    svc.from("alert_settings").select("tenant_id, telegram_on, webhook_on").order("tenant_id").range(from, to));
  return rows.filter((r) => r.telegram_on || r.webhook_on).map((r) => r.tenant_id);
}

/** Groups what is waiting into messages, then sends everything that is due. Held back during quiet hours in the client's time zone. */
export async function deliverForTenant(svc: SupabaseClient, tenantId: string, now: Date, post: typeof safePostJson = safePostJson): Promise<Sent> {
  const out: Sent = { sent: 0, failed: 0 };
  const s = await loadAlertSettings(svc, tenantId);
  const hook = s.webhook_on && webhookConfigured() ? await loadWebhook(svc, tenantId) : null;
  const channels = { telegram: s.telegram_on && telegramConfigured() ? s.telegram_chat : null, webhook: hook?.enabled && hook.url ? hook : null };
  if (!channels.telegram && !channels.webhook) return out;
  const quiet = (tz: string) => isQuiet(tz, s.quiet_from, s.quiet_to, now);
  const since = new Date(now.getTime() - DAY_MS).toISOString();

  // 1. New alerts become messages. One that closed or was seen meanwhile is left out.
  const waiting = await svc.from("alerts").select("id, client_id, ad_id, ad_name, facts, proposal").eq("tenant_id", tenantId).eq("notify", "waiting").eq("status", "open")
    .gte("created_at", since).order("created_at", { ascending: true }).limit(BATCH);
  check(waiting.error, "Could not load the waiting alerts.");
  const rows = (waiting.data ?? []) as Waiting[];
  if (rows.length > 0) {
    const { data, error } = await svc.from("clients").select("*").eq("tenant_id", tenantId).in("id", [...new Set(rows.map((r) => r.client_id))]);
    check(error, "Could not load the clients.");
    const clients = new Map(((data ?? []) as ClientInfo[]).filter((c) => c.is_demo !== true).map((c) => [c.id, c]));    // made-up numbers never leave the app
    const due = rows.filter((r) => { const c = clients.get(r.client_id); return !!c && !quiet(c.timezone); });
    const mine: Waiting[] = [];
    for (let i = 0; i < due.length; i += 100) {
      const part = due.slice(i, i + 100);
      const claimed = await svc.from("alerts").update({ notify: "taken" }).in("id", part.map((r) => r.id)).eq("notify", "waiting").select("id");
      check(claimed.error, "Could not group the alerts.");
      const ids = new Set(((claimed.data ?? []) as { id: string }[]).map((r) => r.id));
      mine.push(...part.filter((r) => ids.has(r.id)));     // the rest belongs to another run
    }
    const messages: Record<string, unknown>[] = [];
    const add = (channel: "telegram" | "webhook", list: Waiting[], timezone: string, clientId: string | null) => {
      const alerts = list.map((r): MessageAlert => ({ client: clients.get(r.client_id)!.name, ad_name: r.ad_name, whole_account: r.ad_id === "", facts: r.facts, proposed: r.proposal === "sent" }));
      messages.push({ tenant_id: tenantId, client_id: clientId, channel, timezone, day: todayIn(timezone, now), language: s.language, body: alertMessage(alerts, s.language, channel === "telegram" ? appLink() : null), status: "pending", attempts: 0, attempt_at: null, created_at: now.toISOString() });
    };
    const group = (by: (r: Waiting) => string) => { const g = new Map<string, Waiting[]>(); for (const r of mine) g.set(by(r), [...(g.get(by(r)) ?? []), r]); return g; };
    if (channels.telegram) for (const [tz, list] of group((r) => clients.get(r.client_id)!.timezone)) add("telegram", list, tz, null);
    if (channels.webhook) for (const [id, list] of group((r) => r.client_id)) add("webhook", list, clients.get(id)!.timezone, id);
    if (messages.length > 0) {
      const { error: failed } = await svc.from("alert_deliveries").insert(messages);
      if (failed) {
        for (let i = 0; i < mine.length; i += 100) await svc.from("alerts").update({ notify: "waiting" }).in("id", mine.slice(i, i + 100).map((r) => r.id));
        check(failed, "Could not save the message.");
      }
    }
  }

  // 2. Send: new messages, and failed ones up to 3 tries in all. Nothing older than a day.
  const open = await svc.from("alert_deliveries").select("*").eq("tenant_id", tenantId).in("status", ["pending", "sending", "failed"]).lte("attempts", MAX_TRIES - 1)
    .gte("created_at", since).order("created_at", { ascending: true }).limit(20);
  check(open.error, "Could not load the messages.");
  await Promise.all(((open.data ?? []) as Delivery[]).map(async (d) => {
    if (!channels[d.channel] || quiet(d.timezone)) return;
    if (d.status === "sending" && now.getTime() - Date.parse(d.attempt_at ?? "") <= STALE_MS) return;
    const attempts = d.attempts + 1;
    const { data, error } = await svc.from("alert_deliveries").update({ status: "sending", attempts, attempt_at: now.toISOString() }).eq("id", d.id).eq("attempts", d.attempts).eq("status", d.status).select("id");
    if (error || !Array.isArray(data) || data.length === 0) return;      // another run has it
    let ok = false, last = attempts;
    try {
      if (d.channel === "telegram") { await sendTelegram(channels.telegram!, d.body); ok = true; }
      else {
        const h = channels.webhook!;
        const body = JSON.stringify({ event: "alert", delivery_id: d.id, client_id: d.client_id, day: d.day, language: d.language, text: d.body });
        const ts = String(Math.floor(now.getTime() / 1000));
        const status = await post(h.url!, body, { "x-report-timestamp": ts, "x-report-delivery": d.id, "x-report-signature": signPayload(webhookSecret(tenantId, h.secret_version)!, ts, body) });
        ok = status >= 200 && status < 300;
      }
    } catch (e) {
      // The bot was blocked or the chat is gone: trying again cannot help. The settings page says so.
      if (e instanceof TelegramError && (e.status === 400 || e.status === 403)) last = MAX_TRIES;
    }
    const saved = await svc.from("alert_deliveries").update({ status: ok ? "sent" : "failed", attempts: last }).eq("id", d.id).eq("attempts", attempts);
    if (saved.error) console.error("alert delivery status was not saved");
    if (ok) out.sent++; else out.failed++;
  }));
  return out;
}

/** The newest message per channel, for the settings page. */
export async function lastDeliveries(svc: SupabaseClient, tenantId: string): Promise<Record<"telegram" | "webhook", { status: string; at: string } | null>> {
  const one = async (channel: string) => {
    const { data, error } = await svc.from("alert_deliveries").select("status, created_at").eq("tenant_id", tenantId).eq("channel", channel).order("created_at", { ascending: false }).limit(1);
    check(error, "Could not load the last messages.");
    const r = ((data ?? []) as { status: string; created_at: string }[])[0];
    return r ? { status: r.status, at: r.created_at } : null;
  };
  const [telegram, webhook] = await Promise.all([one("telegram"), one("webhook")]);
  return { telegram, webhook };
}

/** Messages are kept 30 days, closed alerts 90. */
export async function tidyDeliveries(svc: SupabaseClient, now: Date): Promise<void> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
  const [a, b] = await Promise.all([
    svc.from("alert_deliveries").delete().lte("created_at", before(30)),
    svc.from("alerts").delete().eq("status", "closed").lte("created_at", before(90)),
  ]);
  if (a.error || b.error) console.error("old alerts were not tidied up");
}
