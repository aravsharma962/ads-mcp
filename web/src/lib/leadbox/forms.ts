import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { callTool } from "@/lib/hub";
import { NotSetUpError, check, metaAccounts } from "./db";
import { problemOf } from "./sync";
import type { FormItem, PageItem } from "./types";

/** Choosing which lead forms to follow. What Meta may show is decided in the hub; this only passes ids. */
type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
export const MAX_FORMS = 50;
const WRONG_ACCOUNT = "That ad account is not connected to this client.";

const idText = (v: unknown) => (typeof v === "string" && /^\d{5,30}$/.test(v) ? v : null);
const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
const nameOf = (v: unknown, other: string) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : other);

/** The hub writes its own plain sentences after a fixed word. Anything else gets a general one. */
function plain(e: unknown): Fail {
  const m = e instanceof Error ? e.message : "";
  const p = problemOf(e);
  if (p === "off") return fail(409, "Reading leads is not switched on for this platform yet. The platform admin needs to set ENABLE_LEAD_SYNC to 1 in the data service.");
  if (p === "no_account") return fail(409, "Connect this ad account again on the Accounts page, then come back.");
  const said = /^(?:permission|forbidden|notfound|busy): (.{5,400})$/.exec(m)?.[1];
  if (said) return fail(p === "busy" ? 503 : 409, said[0].toUpperCase() + said.slice(1));
  return fail(502, "Meta did not answer properly. Try again in a few minutes.");
}

export async function listPages(svc: SupabaseClient, client: ClientRow, account: string): Promise<{ ok: true; pages: PageItem[] } | Fail> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!(await metaAccounts(svc, client.id)).includes(account)) return fail(404, WRONG_ACCOUNT);
  try {
    const res = await callTool(client.tenant_id, "meta_lead_pages", { external_id: account });
    return { ok: true, pages: rows(res?.pages).flatMap((r) => { const id = idText(r.id); return id ? [{ id, name: nameOf(r.name, `Page ${id}`) }] : []; }) };
  } catch (e) {
    return plain(e);
  }
}

export async function listForms(svc: SupabaseClient, client: ClientRow, account: string, pageId: string): Promise<{ ok: true; forms: FormItem[] } | Fail> {
  if (isDemo(client)) return fail(409, DEMO_BLOCKED);
  if (!(await metaAccounts(svc, client.id)).includes(account)) return fail(404, WRONG_ACCOUNT);
  try {
    const res = await callTool(client.tenant_id, "meta_lead_forms", { external_id: account, page_id: pageId });
    return { ok: true, forms: rows(res?.forms).flatMap((r) => {
      const id = idText(r.id);
      return id ? [{ id, name: nameOf(r.name, `Form ${id}`), active: r.status === "ACTIVE", leads: typeof r.leads === "number" ? r.leads : null }] : [];
    }) };
  } catch (e) {
    return plain(e);
  }
}

/** Follows exactly these forms of one page. Meta is asked again, so a made-up id is refused here and not only later. */
export async function followForms(svc: SupabaseClient, client: ClientRow, i: { account: string; page_id: string; form_ids: string[] }, now = new Date()): Promise<{ ok: true; following: number } | Fail> {
  const [found, pages] = await Promise.all([listForms(svc, client, i.account, i.page_id), listPages(svc, client, i.account)]);
  if (!found.ok) return found;
  const names = new Map(found.forms.map((f) => [f.id, f.name]));
  if (i.form_ids.some((id) => !names.has(id))) return fail(400, "One of these forms does not belong to this Page. Load the forms again.");
  try {
    const { data, error } = await svc.from("lead_inbox_forms").select("id, form_id, page_id").eq("client_id", client.id).eq("following", true).limit(500);
    check(error);
    const cur = (data ?? []) as { id: string; form_id: string; page_id: string }[];
    const kept = cur.filter((r) => r.page_id !== i.page_id).length;
    if (kept + i.form_ids.length > MAX_FORMS) return fail(400, `You can follow up to ${MAX_FORMS} forms for one client.`);
    const drop = cur.filter((r) => r.page_id === i.page_id && !i.form_ids.includes(r.form_id)).map((r) => r.id);
    const page = pages.ok ? pages.pages.find((p) => p.id === i.page_id)?.name ?? null : null;
    const at = now.toISOString();
    // How far a form was read is not touched, so following it again goes on from there.
    const [a, b] = await Promise.all([
      i.form_ids.length > 0 ? svc.from("lead_inbox_forms").upsert(i.form_ids.map((form_id) => ({
        tenant_id: client.tenant_id, client_id: client.id, external_id: i.account, page_id: i.page_id, page_name: page, form_id, form_name: names.get(form_id)!,
        following: true, due_at: at, locked_until: new Date(0).toISOString(), last_error: null,
      })), { onConflict: "client_id,form_id" }) : { error: null },
      drop.length > 0 ? svc.from("lead_inbox_forms").update({ following: false }).eq("client_id", client.id).in("id", drop) : { error: null },
    ]);
    check(a.error); check(b.error);
    return { ok: true, following: kept + i.form_ids.length };
  } catch (e) {
    if (e instanceof NotSetUpError) return fail(503, e.message);
    return fail(500, "Could not save this. Try again in a moment.");
  }
}

/** Works without Meta, so a form can be dropped even when access is gone. */
export async function unfollow(svc: SupabaseClient, clientId: string, id: string): Promise<boolean> {
  const { data, error } = await svc.from("lead_inbox_forms").update({ following: false }).eq("client_id", clientId).eq("id", id).select("id");
  check(error);
  return ((data ?? []) as unknown[]).length > 0;
}
