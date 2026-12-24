import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/actions/data";
import { monthlyUsage } from "@/lib/usage";

export type PlanUsage = {
  ad_accounts: number | null; ai_tokens_month: number | null; brain_sources: number | null; competitor_analyses_month: number | null;
};

/** Distinct ad account ids across this tenant's clients. One account shared by two clients counts once. Throws on a failed read. */
export async function listAccountIds(db: SupabaseClient, tenantId: string): Promise<Set<string>> {
  const { data: clients, error } = await db.from("clients").select("id").eq("tenant_id", tenantId);
  if (error) throw new Error("Could not read clients.");
  const ids = ((clients ?? []) as { id: string }[]).map((c) => c.id);
  if (ids.length === 0) return new Set();
  const { data, error: e2 } = await db.from("client_accounts").select("external_id").in("client_id", ids).eq("platform", "meta");
  if (e2) throw new Error("Could not read ad accounts.");
  return new Set(((data ?? []) as { external_id: string }[]).map((r) => r.external_id));
}
export const countDistinctAccounts = async (db: SupabaseClient, tenantId: string) => (await listAccountIds(db, tenantId)).size;

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

/** Counts rows in JS (paged) so soft-deleted and non-matching rows can be left out. A missing table or failed read is null, never an error. */
async function countRows(db: SupabaseClient, table: string, tenantId: string, opts: { since?: string; eq?: [string, string]; notDeleted?: boolean } = {}): Promise<number | null> {
  try {
    const cols = ["id", opts.notDeleted ? "deleted_at" : null].filter(Boolean).join(", ");
    const { rows } = await fetchAllRows<{ deleted_at?: string | null }>((from, to) => {
      let q = db.from(table).select(cols).eq("tenant_id", tenantId);
      if (opts.eq) q = q.eq(opts.eq[0], opts.eq[1]);
      if (opts.since) q = q.gte("created_at", opts.since);
      return q.order("id").range(from, to);
    });
    return opts.notDeleted ? rows.filter((r) => r.deleted_at == null).length : rows.length;
  } catch {
    return null;
  }
}

export async function getUsage(db: SupabaseClient, tenantId: string, now = new Date()): Promise<PlanUsage> {
  const since = monthStart(now);
  const [accounts, tokens, brain, analyses] = await Promise.all([
    countDistinctAccounts(db, tenantId).catch(() => null),
    monthlyUsage(tenantId, { db, now }).catch(() => null),
    countRows(db, "brain_sources", tenantId, { notDeleted: true }),
    countRows(db, "competitor_observations", tenantId, { since, eq: ["source", "landing_page"] }),
  ]);
  return { ad_accounts: accounts, ai_tokens_month: tokens, brain_sources: brain, competitor_analyses_month: analyses };
}
