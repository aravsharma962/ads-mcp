import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { getImage, publicLink } from "@/lib/creative/image-store";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { NOT_ENABLED, extractId, launchEnabled } from "@/lib/launch/launch";
import {
  UNKNOWN, WAKE_CALL, adCall, adsetCall, campaignCall, clientProblem, creativeCall, extractHash, imageCall, ownsMetaAccount, readError, readSetup,
  type Call, type Outcome,
} from "./calls";
import { nextItem, needs } from "./order";
import { MAX_ADS, needsReview, plannedAds, withSetupOf, type BulkPlan } from "./plan";
import { DB_DOWN, fail, jobView, loadJob, madeSomething, type Db, type Fail, type ItemRow, type JobRow, type Result, type Who } from "./store";
import type { ItemKind, JobResponse } from "./types";

/**
 * Runs a bulk job one request to Meta at a time. The browser asks for the next step; closing the tab only stops the asking.
 * Every step is claimed in the database before anything is sent. A claimed step is sent once: without a clear answer it
 * becomes "check" and only a person can say what happened to it.
 */
type A = { ctx: { tenantId: string; userId: string | null }; db: SupabaseClient };
type Answer = { ok: true; body: JobResponse } | Fail;

export const MAX_STREAK = 3;
/** A step takes at most 60 seconds. One that is still open after this long has crashed. */
export const STALE_MS = 5 * 60_000;
/** The builder may fall asleep when it is not used. */
const WARM_MS = 10 * 60_000;
const NAME: Record<ItemKind, string> = { image: "picture", campaign: "campaign", adset: "ad set", creative: "ad content", ad: "ad" };

