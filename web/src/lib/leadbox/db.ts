import type { SupabaseClient } from "@supabase/supabase-js";
import { isNotMigrated } from "@/lib/demo/client";

export const NOT_SET_UP = "The lead inbox is not set up in the database yet. Ask the platform admin to run migration 021_lead_inbox.sql.";
export const NO_KEY = "The lead inbox is switched off because LEADS_ENC_KEY is not set correctly. The agency owner can see how to turn it on in the inbox.";
type Err = { code?: string; message?: string } | null | undefined;

/** Thrown when migration 021 has not been run. */
export class NotSetUpError extends Error { constructor() { super(NOT_SET_UP); this.name = "NotSetUpError"; } }

/** Throws on any database error. The database's own words are dropped: they can quote a row. */
export function check(e: Err): void {
  if (!e) return;
  if (isNotMigrated(e)) throw new NotSetUpError();
  throw new Error("lead inbox database error");
}

export type LeadSettings = { keep_days: number; share_with_meta: boolean };
export async function loadLeadSettings(svc: SupabaseClient, clientId: string): Promise<LeadSettings> {
  const { data, error } = await svc.from("lead_inbox_settings").select("keep_days, share_with_meta").eq("client_id", clientId).maybeSingle();
  check(error);
  const r = data as { keep_days?: unknown; share_with_meta?: unknown } | null;
  const n = Number(r?.keep_days);
  return { keep_days: Number.isInteger(n) && n >= 30 && n <= 365 ? n : 180, share_with_meta: r?.share_with_meta === true };
}

export async function metaAccounts(svc: SupabaseClient, clientId: string): Promise<string[]> {
  const { data, error } = await svc.from("client_accounts").select("external_id").eq("client_id", clientId).eq("platform", "meta");
  check(error);
  return ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
}
