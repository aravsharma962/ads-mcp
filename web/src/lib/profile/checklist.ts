import type { SupabaseClient } from "@supabase/supabase-js";
import type { Checklist, ChecklistItem } from "./types";

type Res = { data: unknown; error: { message: string } | null };
function must(r: Res): unknown[] {
  if (r.error) throw new Error("checklist read failed");
  return (r.data as unknown[] | null) ?? [];
}

/**
 * Setup checklist from real rows only. Needs a service-role client (the memberships roster is not visible
 * to a member's own session); tenantId and clientId come from the verified session and the tenant-checked client.
 */
export async function buildChecklist(svc: SupabaseClient, tenantId: string, clientId: string, opts: { demo?: boolean } = {}): Promise<Checklist> {
  const [accounts, sites, targets, profiles, members] = await Promise.all([
    svc.from("client_accounts").select("external_id").eq("client_id", clientId).eq("platform", "meta").limit(1),
    svc.from("sites").select("id").eq("client_id", clientId).limit(1),
    svc.from("targets").select("metric").eq("client_id", clientId).limit(1),
    svc.from("business_profiles").select("version").eq("tenant_id", tenantId).eq("client_id", clientId).limit(1),
    svc.from("memberships").select("user_id").eq("tenant_id", tenantId).limit(2),
  ]);
  const has = {
    ad_account: opts.demo === true || must(accounts as Res).length > 0,
    tracking: must(sites as Res).length > 0,
    targets: must(targets as Res).length > 0,
    profile: must(profiles as Res).length > 0,
    team: must(members as Res).length > 1,
  };
  const base = `/clients/${clientId}`;
  const defs: [ChecklistItem["id"], string, string, string][] = [
    ["ad_account", "Connect an ad account", "Connect this client's Meta ad account so performance data can load.", `${base}/accounts`],
    ["tracking", "Install website tracking", "Install the tracking snippet on the client's website to measure leads and sales.", `${base}/tracking`],
    ["targets", "Set performance targets", "Set the cost and return targets this client is judged against.", `${base}/targets`],
    ["profile", "Fill in the business profile", "Describe the goal, offers, budget and tone so drafts match the business.", `${base}/profile`],
    ["team", "Invite a teammate", "Invite a teammate so more than one person can review changes.", "/settings/team"],
  ];
  const items: ChecklistItem[] = defs.map(([id, label, step, href]) => ({ id, label, done: has[id], next_step: has[id] ? "Done." : step, href }));
  const done_count = items.filter((i) => i.done).length;
  const total = items.length;
  const audit_ready = has.ad_account;
  const audit_readiness = audit_ready
    ? `Ready for a read-only audit. ${done_count} of ${total} setup steps are done.${has.profile ? "" : " Add a business profile before drafting campaigns."}`
    : `Not ready for an audit yet: connect an ad account first. ${done_count} of ${total} setup steps are done.`;
  return { items, done_count, total, audit_ready, audit_readiness };
}
