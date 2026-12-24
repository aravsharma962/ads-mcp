"use client";

import { useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { send } from "@/components/creative/send";
import { Problem, field, primary, quiet } from "@/components/creative/ui";
import AudienceFields, { type AudienceState } from "@/components/launch/AudienceFields";
import LeadFormStep from "@/components/launch/LeadFormStep";
import TargetPlanner from "@/components/launch/TargetPlanner";
import { HOUSING_REFUSED, housingCountries, looksLikeProperty, mentionsRera } from "@/lib/launch/property";
import { FORM_BUTTONS, SITE_BUTTONS, checkPlan, isConversion, needsReview, planReach, plannedAds, skipWithout, withSetupOf, type BulkPlan } from "@/lib/bulk/plan";
import type { JobResponse, JobSummary, JobView } from "@/lib/bulk/types";
import AdsTable from "./AdsTable";
import PicturesStep from "./PicturesStep";
import TextsStep from "./TextsStep";

const DESTINATIONS = [
  ["website", "Website", "People open your page. Leads need a pixel that records them."],
  ["form", "Form on Facebook and Instagram", "People fill in a short form without leaving the app. No pixel needed."],
  ["whatsapp", "WhatsApp chat", "People start a chat with the business. The Page needs a WhatsApp number connected to it."],
] as const;
const button = (c: string) => { const t = c.replace(/_/g, " ").toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

export type Accounts = { accounts: { platform: string; external_id: string }[]; currency: string };
type Props = {
  clientId: string; noun: string; property: boolean; clinic: boolean; demo: boolean; setUp: boolean; writes: boolean; earlier: JobSummary[];
  start: { id: string | null; plan: BulkPlan }; onStarted: (j: JobView) => void; onBack: (() => void) | null;
};

export default function BulkPlanner({ clientId, noun, property, clinic, demo, setUp, writes, earlier, start, onStarted, onBack }: Props) {
  const { data, error, loading } = useApi<Accounts>(`/api/clients/${clientId}/accounts`, "Could not load ad accounts.");
  const [jobId, setJobId] = useState(start.id);
  const [saved, setPlan] = useState(start.plan);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState<"save" | "create" | "load" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const base = `/api/clients/${clientId}/bulk`;

  if (loading && !data) return <p role="status" className="text-gray-600">Loading...</p>;
  if (error) return <Problem text={error} />;
  const accounts = (data?.accounts ?? []).filter((a) => a.platform === "meta");
  if (accounts.length === 0) {
    return <p className="max-w-[58ch] bg-marker-soft p-4">Connect a Meta ad account first. <a href={`/clients/${clientId}/accounts`} className="font-semibold underline underline-offset-4">Open Accounts</a></p>;
  }
  const plan: BulkPlan = { ...saved, account: saved.account || accounts[0].external_id };
  const currency = data?.currency ?? "INR";
  const set = (p: Partial<BulkPlan>) => { setPlan((s) => ({ ...s, ...p })); setDone(null); setErr(null); };
  const locked = plan.add_to !== "";
  const conv = isConversion(plan), dest = plan.destination, pageOk = /^\d{5,30}$/.test(plan.page_id.trim());
  const texts = plan.texts.flatMap((t) => [t.message, t.headline, t.description]);
  const isProperty = property || looksLikeProperty([plan.campaign_name, plan.adset_name, ...texts]);
  const housing = isProperty && housingCountries(planReach(plan)).length > 0;
  const problems = [...checkPlan(plan), ...(housing ? [HOUSING_REFUSED] : [])];
  const review = needsReview(plan), count = plannedAds(plan).filter((a) => a.on).length;
  const sources = earlier.filter((j) => j.has_ad_set && j.id !== jobId);

  async function save(): Promise<string | null> {
    const r = jobId ? await send<JobResponse>(`${base}/${jobId}`, "PUT", plan) : await send<JobResponse>(base, "POST", plan);
    if (!r.ok) { setErr(r.error); return null; }
    setJobId(r.data.job.id);
    return r.data.job.id;
  }
  async function onSave() {
    setBusy("save"); setErr(null); setDone(null);
    if (await save()) setDone("Draft saved.");
    setBusy(null);
  }
  async function onCreate() {
    setBusy("create"); setErr(null); setDone(null);
    const id = await save();
    if (id) {
      const r = await send<JobResponse>(`${base}/${id}/start`, "POST", { reviewed });
      if (r.ok) { onStarted(r.data.job); return; }
      setErr(r.error);
    }
    setBusy(null);
  }
  async function addTo(id: string) {
    if (!id) { set({ add_to: "" }); return; }
    setBusy("load"); setErr(null);
    const r = await send<JobResponse>(`${base}/${id}`, "GET");
    setBusy(null);
    if (!r.ok) { setErr(r.error); return; }
    const from = r.data.job.plan;
    set({ ...withSetupOf(plan, from), add_to: id, form: from.form, cta: from.cta, link_url: plan.link_url || from.link_url });
  }

  const why = demo ? "A demo client cannot create ads in Meta. You can try the plan and save it. Creating needs a real client with a connected ad account."
    : !writes ? "Creating ads in Meta is switched off on this platform. You can make the plan and save it now, and create the ads once it is switched on." : null;
  const input = `${field} disabled:bg-gray-50`;
  const section = "space-y-4 border-t pt-6", title = "text-xl font-semibold";
  let step = 0;
  return (
    <div className="space-y-9">
      {onBack && <button type="button" className={quiet} onClick={onBack}>All runs</button>}
      <div className="max-w-[60ch]">
        <h2 className="text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">Make many ads at once</h2>
        <p className="mt-2 text-[17px] text-gray-700">Every picture is paired with every text: 5 pictures and 3 texts make 15 ads. All of them start switched off. Nothing spends until you turn them on in Meta Ads Manager.</p>
      </div>
      {why && <p role="note" className="max-w-[58ch] bg-marker-soft p-4">{why}</p>}
      {!setUp && <p role="note" className="max-w-[58ch] bg-marker-soft p-4">Saving is not set up yet, so you can only try the plan here. Ask the platform admin to run the database update 018_bulk_ads.sql, then reload this page.</p>}

      {sources.length > 0 && (
        <label className="block max-w-xl text-sm font-semibold">Where should the ads go?
          <select aria-label="Where should the ads go?" className={input} value={plan.add_to} disabled={busy !== null} onChange={(e) => void addTo(e.target.value)}>
            <option value="">Into a new campaign</option>
            {sources.map((j) => <option key={j.id} value={j.id}>Into the ad set of {j.name}, {j.created_at.slice(0, 10)}</option>)}
          </select>
        </label>
      )}
      {locked && <p className="max-w-[58ch] bg-gray-100 p-4">The campaign, budget and audience stay as they were made. Only ads are added. Check in Meta Ads Manager that the ad set still exists.</p>}

      {conv && <TargetPlanner clientId={clientId} noun={noun} currency={currency} target={plan.target} budget={plan.daily_budget} cap={plan.use_goal} locked={locked}
        onTarget={(v) => set({ target: v })} onBudget={(v) => set({ daily_budget: v })} onCap={(v) => set({ use_goal: v })} />}

      <div className="max-w-xl space-y-9">
        <section aria-label="Campaign" className="space-y-4">
          <h2 className={title}>{++step}. Campaign and audience</h2>
          {accounts.length > 1 && (
            <label className="block text-sm font-semibold">Ad account
              <select aria-label="Ad account" className={input} value={plan.account} disabled={locked} onChange={(e) => set({ account: e.target.value })}>
                {accounts.map((a) => <option key={a.external_id} value={a.external_id}>{a.external_id}</option>)}
              </select>
            </label>
          )}
          <label className="block text-sm font-semibold">Campaign name
            <input aria-label="Campaign name" className={input} maxLength={200} value={plan.campaign_name} disabled={locked} onChange={(e) => set({ campaign_name: e.target.value })} />
          </label>
          <label className="block text-sm font-semibold">Ad set name
            <input aria-label="Ad set name" className={input} maxLength={200} value={plan.adset_name} disabled={locked} onChange={(e) => set({ adset_name: e.target.value })} />
          </label>
          <label className="block text-sm font-semibold">What do you want from the ads?
            <select aria-label="Goal" className={input} value={plan.objective} disabled={locked}
              onChange={(e) => set({ objective: e.target.value as BulkPlan["objective"], destination: "website", cta: "LEARN_MORE", form: null })}>
              <option value="OUTCOME_LEADS">Leads</option><option value="OUTCOME_SALES">Sales on a website</option><option value="OUTCOME_TRAFFIC">Website visits</option>
            </select>
          </label>
          {!conv && (
            <label className="block text-sm font-semibold">Daily budget ({currency})
              <input aria-label="Daily budget" inputMode="decimal" className={input} value={plan.daily_budget} disabled={locked} onChange={(e) => set({ daily_budget: e.target.value })} />
            </label>
          )}
          <AudienceFields clientId={clientId} account={plan.account} value={plan.audience} locked={locked} problem={null} onChange={(a: AudienceState) => set({ audience: a as BulkPlan["audience"] })} />
          {housing && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{HOUSING_REFUSED}</p>}
          {isProperty && !housing && (
            <p role="status" className="bg-marker-soft p-3 text-sm">{plan.texts.every((t) => mentionsRera(`${t.message} ${t.headline} ${t.description}`))
              ? "Property ads: the texts mention RERA. Check that the registration number is right."
              : "Property ads: put the project's RERA registration number in every text or on every picture. RERA rules ask for it in ads for registered projects."}</p>
          )}
        </section>

        <section aria-label="Where people go" className={section}>
          <h2 className={title}>{++step}. Where people go</h2>
          {plan.objective === "OUTCOME_LEADS" && (
            <fieldset className="space-y-2 text-sm" disabled={locked}>
              <legend className="sr-only">Where should people go?</legend>
              {DESTINATIONS.map(([k, label, help]) => (
                <label key={k} className="flex items-start gap-3 py-1">
                  <input type="radio" name="bulk-destination" aria-label={label} checked={dest === k} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]"
                    onChange={() => set({ destination: k, cta: k === "form" ? "SIGN_UP" : "LEARN_MORE", form: null })} />
                  <span><span className="block font-semibold">{label}</span><span className="block text-gray-600">{help}</span></span>
                </label>
              ))}
            </fieldset>
          )}
          <label className="block text-sm font-semibold">Facebook Page ID (numbers)
            <input aria-label="Page ID" inputMode="numeric" className={input} maxLength={40} value={plan.page_id} disabled={locked} onChange={(e) => set({ page_id: e.target.value, form: null })} />
          </label>
          {conv && dest === "website" && (
            <label className="block text-sm font-semibold">Pixel ID (numbers)
              <input aria-label="Pixel ID" inputMode="numeric" className={input} maxLength={40} value={plan.pixel_id} disabled={locked} onChange={(e) => set({ pixel_id: e.target.value })} />
              <span className="mt-1 block font-normal text-gray-600">It must already record {noun}s on the website, or Meta has nothing to aim for.</span>
            </label>
          )}
          {dest === "website" && (
            <label className="block text-sm font-semibold">Website link (https)
              <input aria-label="Website link" inputMode="url" className={input} maxLength={2000} value={plan.link_url} onChange={(e) => set({ link_url: e.target.value })} />
            </label>
          )}
          {dest === "whatsapp" ? <p className="text-sm text-gray-600">The button opens a WhatsApp chat. Meta sets its text.</p> : (
            <label className="block text-sm font-semibold">Button on the ads
              <select aria-label="Button" className={input} value={plan.cta} onChange={(e) => set({ cta: e.target.value })}>
                {(dest === "form" ? FORM_BUTTONS : SITE_BUTTONS).map((c) => <option key={c} value={c}>{button(c)}</option>)}
              </select>
            </label>
          )}
        </section>
        {dest === "form" && (++step, pageOk && !demo
          ? <LeadFormStep key={plan.page_id.trim()} clientId={clientId} account={plan.account} pageId={plan.page_id.trim()} chosen={plan.form} locked={false} suggestHigherIntent={isProperty || clinic} onChoose={(f) => set({ form: f })} />
          : <p className="bg-gray-100 p-4 text-sm">{demo ? "On a real client you choose the form here." : "Enter the Page ID to see its forms."}</p>)}

        <section aria-label="Pictures" className={section}>
          <h2 className={title}>{++step}. Pictures</h2>
          <PicturesStep clientId={clientId} pictures={plan.pictures} onAdd={(p) => set({ pictures: [...plan.pictures, p] })}
            onRemove={(n) => set({ pictures: plan.pictures.filter((_, i) => i !== n - 1), skip: skipWithout(plan.skip, "picture", n) })} />
        </section>
        <section aria-label="Texts" className={section}>
          <h2 className={title}>{++step}. Texts</h2>
          <TextsStep clientId={clientId} texts={plan.texts} onChange={(t) => { setReviewed(false); set({ texts: t }); }}
            onRemove={(n) => set({ texts: plan.texts.filter((_, i) => i !== n - 1), skip: skipWithout(plan.skip, "text", n) })} />
        </section>
        <section aria-label="Check the ads" className={section}>
          <h2 className={title}>{++step}. Check the ads</h2>
          <AdsTable plan={plan} noun={noun} currency={currency} onChange={set} />
        </section>
      </div>

      <section aria-label="Create" className="max-w-xl space-y-4 border-t pt-6">
        {problems.length > 0 && (
          <div><h3 className="font-semibold">Before the ads can be made</h3>
            <ul aria-label="Still to do" className="mt-2 list-disc space-y-1 pl-5 text-sm">{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
        )}
        {review && (
          <label className="flex items-start gap-3 bg-marker-soft p-4 text-sm">
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]" />
            <span>I read the notes under the texts and checked the wording. Meta decides in the end and may still refuse an ad.</span>
          </label>
        )}
        <Problem text={err} />
        {done && <p role="status">{done}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy !== null || !!why || !setUp || problems.length > 0 || (review && !reviewed)} aria-describedby={why ? "create-off" : undefined} onClick={() => void onCreate()}>
            {busy === "create" ? "Starting..." : count === 0 ? "Create paused ads" : `Create ${count} paused ad${count === 1 ? "" : "s"}`}
          </button>
          <button type="button" className={`${quiet} min-h-[46px]`} disabled={busy !== null || !setUp} onClick={() => void onSave()}>{busy === "save" ? "Saving..." : "Save draft"}</button>
        </div>
        {why && <p id="create-off" className="text-sm text-gray-600">{demo ? "Off because this is the demo client." : "Off because creating in Meta is switched off."}</p>}
      </section>
    </div>
  );
}
