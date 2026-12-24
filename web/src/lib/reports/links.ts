import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientReport } from "./client-report";
import { check } from "./db";
import { SnapshotSchema, readSnapshot } from "./snapshot";

export const LINK_DAYS = [7, 30, 90] as const;
export const MAX_ACTIVE_LINKS = 10;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const DAY = 86_400_000;

export type LinkRow = { id: string; created_at: string; expires_at: string; revoked_at: string | null; period_from: string; period_to: string };
const COLS = "id, created_at, expires_at, revoked_at, period_from, period_to";

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Links that still work, newest first. Service role: members cannot read this table. */
export async function listLinks(svc: SupabaseClient, tenantId: string, clientId: string, now = new Date()): Promise<LinkRow[]> {
  const { data, error } = await svc.from("report_links").select(COLS).eq("tenant_id", tenantId).eq("client_id", clientId)
    .gte("expires_at", now.toISOString()).order("created_at", { ascending: false }).limit(100);
  check(error, "Could not load the links.");
  return ((data ?? []) as LinkRow[]).filter((l) => l.revoked_at === null)
    .map((l) => ({ id: l.id, created_at: l.created_at, expires_at: l.expires_at, revoked_at: l.revoked_at, period_from: l.period_from, period_to: l.period_to }));
}

/** Saves a frozen report. The token is returned once and never stored. "limit" means too many working links. */
export async function createLink(svc: SupabaseClient, i: { tenantId: string; clientId: string; userId: string; report: ClientReport; days: number; now?: Date }): Promise<{ token: string; link: LinkRow } | "limit"> {
  const now = i.now ?? new Date();
  const snapshot = SnapshotSchema.parse(i.report);
  if ((await listLinks(svc, i.tenantId, i.clientId, now)).length >= MAX_ACTIVE_LINKS) return "limit";
  // Expired links can never open again, so their numbers are not kept.
  await svc.from("report_links").update({ snapshot: null }).eq("tenant_id", i.tenantId).eq("client_id", i.clientId).lte("expires_at", now.toISOString());
  const token = newToken();
  const row = {
    tenant_id: i.tenantId, client_id: i.clientId, token_hash: hashToken(token), snapshot, period_from: snapshot.period.from, period_to: snapshot.period.to,
    created_by: i.userId, created_at: now.toISOString(), expires_at: new Date(now.getTime() + i.days * DAY).toISOString(), revoked_at: null,
  };
  const { data, error } = await svc.from("report_links").insert(row).select(COLS).single();
  if (error && /report_links_limit/.test(error.message ?? "")) return "limit";   // the database has the last word
  check(error, "Could not save the link.");
  const l = data as LinkRow;
  return { token, link: { id: l.id, created_at: l.created_at, expires_at: l.expires_at, revoked_at: l.revoked_at, period_from: l.period_from, period_to: l.period_to } };
}

/** Stops a link at once and drops its numbers. False when there is no such link for this client. */
export async function revokeLink(svc: SupabaseClient, tenantId: string, clientId: string, id: string): Promise<boolean> {
  const { data, error } = await svc.from("report_links").update({ revoked_at: new Date().toISOString(), snapshot: null })
    .eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).select("id");
  check(error, "Could not stop the link.");
  return Array.isArray(data) && data.length > 0;
}

/** The frozen report behind a token. Wrong, expired, revoked, damaged and failed all give the same null. */
export async function openLink(svc: SupabaseClient, token: string, now = new Date()): Promise<ClientReport | null> {
  if (!TOKEN_RE.test(token)) return null;
  try {
    const { data, error } = await svc.from("report_links").select("snapshot, expires_at, revoked_at").eq("token_hash", hashToken(token)).maybeSingle();
    if (error || !data) return null;
    const r = data as { snapshot: unknown; expires_at: string; revoked_at: string | null };
    const until = Date.parse(r.expires_at);
    if (r.revoked_at !== null || !Number.isFinite(until) || until <= now.getTime()) return null;
    return readSnapshot(r.snapshot);
  } catch {
    return null;
  }
}