const whoOf = (a: A, client: ClientRow): Who => ({ tenantId: a.ctx.tenantId, clientId: client.id });
const off = (client: ClientRow): Fail | null => (isDemo(client) ? fail(409, DEMO_BLOCKED) : launchEnabled() ? null : fail(409, NOT_ENABLED));
const jobs = (svc: Db, w: Who, id: string, patch: Record<string, unknown>, now: Date) =>
  svc.from("bulk_jobs").update({ ...patch, updated_at: now.toISOString() }).eq("id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId);
const itemsOf = (svc: Db, w: Who, jobId: string, patch: Record<string, unknown>) =>
  svc.from("bulk_items").update(patch).eq("job_id", jobId).eq("tenant_id", w.tenantId).eq("client_id", w.clientId);

async function show(svc: Db, w: Who, id: string, extra: Omit<JobResponse, "job"> = {}): Promise<Answer> {
  const r = await loadJob(svc, w, id);
  return r.ok ? { ok: true, body: { job: jobView(r.value.job, r.value.items), ...extra } } : r;
}

/** One row per request to Meta: pictures, campaign, ad set, then each ad right after its content, so a cancelled run leaves whole ads. */
export function planItems(p: BulkPlan, made?: { campaign_id: string; ad_set_id: string }) {
  type New = Pick<ItemRow, "kind" | "name" | "picture_no" | "text_no" | "status" | "meta_id" | "reused">;
  const row = (kind: ItemKind, name: string, picture_no: number | null = null, text_no: number | null = null, meta_id: string | null = null): New =>
    ({ kind, name: name.trim().slice(0, 200), picture_no, text_no, status: meta_id ? "done" : "pending", meta_id, reused: !!meta_id });
  const ads = plannedAds(p).filter((x) => x.on);
  const pictures = [...new Set(ads.map((x) => x.picture_no))];
  return [
    ...pictures.map((n) => row("image", `Picture ${n}`, n)),
    row("campaign", p.campaign_name, null, null, made?.campaign_id), row("adset", p.adset_name, null, null, made?.ad_set_id),
    ...ads.flatMap((x) => [row("creative", x.name, x.picture_no, x.text_no), row("ad", x.name, x.picture_no, x.text_no)]),
  ].map((r, position) => ({ ...r, position, media_kind: "image" as const }));
}

/** Writes the steps of a started job. Safe to call twice: (job, position) is unique, and all rows go in together. */
async function addItems(svc: Db, w: Who, job: JobRow, now: Date): Promise<boolean> {
  const made = job.campaign_id && job.ad_set_id ? { campaign_id: job.campaign_id, ad_set_id: job.ad_set_id } : undefined;
  const { error } = await svc.from("bulk_items").insert(planItems(job.plan, made).map((r) => ({ ...r, tenant_id: w.tenantId, client_id: w.clientId, job_id: job.id, created_at: now.toISOString() })));
  return !error || (error as { code?: string }).code === "23505";
}

/** draft -> running. The whole plan is checked again here; nothing is sent to Meta yet. */
export async function startJob(a: A, svc: Db, client: ClientRow, id: string, reviewed: boolean, now: Date): Promise<Answer> {
  const no = off(client);
  if (no) return no;
  const w = whoOf(a, client), r = await loadJob(svc, w, id);
  if (!r.ok) return r;
  const { job } = r.value;
  if (job.status !== "draft") return fail(409, "This run was already started.");

  let plan = job.plan, made: { campaign_id: string; ad_set_id: string } | undefined;
  if (plan.add_to) {
    const s = await loadJob(svc, w, plan.add_to);
    if (!s.ok) return s.status === 404 ? fail(409, "The earlier campaign was not found. Choose another one or make a new campaign.") : s;
    const src = s.value.job;
    if (!src.campaign_id || !src.ad_set_id || src.id === job.id) return fail(409, "The earlier run has no finished ad set, so nothing can be added to it.");
    plan = withSetupOf(plan, src.plan);
    made = { campaign_id: src.campaign_id, ad_set_id: src.ad_set_id };
    const { data, error } = await svc.from("bulk_jobs").select("status, ads_total, ads_done").eq("tenant_id", w.tenantId).eq("client_id", w.clientId).eq("ad_set_id", src.ad_set_id);
    if (error) return fail(500, DB_DOWN);
    // A run that is not over yet may still make all of its ads.
    const there = ((data ?? []) as JobRow[]).reduce((n, x) => n + (x.status === "running" || x.status === "stopped" ? x.ads_total : x.ads_done), 0), more = plannedAds(plan).filter((x) => x.on).length;
    if (there + more > MAX_ADS) return fail(409, `Meta allows ${MAX_ADS} ads in one ad set. This one already has up to ${there} from here, so ${more} more do not fit.`);
  }
  const setup = readSetup(plan);
  if (!setup.ok) return fail(400, setup.problems[0]);
  const [problem, pictures] = await Promise.all([
    clientProblem(a, client, plan),
    Promise.all(plan.pictures.map((x) => (x.source === "library" ? getImage(svc, w.tenantId, w.clientId, x.image_id) : null))),
  ]);
  if (problem) return fail(409, problem);
  for (const [i, x] of pictures.entries()) {
    if (x && !x.ok) return fail(x.status, x.error);
    if (x && !x.value) return fail(409, `Picture ${i + 1} is no longer in the library. Choose another one.`);
  }
  if (needsReview(plan) && !reviewed) return fail(409, "Some texts need a person to review them first. Read the notes under the texts, then confirm that you did.");

  const { data, error } = await jobs(svc, w, id, {
    status: "running", plan, name: plan.campaign_name.trim(), account: plan.account, started_by: a.ctx.userId, started_at: now.toISOString(), ads_total: plannedAds(plan).filter((x) => x.on).length,
    ads_done: 0, fail_streak: 0, stop_reason: null, campaign_id: made?.campaign_id ?? null, ad_set_id: made?.ad_set_id ?? null,
  }, now).eq("status", "draft").eq("updated_at", job.updated_at).select("*");
  if (error) return fail(500, DB_DOWN);
  const started = (data ?? [])[0] as JobRow | undefined;
  if (!started) return fail(409, "The plan was changed or started in another tab. Reload the page.");
  await addItems(svc, w, started, now);          // if this fails, the first step adds them
  return show(svc, w, id);
}

/** Records how a claimed step ended. Also accepts a late answer for a step that was already marked "check". */
async function settle(svc: Db, w: Who, item: ItemRow, claim: string, patch: Partial<ItemRow>): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    const { data, error } = await svc.from("bulk_items").update(patch).eq("id", item.id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId)
      .eq("claim_id", claim).in("status", ["working", "check"]).select("id");
    if (!error) return (data ?? []).length === 1;
  }
  console.error("bulk: a step result could not be recorded");
  return false;
}

