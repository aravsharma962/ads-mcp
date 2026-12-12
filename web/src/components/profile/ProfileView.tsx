"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import type { Checklist, ProfileHistoryItem, ProfileResponse, ProfileRow, ProfileSaveResponse } from "@/lib/profile/types";

const MAX_OFFERS = 20;
type OfferDraft = { name: string; description: string; price: string };
type Errors = Record<string, string>;

export default function ProfileView({ clientId }: { clientId: string }) {
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const { data, error, loading } = useApi<ProfileResponse>(`/api/clients/${clientId}/profile`, "Could not load the business profile.", reload);
  if (loading && !data) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (error && !data) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>;
  if (!data) return null;
  return (
    <div className="max-w-3xl space-y-6">
      <ChecklistPanel checklist={data.checklist} />
      <Form key={data.profile?.version ?? 0} clientId={clientId} data={data} notice={notice} onSaved={(text, created) => { setNotice(text); if (created) setReload((n) => n + 1); }} />
      <History history={data.history} />
    </div>
  );
}

function ChecklistPanel({ checklist }: { checklist: Checklist }) {
  return (
    <section aria-label="Setup" className="space-y-2 rounded border p-3">
      <h2 className="font-medium">Setup checklist</h2>
      <p className="text-sm font-medium">{checklist.done_count} of {checklist.total} steps done</p>
      <p className="text-sm text-gray-700">{checklist.audit_readiness}</p>
      <ul aria-label="Setup checklist" className="space-y-1 text-sm">
        {checklist.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-baseline gap-2">
            <span aria-hidden>{i.done ? "✓" : "○"}</span>
            <span className={i.done ? "text-gray-500" : "font-medium"}>{i.label}</span>
            {i.done ? <span className="text-emerald-800">Done</span> : <a href={i.href} className="text-blue-700 underline">{i.next_step}</a>}
          </li>
        ))}
      </ul>
    </section>
  );
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
function parseNum(s: string, field: string, errs: Errors): number | null {
  const t = s.trim().replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n)) { errs[field] = "Enter a number."; return null; }
  return n;
}

