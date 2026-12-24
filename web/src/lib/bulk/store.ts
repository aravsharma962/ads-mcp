import type { SupabaseClient } from "@supabase/supabase-js";
import { isNotMigrated } from "@/lib/demo/client";
import { nextItem } from "./order";
import { plannedAds, type BulkPlan } from "./plan";
import type { ItemKind, ItemStatus, ItemView, JobStatus, JobSummary, JobView } from "./types";

/** Bulk job rows. Writes use the service role passed in by the route after its owner check; every query filters by tenant and client. */
export type Db = SupabaseClient;
export type Who = { tenantId: string; clientId: string };
export type Fail = { ok: false; status: number; error: string };
export type Result<T> = { ok: true; value: T } | Fail;
export const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
export const NOT_SET_UP = "Saving is not set up yet. Ask the platform admin to run the database update 018_bulk_ads.sql.";
export const DB_DOWN = "Could not reach the saved data. Try again.";
export const GONE = "This run was not found. Reload the page.";
const MAX_OPEN_DRAFTS = 30, LIST = 30;

export type JobRow = {
  id: string; tenant_id: string; client_id: string; name: string; status: JobStatus; plan: BulkPlan; account: string | null;
  campaign_id: string | null; ad_set_id: string | null; ads_total: number; ads_done: number; fail_streak: number; stop_reason: string | null;
  warm_at: string | null; created_at: string; updated_at: string; started_at: string | null;
};
export type ItemRow = {
  id: string; job_id: string; position: number; kind: ItemKind; media_kind: "image"; picture_no: number | null; text_no: number | null; name: string;
  status: ItemStatus; meta_id: string | null; reused: boolean; error: string | null; claim_id: string | null; claimed_at: string | null; finished_at: string | null;
};

const summary = (j: JobRow): JobSummary => ({
  id: j.id, name: j.name, status: j.status, ads_total: j.ads_total, ads_done: j.ads_done, created_at: j.created_at, started_at: j.started_at ?? null, has_ad_set: !!j.ad_set_id,
});
const itemView = (i: ItemRow): ItemView => ({ id: i.id, kind: i.kind, picture_no: i.picture_no, text_no: i.text_no, name: i.name, status: i.status, meta_id: i.meta_id ?? null, error: i.error ?? null, reused: !!i.reused });
/** Uploaded pictures do not count: they are not campaigns or ads, and sending the same one again gives the same picture. */
export const madeSomething = (items: ItemRow[]) => items.some((i) => i.status === "working" || (i.kind !== "image" && !i.reused && (i.status === "done" || i.status === "check")));

export function jobView(j: JobRow, items: ItemRow[]): JobView {
  const again = items.map((i) => (i.status === "failed" ? { ...i, status: "pending" as const } : i));
  return {
    ...summary(j), plan: j.plan, account: j.account ?? null, campaign_id: j.campaign_id ?? null, ad_set_id: j.ad_set_id ?? null, stop_reason: j.stop_reason ?? null,
    items: items.map(itemView),
    can_continue: j.status === "stopped" && (items.length === 0 || nextItem(again) !== null),
    can_reopen: (j.status === "stopped" || j.status === "cancelled") && !madeSomething(items),
  };
}

/** value null = the tables do not exist yet. */
export async function listJobs(db: Db, w: Who): Promise<Result<JobSummary[] | null>> {
  const { data, error } = await db.from("bulk_jobs").select("id, name, status, ads_total, ads_done, created_at, started_at, ad_set_id")
    .eq("tenant_id", w.tenantId).eq("client_id", w.clientId).order("created_at", { ascending: false }).limit(LIST);
  if (error) return isNotMigrated(error) ? { ok: true, value: null } : fail(500, DB_DOWN);
  return { ok: true, value: ((data ?? []) as JobRow[]).map(summary) };
}

export async function loadJob(db: Db, w: Who, id: string): Promise<Result<{ job: JobRow; items: ItemRow[] }>> {
  const [j, i] = await Promise.all([
    db.from("bulk_jobs").select("*").eq("id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId).maybeSingle(),
    db.from("bulk_items").select("*").eq("job_id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId).order("position", { ascending: true }).limit(200),
  ]);
  if (j.error || i.error) return isNotMigrated(j.error ?? i.error) ? fail(409, NOT_SET_UP) : fail(500, DB_DOWN);
  if (!j.data) return fail(404, GONE);
  return { ok: true, value: { job: j.data as JobRow, items: (i.data ?? []) as ItemRow[] } };
}

const planCols = (plan: BulkPlan, now: Date) => ({ name: plan.campaign_name.trim(), plan, ads_total: Math.min(50, plannedAds(plan).filter((a) => a.on).length), updated_at: now.toISOString() });

export async function createDraft(svc: Db, w: Who, userId: string | null, plan: BulkPlan, now: Date): Promise<Result<JobRow>> {
  // Read first: for a write to a missing table PostgREST answers with an empty error, which says nothing.
  const open = await svc.from("bulk_jobs").select("id").eq("tenant_id", w.tenantId).eq("client_id", w.clientId).eq("status", "draft").limit(MAX_OPEN_DRAFTS);
  if (open.error) return isNotMigrated(open.error) ? fail(409, NOT_SET_UP) : fail(500, DB_DOWN);
  if ((open.data ?? []).length >= MAX_OPEN_DRAFTS) return fail(409, `This client has ${MAX_OPEN_DRAFTS} drafts, which is the limit. Delete some first.`);
  const { data, error } = await svc.from("bulk_jobs").insert({
    tenant_id: w.tenantId, client_id: w.clientId, status: "draft", created_by: userId, created_at: now.toISOString(), ads_done: 0, fail_streak: 0, ...planCols(plan, now),
  }).select("*").single();
  return error || !data ? fail(500, DB_DOWN) : { ok: true, value: data as JobRow };
}

/** Only while it is a draft: the plan of a started run never changes. */
export async function saveDraft(svc: Db, w: Who, id: string, plan: BulkPlan, now: Date): Promise<Result<JobRow>> {
  const { data, error } = await svc.from("bulk_jobs").update(planCols(plan, now)).eq("id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId).eq("status", "draft").select("*");
  if (error) return isNotMigrated(error) ? fail(409, NOT_SET_UP) : fail(500, DB_DOWN);
  const row = (data ?? [])[0] as JobRow | undefined;
  return row ? { ok: true, value: row } : fail(409, "This run was already started or deleted, so the plan cannot change. Reload the page.");
}

export async function deleteDraft(svc: Db, w: Who, id: string): Promise<Result<true>> {
  const { data, error } = await svc.from("bulk_jobs").delete().eq("id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId).eq("status", "draft").select("id");
  if (error) return isNotMigrated(error) ? fail(409, NOT_SET_UP) : fail(500, DB_DOWN);
  return (data ?? []).length ? { ok: true, value: true } : fail(409, "Only a draft can be deleted.");
}