/** Counts and the next status of a running job, from its steps as they are now. */
function progress(job: JobRow, items: ItemRow[], last: { item: ItemRow; outcome: Outcome["kind"] | "done"; text?: string } | null): Record<string, unknown> {
  const ads = items.filter((i) => i.kind === "ad"), done = ads.filter((i) => i.status === "done").length;
  const id = (k: ItemKind) => items.find((i) => i.kind === k && i.status === "done")?.meta_id ?? null;
  const streak = !last ? job.fail_streak : last.outcome === "done" ? 0 : job.fail_streak + 1;
  const base = { ads_done: done, campaign_id: id("campaign"), ad_set_id: id("adset"), fail_streak: streak };
  const stop = (reason: string) => ({ ...base, status: "stopped", stop_reason: reason });
  if (last?.outcome === "halt") return stop(last.text ?? "The run was stopped.");
  if (last && last.outcome !== "done" && (last.item.kind === "campaign" || last.item.kind === "adset")) {
    return stop(last.outcome === "unknown" ? `It is not clear if the ${NAME[last.item.kind]} was made. Look in Meta Ads Manager, then answer below.` : `The ${NAME[last.item.kind]} could not be made, so no ads were tried.`);
  }
  if (ads.length > 0 && done === ads.length) return { ...base, status: "done", stop_reason: null };
  if (streak >= MAX_STREAK) return stop("Three steps in a row did not work, so the run was stopped.");
  if (nextItem(items) === null) return stop(done === 0 ? "No ad was made. The reasons are below." : `${done} of ${ads.length} ads were made. The reasons for the others are below.`);
  return base;
}

async function buildCall(svc: Db, w: Who, job: JobRow, items: ItemRow[], item: ItemRow): Promise<Result<Call>> {
  const s = readSetup(job.plan);
  if (!s.ok) return fail(400, s.problems[0]);
  const [first, second] = needs(items, item).map((n) => n?.meta_id ?? "");
  switch (item.kind) {
    case "campaign": return { ok: true, value: campaignCall(s.setup) };
    case "adset": return { ok: true, value: adsetCall(s.setup, first) };
    case "creative": return { ok: true, value: creativeCall(s.setup, job.plan, item.text_no!, item.name, second) };
    case "ad": return { ok: true, value: adCall(item.name, first, second) };
    case "image": {
      const p = job.plan.pictures[item.picture_no! - 1];
      if (p.source === "url") return { ok: true, value: imageCall(item.name, p.url.trim()) };
      const row = await getImage(svc, w.tenantId, w.clientId, p.image_id);
      if (!row.ok) return row;
      if (!row.value) return fail(409, "This picture is no longer in the library.");
      const url = await publicLink(svc, row.value);
      return url ? { ok: true, value: imageCall(item.name, url) } : fail(502, "The picture could not be read from the library. Try again.");
    }
  }
}

