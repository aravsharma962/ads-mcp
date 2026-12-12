import type { SupabaseClient } from "@supabase/supabase-js";
import { can } from "@/lib/roles/can";
import { checkCopyPolicy, type PolicyFlag } from "./policy";

export const ASSET_KINDS = ["headline", "primary_text", "cta", "hook", "video_brief", "image_brief"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_STATUSES = ["draft", "approved", "retired"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const KIND_MAX_LENGTH: Record<AssetKind, number> = { headline: 80, primary_text: 1000, cta: 30, hook: 200, video_brief: 1500, image_brief: 1500 };

export type AssetRow = {
  id: string; tenant_id: string; client_id: string; root_id: string; parent_id: string | null; version: number;
  kind: AssetKind; content: string; angle: string | null; status: AssetStatus; ad_id: string | null;
  policy_flags: PolicyFlag[]; created_by: string | null; created_at: string; updated_at: string;
};
/** The fields a plan decides. The store adds ids, tenant, client, author and timestamps. */
export type NewAsset = Pick<AssetRow, "kind" | "content" | "angle" | "status" | "version" | "parent_id" | "ad_id" | "policy_flags"> & { root_id: string | null };

type Fail = { ok: false; status: 400 | 403 | 409; error: string };
const fail = (status: Fail["status"], error: string): Fail => ({ ok: false, status, error });
const FORBIDDEN = "Your role cannot do that.";

function cleanContent(kind: string, content: unknown): { ok: true; text: string } | Fail {
  if (!(ASSET_KINDS as readonly string[]).includes(kind)) return fail(400, "Unknown asset type.");
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) return fail(400, "Write some text first.");
  const max = KIND_MAX_LENGTH[kind as AssetKind];
  if (text.length > max) return fail(400, `This type of text can be at most ${max} characters.`);
  return { ok: true, text };
}
const cleanAngle = (a: unknown): string | null => (typeof a === "string" && a.trim() ? a.trim().slice(0, 200) : null);

export function planCreate(role: string, input: { kind: string; content: string; angle?: string | null; ad_id?: string | null }): { ok: true; row: NewAsset } | Fail {
  if (!can(role, "write_creative")) return fail(403, FORBIDDEN);
  const c = cleanContent(input.kind, input.content);
  if (!c.ok) return c;
  return {
    ok: true,
    row: {
      kind: input.kind as AssetKind, content: c.text, angle: cleanAngle(input.angle), status: "draft", version: 1, parent_id: null, root_id: null,
      ad_id: input.ad_id ? String(input.ad_id).slice(0, 200) : null, policy_flags: checkCopyPolicy(c.text).flags,
    },
  };
}

/** An edit never changes an old row. It adds the next version as a draft, so an approved text must be approved again. */
export function planEdit(role: string, latest: AssetRow, input: { content: string; angle?: string | null }): { ok: true; row: NewAsset } | Fail {
  if (!can(role, "write_creative")) return fail(403, FORBIDDEN);
  if (!can(role, "edit_profile") && latest.status !== "draft") return fail(403, "Only a manager or the owner can change text that was approved or retired.");
  const c = cleanContent(latest.kind, input.content);
  if (!c.ok) return c;
  const angle = input.angle === undefined ? latest.angle : cleanAngle(input.angle);
  if (c.text === latest.content && angle === latest.angle) return fail(409, "Nothing changed, so no new version was made.");
  return {
    ok: true,
    row: {
      kind: latest.kind, content: c.text, angle, status: "draft", version: latest.version + 1, parent_id: latest.id, root_id: latest.root_id,
      ad_id: latest.ad_id, policy_flags: checkCopyPolicy(c.text).flags,
    },
  };
}

const TRANSITIONS: Record<AssetStatus, AssetStatus[]> = { draft: ["approved", "retired"], approved: ["retired"], retired: ["draft"] };

export function planStatusChange(
  role: string, row: AssetRow, input: { status: string; acknowledge_review?: boolean }, opts: { isLatest?: boolean } = {},
): { ok: true; status: AssetStatus } | Fail {
  if (!can(role, "edit_profile")) return fail(403, "Only a manager or the owner can approve or retire text.");
  if (!(ASSET_STATUSES as readonly string[]).includes(input.status)) return fail(400, "Unknown status.");
  const next = input.status as AssetStatus;
  if (opts.isLatest === false) return fail(409, "A newer version exists. Change the newest version instead.");
  if (!TRANSITIONS[row.status].includes(next)) return fail(409, `A ${row.status} text cannot move to ${next}.`);
  if (next === "approved") {
    // Always judged on the text as it is now, never on flags stored earlier.
    const fresh = checkCopyPolicy(row.content);
    if (fresh.needs_human_review && input.acknowledge_review !== true) {
      return fail(409, "This text needs a person to review it first. Read the policy notes, then confirm with acknowledge_review.");
    }
  }
  return { ok: true, status: next };
}

export function latestOfChains(rows: AssetRow[]): AssetRow[] {
  const best = new Map<string, AssetRow>();
  for (const r of rows) {
    const cur = best.get(r.root_id);
    if (!cur || r.version > cur.version) best.set(r.root_id, r);
  }
  return [...best.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/* ---- database access (service client; callers have already checked role, tenant and client) ---- */

const MAX_ROWS = 2000;
type Db = SupabaseClient;
export type StoreResult<T> = { ok: true; value: T } | { ok: false; status: 404 | 409 | 500; error: string };
const dbFail = (): { ok: false; status: 500; error: string } => ({ ok: false, status: 500, error: "Could not save. Try again." });

export async function listLatestAssets(db: Db, tenantId: string, clientId: string): Promise<AssetRow[]> {
  const { data } = await db.from("creative_assets").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).order("created_at", { ascending: false }).limit(MAX_ROWS);
  return latestOfChains((data ?? []) as AssetRow[]);
}

export async function getAsset(db: Db, tenantId: string, clientId: string, id: string): Promise<AssetRow | null> {
  const { data } = await db.from("creative_assets").select("*").eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).maybeSingle();
  return (data as AssetRow | null) ?? null;
}

export async function getChain(db: Db, tenantId: string, clientId: string, rootId: string): Promise<AssetRow[]> {
  const { data } = await db.from("creative_assets").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).eq("root_id", rootId).order("version", { ascending: false }).limit(200);
  return (data ?? []) as AssetRow[];
}

export async function insertAsset(db: Db, who: { tenantId: string; clientId: string; userId: string | null }, row: NewAsset): Promise<StoreResult<AssetRow>> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const { data, error } = await db.from("creative_assets").insert({
    id, tenant_id: who.tenantId, client_id: who.clientId, root_id: row.root_id ?? id, parent_id: row.parent_id, version: row.version,
    kind: row.kind, content: row.content, angle: row.angle, status: row.status, ad_id: row.ad_id, policy_flags: row.policy_flags,
    created_by: who.userId, created_at: now, updated_at: now,
  }).select("*").single();
  if (error) {
    // Two people editing the same text at once: the second insert hits unique (root_id, version).
    if ((error as { code?: string }).code === "23505") return { ok: false, status: 409, error: "Someone else just changed this text. Refresh and try again." };
    return dbFail();
  }
  return { ok: true, value: data as AssetRow };
}

export async function setAssetStatus(db: Db, tenantId: string, clientId: string, id: string, status: AssetStatus): Promise<StoreResult<AssetRow>> {
  const { data, error } = await db.from("creative_assets").update({ status, updated_at: new Date().toISOString() })
    .eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).select("*").single();
  if (error || !data) return dbFail();
  return { ok: true, value: data as AssetRow };
}
