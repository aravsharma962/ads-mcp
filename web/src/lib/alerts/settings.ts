import type { SupabaseClient } from "@supabase/supabase-js";
import type { Language } from "@/lib/reports/daily-text";
import { check } from "./db";
import { hashCode, newCode, readCodes, sendTelegram } from "./telegram";

/** Service role only. The chat id stays on the server: the browser only learns whether a chat is linked. */
export type AlertSettings = { language: Language; quiet_from: number; quiet_to: number; telegram_on: boolean; telegram_chat: string | null; webhook_on: boolean };
export const LINK_TTL_MS = 15 * 60_000;

const hour = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23 ? (v as number) : d);

export async function loadAlertSettings(svc: SupabaseClient, tenantId: string): Promise<AlertSettings> {
  const { data, error } = await svc.from("alert_settings").select("language, quiet_from, quiet_to, telegram_on, telegram_chat, webhook_on").eq("tenant_id", tenantId).maybeSingle();
  check(error, "Could not load the alert settings.");
  const r = data as Partial<AlertSettings> | null;
  return {
    language: r?.language === "english" ? "english" : "hinglish", quiet_from: hour(r?.quiet_from, 21), quiet_to: hour(r?.quiet_to, 8),
    telegram_on: r?.telegram_on === true && !!r.telegram_chat, telegram_chat: r?.telegram_chat ?? null, webhook_on: r?.webhook_on === true,
  };
}

type Patch = Partial<Omit<AlertSettings, "telegram_chat">> & { telegram_chat?: null; link_code_hash?: string | null; link_expires_at?: string | null };
async function save(svc: SupabaseClient, tenantId: string, patch: Patch): Promise<void> {
  const { error } = await svc.from("alert_settings").upsert({ tenant_id: tenantId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "tenant_id" });
  check(error, "Could not save the alert settings.");
}
/** The caller has checked the owner. Fields left out keep their value. */
export const saveAlertSettings = (svc: SupabaseClient, tenantId: string, patch: Partial<Omit<AlertSettings, "telegram_chat">>) => save(svc, tenantId, patch);

/** A new one-time code. Only its SHA-256 is stored. The chat linked before keeps working until the new one is confirmed. */
export async function startLink(svc: SupabaseClient, tenantId: string, now: Date): Promise<string> {
  const code = newCode();
  await save(svc, tenantId, { link_code_hash: hashCode(code), link_expires_at: new Date(now.getTime() + LINK_TTL_MS).toISOString() });
  return code;
}

const HELLO = { hinglish: "Jud gaya. Ab ads ke alerts yahin aayenge.", english: "Connected. Alerts about your ads will come here." };

/** Looks for sent codes and links each to the agency that asked for it. True when this agency's code was among them. */
export async function finishLink(svc: SupabaseClient, tenantId: string, now: Date): Promise<boolean> {
  let mine = false;
  await readCodes(async ({ hash, chat }) => {
    const { data, error } = await svc.from("alert_settings")
      .update({ telegram_chat: chat, telegram_on: true, link_code_hash: null, link_expires_at: null, updated_at: now.toISOString() })
      .eq("link_code_hash", hash).gte("link_expires_at", now.toISOString()).select("tenant_id, language");
    check(error, "Could not save the Telegram chat.");
    const row = ((data ?? []) as { tenant_id: string; language: string }[])[0];
    if (!row) return;                                     // an old, used or unknown code
    if (row.tenant_id === tenantId) mine = true;
    try { await sendTelegram(chat, HELLO[row.language === "english" ? "english" : "hinglish"]); } catch { /* linked anyway; the next alert shows whether it works */ }
  });
  return mine;
}

export const unlink = (svc: SupabaseClient, tenantId: string) => save(svc, tenantId, { telegram_chat: null, telegram_on: false, link_code_hash: null, link_expires_at: null });