/** Sends at most one write to Meta and records how it ended. */
export async function stepJob(a: A, svc: Db, client: ClientRow, id: string, now: Date): Promise<Answer> {
  const no = off(client);
  if (no) return no;
  const w = whoOf(a, client), r = await loadJob(svc, w, id);
  if (!r.ok) return r;
  const { job } = r.value;
  let { items } = r.value;
  if (job.status !== "running") return show(svc, w, id);
  if (items.length === 0) {
    if (!(await addItems(svc, w, job, now))) return fail(500, DB_DOWN);
    const again = await loadJob(svc, w, id);
    if (!again.ok) return again;
    items = again.value.items;
  }
  const running = (patch: Record<string, unknown>) => jobs(svc, w, id, patch, now).eq("status", "running");

  const open = items.find((i) => i.status === "working");
  if (open) {
    if (now.getTime() - Date.parse(open.claimed_at ?? "") < STALE_MS) return show(svc, w, id, { wait: true });
    const patch = { status: "check" as const, error: UNKNOWN, finished_at: now.toISOString() };
    if (await settle(svc, w, open, open.claim_id ?? "", patch)) {
      items = items.map((i) => (i.id === open.id ? { ...i, ...patch } : i));
      await running(progress(job, items, { item: open, outcome: "unknown" }));
    }
    return show(svc, w, id);
  }

  const item = nextItem(items);
  if (!item) { await running(progress(job, items, null)); return show(svc, w, id); }
  if (!(await ownsMetaAccount(a, client, job.account ?? ""))) {
    await running({ status: "stopped", stop_reason: "The ad account is no longer connected to this client. Connect it again (Accounts tab), then continue." });
    return show(svc, w, id);
  }
  const send = (c: Call) => callTool(w.tenantId, "meta_build", { external_id: job.account, tool: c.tool, arguments: c.arguments });

  // The first write must not be the one that wakes a sleeping builder: it would time out and nobody would know what happened.
  if (!job.warm_at || now.getTime() - Date.parse(job.warm_at) > WARM_MS) {
    try { await send(WAKE_CALL); } catch (e) {
      const o = readError(e);
      if (o.kind === "unknown") return show(svc, w, id, { wait: true, note: "The campaign builder is starting. This can take a minute." });
      if (o.kind === "halt") { await running({ status: "stopped", stop_reason: o.text }); return show(svc, w, id); }
    }
    await running({ warm_at: now.toISOString() });
  }

  const claim = crypto.randomUUID();
  const got = await svc.from("bulk_items").update({ status: "working", claim_id: claim, claimed_at: new Date().toISOString(), error: null })
    .eq("id", item.id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId).eq("status", "pending").select("id");
  if (got.error || (got.data ?? []).length !== 1) return show(svc, w, id, { wait: true });   // another tab was faster, or the run was cancelled

  let metaId: string | null = null, outcome: Outcome | null = null;
  const call = await buildCall(svc, w, job, items, item).catch(() => fail(500, DB_DOWN));
  if (!call.ok) outcome = { kind: "refused", text: call.error };
  else {
    try {
      const res = await send(call.value);
      metaId = item.kind === "image" ? extractHash(res?.data) : extractId(res?.data);
      if (item.kind !== "image" && !/^\d{5,30}$/.test(metaId ?? "")) metaId = null;
      if (!metaId) outcome = { kind: "unknown", text: UNKNOWN };
    } catch (e) { outcome = readError(e); }
  }
  const at = new Date().toISOString();
  const patch: Partial<ItemRow> = outcome
    ? { status: outcome.kind === "unknown" ? "check" : "failed", error: outcome.text.slice(0, 500), finished_at: at }
    : { status: "done", meta_id: metaId, error: null, finished_at: at };
  if (!(await settle(svc, w, item, claim, patch))) return fail(500, "The last step could not be recorded. It will be marked for checking in a few minutes.");
  items = items.map((i) => (i.id === item.id ? { ...i, ...patch } : i));
  await running({ ...progress(job, items, { item, outcome: outcome?.kind ?? "done", text: outcome?.text }), ...(outcome?.kind === "unknown" ? {} : { warm_at: at }) });
  return show(svc, w, id);
}

/** Stops what has not been sent yet. Nothing is deleted in Meta. */
export async function cancelJob(a: A, svc: Db, client: ClientRow, id: string, now: Date): Promise<Answer> {
  const w = whoOf(a, client), r = await loadJob(svc, w, id);
  if (!r.ok) return r;
  if (r.value.job.status !== "running" && r.value.job.status !== "stopped") return fail(409, "Only a run that is not finished can be cancelled.");
  const i = await itemsOf(svc, w, id, { status: "cancelled" }).eq("status", "pending");      // first: no new step can be claimed after this
  if (i.error) return fail(500, DB_DOWN);
  const j = await jobs(svc, w, id, { status: "cancelled", stop_reason: null }, now).in("status", ["running", "stopped"]);
  return j.error ? fail(500, DB_DOWN) : show(svc, w, id);
}