function Form({ clientId, data, notice, onSaved }: { clientId: string; data: ProfileResponse; notice: string | null; onSaved: (text: string, created: boolean) => void }) {
  const p: ProfileRow | null = data.profile;
  const editable = data.can_edit;
  const [objective, setObjective] = useState(str(p?.objective));
  const [currency, setCurrency] = useState(p?.currency ?? data.default_currency);
  const [budget, setBudget] = useState(str(p?.monthly_budget));
  const [margin, setMargin] = useState(str(p?.margin_pct));
  const [capacity, setCapacity] = useState(str(p?.capacity_per_month));
  const [cplMax, setCplMax] = useState(str(p?.kpi_target?.cpl_max));
  const [cpaMax, setCpaMax] = useState(str(p?.kpi_target?.cpa_max));
  const [roasMin, setRoasMin] = useState(str(p?.kpi_target?.roas_min));
  const [qLeads, setQLeads] = useState(str(p?.kpi_target?.qualified_leads_per_month));
  const [exclusions, setExclusions] = useState(str(p?.exclusions));
  const [tone, setTone] = useState(str(p?.tone));
  const [assets, setAssets] = useState(str(p?.assets_notes));
  const [attribution, setAttribution] = useState(str(p?.attribution_notes));
  const [offers, setOffers] = useState<OfferDraft[]>((p?.offers ?? []).map((o) => ({ name: o.name, description: str(o.description), price: str(o.price) })));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);

  async function save() {
    if (busy) return;
    const errs: Errors = {};
    const kpi: Record<string, number> = {};
    for (const [key, raw] of [["cpl_max", cplMax], ["cpa_max", cpaMax], ["roas_min", roasMin], ["qualified_leads_per_month", qLeads]] as const) {
      const n = parseNum(raw, key, errs);
      if (n !== null) kpi[key] = n;
    }
    const monthly_budget = parseNum(budget, "monthly_budget", errs);
    const margin_pct = parseNum(margin, "margin_pct", errs);
    const capacity_per_month = parseNum(capacity, "capacity_per_month", errs);
    const offerList: { name: string; description: string | null; price: number | null }[] = [];
    for (const o of offers) {
      if (!o.name.trim() && !o.description.trim() && !o.price.trim()) continue;
      if (!o.name.trim()) { errs.offers = "Give every offer a name."; break; }
      const priceErrs: Errors = {};
      const price = parseNum(o.price, "offers", priceErrs);
      if (priceErrs.offers) { errs.offers = "Offer prices must be numbers."; break; }
      offerList.push({ name: o.name.trim(), description: o.description.trim() || null, price });
    }
    setErrors(errs); setFailure(null);
    if (Object.keys(errs).length) return;

    setBusy(true);
    try {
      const res = await fetch(`/api/clients/${clientId}/profile`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          objective: objective.trim(), kpi_target: kpi, currency: currency.trim() || undefined, monthly_budget, margin_pct, capacity_per_month, offers: offerList,
          exclusions: exclusions.trim() || null, tone: tone.trim() || null, assets_notes: assets.trim() || null, attribution_notes: attribution.trim() || null,
          approval_owner: p?.approval_owner ?? null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrors(body && typeof body.fields === "object" && body.fields ? body.fields : {});
        setFailure(typeof body.error === "string" ? body.error : "Could not save the profile. Try again.");
        return;
      }
      const ok = body as ProfileSaveResponse;
      onSaved(ok.created ? `Saved as version ${ok.profile.version}.` : "No changes to save.", ok.created);
    } catch {
      setFailure("Could not save the profile. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const dis = !editable || busy;
  const input = "w-full rounded border p-2 text-sm disabled:bg-gray-50";
  const Err = ({ k }: { k: string }) => (errors[k] ? <p className="text-xs text-rose-700">{errors[k]}</p> : null);
  const setOffer = (i: number, patch: Partial<OfferDraft>) => setOffers((list) => list.map((o, j) => (j === i ? { ...o, ...patch } : o)));

  return (
    <section aria-label="Business profile" className="space-y-4">
      <h2 className="font-medium">Business profile {p ? <span className="text-sm font-normal text-gray-500">(version {p.version})</span> : null}</h2>
      {!editable && <p className="rounded border p-3 text-sm text-gray-700">Only owners and managers can change the business profile. You can read it here.</p>}
      {failure && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{failure}</p>}
      {notice && <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}

      <label className="block text-sm"><span>Main goal</span>
        <textarea aria-label="Main goal" rows={2} maxLength={500} className={input} value={objective} disabled={dis} onChange={(e) => setObjective(e.target.value)} placeholder="For example: 100 qualified leads a month at a cost we can afford" />
        <Err k="objective" />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm"><span>Currency</span>
          <input aria-label="Currency" className={input} value={currency} maxLength={3} disabled={dis} onChange={(e) => setCurrency(e.target.value)} /><Err k="currency" /></label>
        <label className="block text-sm"><span>Monthly budget</span>
          <input aria-label="Monthly budget" inputMode="decimal" className={input} value={budget} disabled={dis} onChange={(e) => setBudget(e.target.value)} /><Err k="monthly_budget" /></label>
        <label className="block text-sm"><span>Profit margin (%)</span>
          <input aria-label="Profit margin (%)" inputMode="decimal" className={input} value={margin} disabled={dis} onChange={(e) => setMargin(e.target.value)} /><Err k="margin_pct" /></label>
        <label className="block text-sm"><span>Monthly capacity (leads or orders you can handle)</span>
          <input aria-label="Monthly capacity" inputMode="numeric" className={input} value={capacity} disabled={dis} onChange={(e) => setCapacity(e.target.value)} /><Err k="capacity_per_month" /></label>
      </div>

      <fieldset className="space-y-2 rounded border p-3">
        <legend className="px-1 text-sm font-medium">Targets</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span>Max cost per lead</span>
            <input aria-label="Max cost per lead" inputMode="decimal" className={input} value={cplMax} disabled={dis} onChange={(e) => setCplMax(e.target.value)} /><Err k="cpl_max" /><Err k="kpi_target.cpl_max" /></label>
          <label className="block text-sm"><span>Max cost per sale</span>
            <input aria-label="Max cost per sale" inputMode="decimal" className={input} value={cpaMax} disabled={dis} onChange={(e) => setCpaMax(e.target.value)} /><Err k="cpa_max" /><Err k="kpi_target.cpa_max" /></label>
          <label className="block text-sm"><span>Minimum ROAS</span>
            <input aria-label="Minimum ROAS" inputMode="decimal" className={input} value={roasMin} disabled={dis} onChange={(e) => setRoasMin(e.target.value)} /><Err k="roas_min" /><Err k="kpi_target.roas_min" /></label>
          <label className="block text-sm"><span>Qualified leads per month</span>
            <input aria-label="Qualified leads per month" inputMode="numeric" className={input} value={qLeads} disabled={dis} onChange={(e) => setQLeads(e.target.value)} /><Err k="qualified_leads_per_month" /><Err k="kpi_target.qualified_leads_per_month" /></label>
        </div>
      </fieldset>

      <fieldset className="space-y-2 rounded border p-3">
        <legend className="px-1 text-sm font-medium">Offers</legend>
        {offers.length === 0 && <p className="text-sm text-gray-600">No offers added.</p>}
        {offers.map((o, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_8rem_auto]">
            <input aria-label={`Offer ${i + 1} name`} placeholder="Name" className={input} value={o.name} maxLength={120} disabled={dis} onChange={(e) => setOffer(i, { name: e.target.value })} />
            <input aria-label={`Offer ${i + 1} description`} placeholder="Description" className={input} value={o.description} maxLength={500} disabled={dis} onChange={(e) => setOffer(i, { description: e.target.value })} />
            <input aria-label={`Offer ${i + 1} price`} placeholder="Price" inputMode="decimal" className={input} value={o.price} disabled={dis} onChange={(e) => setOffer(i, { price: e.target.value })} />
            {editable && <button type="button" aria-label={`Remove offer ${i + 1}`} disabled={busy} className="rounded border px-2 text-sm" onClick={() => setOffers((l) => l.filter((_, j) => j !== i))}>Remove</button>}
          </div>
        ))}
        <Err k="offers" />
        {editable && <button type="button" disabled={busy || offers.length >= MAX_OFFERS} className="rounded border px-3 py-1 text-sm disabled:opacity-50" onClick={() => setOffers((l) => [...l, { name: "", description: "", price: "" }])}>Add offer</button>}
      </fieldset>

      <label className="block text-sm"><span>Things to avoid</span>
        <textarea aria-label="Things to avoid" rows={2} maxLength={2000} className={input} value={exclusions} disabled={dis} onChange={(e) => setExclusions(e.target.value)} placeholder="Products, claims, audiences or words that must never be used" /><Err k="exclusions" /></label>
      <label className="block text-sm"><span>Tone of voice</span>
        <textarea aria-label="Tone of voice" rows={2} maxLength={500} className={input} value={tone} disabled={dis} onChange={(e) => setTone(e.target.value)} /><Err k="tone" /></label>
      <label className="block text-sm"><span>Creative assets notes</span>
        <textarea aria-label="Creative assets notes" rows={2} maxLength={2000} className={input} value={assets} disabled={dis} onChange={(e) => setAssets(e.target.value)} /><Err k="assets_notes" /></label>
      <label className="block text-sm"><span>Tracking and attribution notes</span>
        <textarea aria-label="Tracking and attribution notes" rows={2} maxLength={2000} className={input} value={attribution} disabled={dis} onChange={(e) => setAttribution(e.target.value)} /><Err k="attribution_notes" /></label>
      <Err k="approval_owner" /><Err k="_" />

      {editable && <button type="button" onClick={save} disabled={busy} className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? "Saving..." : "Save profile"}</button>}
      <p className="text-xs text-gray-500">Each save creates a new version. Earlier versions are kept, and changes only affect drafts made afterwards.</p>
    </section>
  );
}

function History({ history }: { history: ProfileHistoryItem[] }) {
  return (
    <section aria-label="History" className="space-y-2">
      <h2 className="font-medium">Version history</h2>
      {history.length === 0 ? <p className="text-sm text-gray-600">No profile saved yet.</p> : (
        <ul aria-label="Version history" className="divide-y rounded border text-sm">
          {history.map((h) => (
            <li key={h.version} className="px-3 py-2"><b>Version {h.version}</b> <span className="text-gray-500">· {new Date(h.created_at).toLocaleDateString()}</span> <span className="break-words">· {h.objective}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}
