import type { SupabaseClient } from "@supabase/supabase-js";
import { isNotMigrated } from "@/lib/demo/client";
import { STATE_MINUTES } from "./state";
import type { LinkedAccount } from "./types";

type Db = Pick<SupabaseClient, "from">;
export const NOT_SET_UP = "Google Ads is not set up in the database yet. Ask the platform admin to run the database update 022_google_ads.sql.";
export const MAX_GOOGLE_ACCOUNTS = 5;
export class NotSetUpError extends Error { constructor() { super(NOT_SET_UP); this.name = "NotSetUpError"; } }

function check(error: { code?: string; message?: string } | null, what: string): void {
  if (!error) return;
  if (isNotMigrated(error)) throw new NotSetUpError();
  throw new Error(what);
}

/** Service role. Only whether and since when: the stored token is never asked for by the web app. */
export async function connectedAt(svc: Db, tenantId: string): Promise<string | null> {
  const { data, error } = await svc.from("google_connections").select("connected_at").eq("tenant_id", tenantId).maybeSingle();
  check(error, "Could not read the Google connection.");
  return (data as { connected_at?: string } | null)?.connected_at ?? null;
}

export async function saveState(svc: Db, i: { hash: string; tenantId: string; clientId: string; userId: string; now?: Date }): Promise<void> {
  const now = i.now ?? new Date();
  const old = await svc.from("google_oauth_states").delete().lte("expires_at", now.toISOString());
  check(old.error, "Could not start.");
  const { error } = await svc.from("google_oauth_states").insert({
    state_hash: i.hash, tenant_id: i.tenantId, client_id: i.clientId, user_id: i.userId, expires_at: new Date(now.getTime() + STATE_MINUTES * 60_000).toISOString(),
  });
  check(error, "Could not start.");
}

/** Takes the row away in one statement, so a second use of the same address finds nothing. */
export async function takeState(svc: Db, i: { hash: string; tenantId: string; userId: string; now?: Date }): Promise<string | null> {
  const { data, error } = await svc.from("google_oauth_states").delete().eq("state_hash", i.hash).eq("tenant_id", i.tenantId).eq("user_id", i.userId)
    .gte("expires_at", (i.now ?? new Date()).toISOString()).select("client_id");
  check(error, "Could not finish.");
  return (data as { client_id: string }[] | null)?.[0]?.client_id ?? null;
}

/** Google account numbers of one client. Works before update 022 has been run (there are none then). */
export async function googleIds(db: Db, clientId: string): Promise<string[]> {
  const { data, error } = await db.from("client_accounts").select("external_id").eq("client_id", clientId).eq("platform", "google").limit(MAX_GOOGLE_ACCOUNTS);
  if (error) throw new Error("Could not read the Google accounts.");
  return ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
}

export async function linkedAccounts(db: Db, clientId: string): Promise<LinkedAccount[]> {
  const { data, error } = await db.from("client_accounts").select("external_id, account_name, account_currency").eq("client_id", clientId).eq("platform", "google");
  check(error, "Could not read the Google accounts.");
  return ((data ?? []) as { external_id: string; account_name?: string | null; account_currency?: string | null }[])
    .map((r) => ({ customer_id: r.external_id, name: r.account_name ?? null, currency: r.account_currency ?? null }));
}

/** Service role, after the owner check. */
export async function linkAccount(svc: Db, clientId: string, a: { customer_id: string; name: string; currency: string; login_customer_id: string | null }): Promise<void> {
  const { error } = await svc.from("client_accounts").insert({
    client_id: clientId, platform: "google", external_id: a.customer_id, login_customer_id: a.login_customer_id, account_name: a.name.slice(0, 200), account_currency: a.currency,
  });
  check(error, "Could not save the account.");
}

export async function unlinkAccount(svc: Db, clientId: string, customerId: string): Promise<void> {
  const { error } = await svc.from("client_accounts").delete().eq("client_id", clientId).eq("platform", "google").eq("external_id", customerId);
  check(error, "Could not remove the account.");
}

/** After disconnecting: no client of this agency keeps a Google account. */
export async function unlinkAll(svc: Db, tenantId: string): Promise<void> {
  const { data, error } = await svc.from("clients").select("id").eq("tenant_id", tenantId);
  check(error, "Could not read the clients.");
  const ids = ((data ?? []) as { id: string }[]).map((c) => c.id);
  if (ids.length === 0) return;
  const r = await svc.from("client_accounts").delete().in("client_id", ids).eq("platform", "google");
  check(r.error, "Could not remove the accounts.");
}
