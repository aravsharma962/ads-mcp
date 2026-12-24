"use client";

import { useState } from "react";
import Link from "next/link";
import { messageOf, send } from "@/components/reports/send";
import type { FormItem, FormProblem, InboxResponse, PageItem } from "@/lib/leadbox/types";

export const PROBLEM_TEXT: Record<FormProblem, string> = {
  permission: "Meta did not allow reading the leads of a form. The access token needs leads_retrieval, and its owner needs leads access for the Page in Meta Business settings.",
  forbidden: "A followed form or its Page no longer belongs to the connected ad account. Stop following it, or choose it again.",
  not_found: "Meta could not find one of the followed forms. It may have been deleted.",
  busy: "Meta is busy right now. The forms will be read again a little later.",
  off: "Reading leads is not switched on for this platform yet. The platform admin needs to set ENABLE_LEAD_SYNC to 1 in the data service.",
  no_account: "The ad account of a followed form is no longer connected to this client. Connect it again on the Accounts page.",
  failed: "One of the forms could not be read last time. It will be tried again.",
};

async function get<T>(url: string): Promise<T> {
  let res: Response;
  try { res = await fetch(url); } catch { throw new Error("No connection. Check your internet and try again."); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : "Could not load this. Try again in a moment.");
  return body as T;
}

/** Owner only: which forms bring leads into the inbox. */
export default function FormsSetup({ clientId, data, onSaved, onChanged }: { clientId: string; data: InboxResponse; onSaved: () => void; onChanged: () => void }) {
  const url = `/api/clients/${clientId}/inbox/forms`;
  const [account, setAccount] = useState(data.accounts[0] ?? "");
  const [pages, setPages] = useState<PageItem[] | null>(null);
  const [page, setPage] = useState("");
  const [forms, setForms] = useState<FormItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"pages" | "forms" | "save" | "stop" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(what: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(what); setErr(null);
    try { await work(); } catch (e) { setErr(messageOf(e)); } finally { setBusy(null); }
  }
  const loadForms = async (id: string) => {
    setPage(id); setForms(null);
    if (!id) return;
    const r = await get<{ forms: FormItem[] }>(`${url}?account=${account}&page=${id}`);
    setForms(r.forms);
    setPicked(new Set(r.forms.filter((f) => data.forms.some((x) => x.form_id === f.id)).map((f) => f.id)));
  };
  const loadPages = () => run("pages", async () => {
    setPages(null); setPage(""); setForms(null);
    const r = await get<{ pages: PageItem[] }>(`${url}?account=${account}`);
    setPages(r.pages);
    if (r.pages.length === 1) await loadForms(r.pages[0].id);
  });
  const save = () => run("save", async () => {
    await send("PUT", url, { account, page_id: page, form_ids: [...picked] });
    setPages(null); setForms(null); setPage("");
    onChanged();
    if (picked.size > 0) onSaved();
  });
  const stop = (id: string) => run("stop", async () => { await send("DELETE", url, { id }); onChanged(); });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  return (
    <section aria-label="Lead forms" className="mt-6">
      <h3 className="text-lg font-semibold">Forms you follow</h3>
      {data.forms.length > 0 ? (
        <ul className="mt-3 border-t">
          {data.forms.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 border-b py-2.5">
              <span className="min-w-0 break-words"><span className="block font-semibold">{f.form_name}</span>{f.page_name && <span className="block text-sm text-gray-600">{f.page_name}</span>}</span>
              <button type="button" disabled={busy !== null} onClick={() => stop(f.id)} aria-label={`Stop following ${f.form_name}`} className="min-h-[44px] rounded-md border px-3 hover:bg-gray-50 disabled:opacity-60">Stop following</button>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-gray-700">None yet.</p>}

      {data.accounts.length === 0 ? (
        <p className="mt-4 bg-gray-100 p-4">Connect this client&apos;s ad account first. <Link href={`/clients/${clientId}/accounts`} className="font-semibold underline underline-offset-4">Open Accounts</Link></p>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            {data.accounts.length > 1 && (
              <label className="block text-sm font-semibold">Ad account
                <select value={account} disabled={busy !== null} onChange={(e) => { setAccount(e.target.value); setPages(null); setForms(null); setPage(""); }} className="mt-1 block min-h-[44px] rounded-md border px-3 text-base font-normal">
                  {data.accounts.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </label>
            )}
            <button type="button" disabled={busy !== null} onClick={loadPages} className="min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60">{busy === "pages" ? "Asking Meta..." : "Choose forms"}</button>
          </div>
          {pages && pages.length === 0 && <p role="status" className="bg-gray-100 p-4">This ad account cannot use any Facebook Page yet. Add the Page to it in Meta Business settings, then try again.</p>}
          {pages && pages.length > 1 && (
            <label className="block text-sm font-semibold">Facebook Page
              <select value={page} disabled={busy !== null} onChange={(e) => run("forms", () => loadForms(e.target.value))} className="mt-1 block min-h-[44px] w-full rounded-md border px-3 text-base font-normal sm:max-w-sm">
                <option value="">Choose a Page</option>
                {pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          {busy === "forms" && <p role="status" className="text-gray-600">Loading forms...</p>}
          {forms && forms.length === 0 && <p role="status" className="bg-gray-100 p-4">This Page has no lead forms yet. You can make one while creating a campaign with an instant form.</p>}
          {forms && forms.length > 0 && (
            <fieldset disabled={busy !== null}>
              <legend className="font-semibold">Forms of {pages?.find((p) => p.id === page)?.name ?? "this Page"}</legend>
              <div className="mt-2 border-t">
                {forms.map((f) => (
                  <label key={f.id} className="flex min-h-[44px] items-center gap-3 border-b py-2">
                    <input type="checkbox" checked={picked.has(f.id)} onChange={() => toggle(f.id)} className="h-5 w-5 shrink-0" />
                    <span className="min-w-0 break-words">{f.name}<span className="block text-sm text-gray-600">{f.leads === null ? "" : `${f.leads} leads in Meta`}{f.active ? "" : `${f.leads === null ? "" : ", "}not active`}</span></span>
                  </label>
                ))}
              </div>
              <p className="mt-3 text-sm text-gray-700">The first reading brings in leads from the last 90 days at most, because Meta keeps them that long. You are responsible for having people&apos;s consent to contact them, as India&apos;s DPDP Act asks.</p>
              <button type="button" onClick={save} className="mt-3 min-h-[48px] rounded-md bg-black px-5 font-semibold text-white disabled:opacity-60">{busy === "save" ? "Saving..." : "Save forms"}</button>
            </fieldset>
          )}
        </div>
      )}
      {err && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
    </section>
  );
}