/** stopped -> running. Steps that certainly failed are tried again; steps marked "check" never are. */
export async function continueJob(a: A, svc: Db, client: ClientRow, id: string, now: Date): Promise<Answer> {
  const no = off(client);
  if (no) return no;
  const w = whoOf(a, client), r = await loadJob(svc, w, id);
  if (!r.ok) return r;
  if (!jobView(r.value.job, r.value.items).can_continue) return fail(409, "There is nothing left to continue in this run.");
  const i = await itemsOf(svc, w, id, { status: "pending", error: null, claim_id: null, claimed_at: null, finished_at: null }).eq("status", "failed");
  if (i.error) return fail(500, DB_DOWN);
  const j = await jobs(svc, w, id, { status: "running", fail_streak: 0, stop_reason: null }, now).eq("status", "stopped");
  return j.error ? fail(500, DB_DOWN) : show(svc, w, id);
}

export type Settle = { item_id: string; outcome: "there" | "not_there"; meta_id?: string };
/** The owner looked in Meta and says what happened to a step without a clear answer. Nothing is sent. */
export async function settleItem(a: A, svc: Db, client: ClientRow, id: string, s: Settle, now: Date): Promise<Answer> {
  const w = whoOf(a, client), r = await loadJob(svc, w, id);
  if (!r.ok) return r;
  const { job, items } = r.value, item = items.find((i) => i.id === s.item_id);
  if (!item) return fail(404, "This step was not found. Reload the page.");
  if (item.status !== "check") return fail(409, "This step was already settled. Reload the page.");
  if (s.outcome === "there" && (item.kind === "image" || !s.meta_id)) return fail(400, "Enter the ID from Meta Ads Manager (numbers only).");
  if (s.outcome === "there" && items.some((i) => i.meta_id === s.meta_id)) return fail(400, "That ID already belongs to another part of this run. Copy the right one from Meta Ads Manager.");
  const patch: Partial<ItemRow> = s.outcome === "there" ? { status: "done", meta_id: s.meta_id, error: null } : { status: "failed", error: "You checked: it is not in Meta.", claim_id: null };
  const { data, error } = await itemsOf(svc, w, id, { ...patch, finished_at: now.toISOString() }).eq("id", item.id).eq("status", "check").select("id");
  if (error) return fail(500, DB_DOWN);
  if ((data ?? []).length !== 1) return fail(409, "This step was already settled. Reload the page.");
  const next = items.map((i) => (i.id === item.id ? { ...i, ...patch } : i));
  const { ads_done, campaign_id, ad_set_id } = progress(job, next, null);
  await jobs(svc, w, id, { ads_done, campaign_id, ad_set_id }, now);
  if (ads_done === job.ads_total && job.ads_total > 0) await jobs(svc, w, id, { status: "done", stop_reason: null }, now).eq("status", "stopped");
  return show(svc, w, id);
}

/** Back to a draft, for a run that ended before a campaign, ad set or ad was made. */
export async function reopenJob(a: A, svc: Db, client: ClientRow, id: string, now: Date): Promise<Answer> {
  const w = whoOf(a, client);
  const refused = fail(409, "Parts of this run exist in Meta, so its plan cannot change. Copy it to a new draft instead.");
  const first = await loadJob(svc, w, id);
  if (!first.ok) return first;
  if (!jobView(first.value.job, first.value.items).can_reopen) return refused;
  // Cancelled runs cannot be continued, so nothing can be claimed while the old steps are removed.
  const lock = await jobs(svc, w, id, { status: "cancelled" }, now).in("status", ["stopped", "cancelled"]);
  const r = await loadJob(svc, w, id);
  if (lock.error || !r.ok) return fail(500, DB_DOWN);
  if (r.value.job.status !== "cancelled" || madeSomething(r.value.items)) return refused;
  const del = await svc.from("bulk_items").delete().eq("job_id", id).eq("tenant_id", w.tenantId).eq("client_id", w.clientId);
  if (del.error) return fail(500, DB_DOWN);
  const back = await jobs(svc, w, id, { status: "draft", stop_reason: null, ads_done: 0, fail_streak: 0, campaign_id: null, ad_set_id: null, started_at: null }, now).eq("status", "cancelled");
  return back.error ? fail(500, DB_DOWN) : show(svc, w, id);
}
