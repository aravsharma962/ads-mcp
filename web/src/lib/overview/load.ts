import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import type { Noun } from "@/lib/alerts/rules";
import { resultLabel } from "@/lib/actions/verdicts";
import { normalizeBusinessType } from "@/lib/metrics";
import { isMissingTable } from "@/lib/reports/db";
import { demoSnapshot, type Snapshot } from "./checks";
import { STATES, type OverviewRow, type Problem } from "./types";

type SnapRow = Partial<Snapshot> & { client_id: string; problem: Problem | null; open_alerts: number; checked_at: string | null };
const num = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

function toRow(c: ClientRow, s: SnapRow | undefined): OverviewRow {
  const state = s?.checked_at && (STATES as readonly unknown[]).includes(s.state) ? s.state! : "not_checked";
  return {
    id: c.id, name: c.name, currency: s?.currency || c.currency, demo: c.is_demo === true, state,
    noun: s?.result_label ?? (resultLabel(normalizeBusinessType(c.business_type)) as Noun),
    spend: num(s?.spend), results: num(s?.results), cost: num(s?.cost), limit: num(s?.cost_limit),
    problem: s?.problem ?? null, open_alerts: s?.open_alerts ?? 0, checked_at: s?.checked_at ?? null,
  };
}

/** Higher needs a look sooner. Costs are compared as a multiple of the target, never as money, so currencies never mix. */
export function urgency(r: OverviewRow): number {
  if (r.demo) return -1;
  const ratio = r.limit && r.limit > 0 ? (r.cost ?? r.spend ?? 0) / r.limit : 0;
  const alert = Math.min(r.open_alerts, 9) / 100;
  if (r.state === "over_target") return 100 + ratio + alert;
  if (r.state === "no_results") return (ratio >= 1 ? 100 + ratio : 60) + alert;
  if (r.problem) return 90 + alert;
  if (r.open_alerts > 0) return 70 + alert;
  return { no_spend: 55, no_target: 50, not_checked: 45, not_connected: 40, on_target: 10 }[r.state];
}

/** The Clients page. Two quick reads, never Meta. `setUp` is false until migration 020 has been run; the list still shows. */
export async function loadOverview(db: SupabaseClient, tenantId: string, now = new Date()): Promise<{ rows: OverviewRow[]; setUp: boolean }> {
  const [clients, snaps] = await Promise.all([
    db.from("clients").select("*").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(1000),     // every column, so the page still loads before migration 017 adds is_demo
    db.from("client_snapshots").select("*").eq("tenant_id", tenantId).limit(1000),
  ]);
  if (clients.error) throw new Error("Could not load the clients.");
  const setUp = !isMissingTable(snaps.error);
  const byId = new Map(((snaps.data ?? []) as SnapRow[]).map((s) => [s.client_id, s]));
  const rows = await Promise.all(((clients.data ?? []) as ClientRow[]).map(async (c) => {
    let s = byId.get(c.id);
    if (c.is_demo === true && !s?.checked_at) {
      // The demo has numbers from the first minute, without a check.
      try { s = { open_alerts: 0, ...s, ...(await demoSnapshot(db, { ...c, business_type: normalizeBusinessType(c.business_type) }, now)), client_id: c.id, problem: null, checked_at: now.toISOString() }; } catch { /* shown as not checked */ }
    }
    return toRow(c, s);
  }));
  return { rows: rows.sort((a, b) => urgency(b) - urgency(a) || a.name.localeCompare(b.name)), setUp };
}
