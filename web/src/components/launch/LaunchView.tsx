"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import TargetPlanner from "./TargetPlanner";

type Accounts = { accounts: { platform: string; external_id: string }[]; currency: string };
type Done = { id: string; step: string };

async function post(clientId: string, body: Record<string, unknown>): Promise<Done> {
  const res = await fetch(`/api/clients/${clientId}/launch`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Could not create it. Nothing was created.");
  return data as Done;
}

export default function LaunchView({ clientId, isOwner, plan }: {
  clientId: string; isOwner: boolean;
  /** Starts the page with the target planner. `noun` is what the client pays for: lead, signup or sale. */
  plan?: { noun: string; target: number | null; objective: "OUTCOME_LEADS" | "OUTCOME_SALES" };
}) {
  const { data, error, loading } = useApi<Accounts>(`/api/clients/${clientId}/accounts`, "Could not load ad accounts.");
  const meta = (data?.accounts ?? []).filter((a) => a.platform === "meta");
  const [account, setAccount] = useState("");
  const acc = account || meta[0]?.external_id || "";

  const [cName, setCName] = useState("");
  const [budget, setBudget] = useState("");
  const [objective, setObjective] = useState<string>(plan?.objective ?? "OUTCOME_TRAFFIC");
  const [pixelId, setPixelId] = useState("");
  const conv = objective !== "OUTCOME_TRAFFIC";
  const pixelOk = !conv || /^\d{5,30}$/.test(pixelId.trim());
  const [target, setTarget] = useState(plan?.target ? String(plan.target) : "");
  const [cap, setCap] = useState(true);
  const goal = plan && conv && cap && Number(target) > 0 ? { cost_goal: Number(target) } : {};
  const goalOk = !("cost_goal" in goal) || !(Number(budget) > 0) || Number(budget) >= Number(target);
  const [campaign, setCampaign] = useState<Done | null>(null);
  const [adset, setAdset] = useState<Done | null>(null);
  const [aName, setAName] = useState("");
  const [countries, setCountries] = useState("IN");
  const [ageMin, setAgeMin] = useState("21");
  const [ageMax, setAgeMax] = useState("45");
  const [gender, setGender] = useState("all");
  const [ad, setAd] = useState<(Done & { creative_id?: string }) | null>(null);
  const [adName, setAdName] = useState("");
  const [pageId, setPageId] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [message, setMessage] = useState("");
  const [headline, setHeadline] = useState("");
  const [cta, setCta] = useState("LEARN_MORE");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Could not create it."); } finally { setBusy(false); }
  }
  const createCampaign = () => run(async () => {
    setCampaign(await post(clientId, { step: "campaign", account: acc, name: cName, daily_budget: Number(budget), objective, ...(conv ? { pixel_id: pixelId.trim() } : {}), ...goal }));
  });
  const createAdset = () => run(async () => {
    setAdset(await post(clientId, {
      step: "adset", account: acc, campaign_id: campaign?.id, name: aName, objective, ...(conv ? { pixel_id: pixelId.trim() } : {}), ...goal,
      countries: countries.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean),
      age_min: Number(ageMin), age_max: Number(ageMax), gender,
    }));
  });

  const createAd = () => run(async () => {
    setAd(await post(clientId, {
      step: "ad", account: acc, ad_set_id: adset?.id, name: adName, page_id: pageId.trim(), image_url: imageUrl.trim(),
      link_url: linkUrl.trim(), message, headline, call_to_action_type: cta,
    }) as Done & { creative_id?: string });
  });

  if (loading) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>;
  if (meta.length === 0) return <p className="rounded border p-4 text-sm text-gray-600">Connect a Meta ad account first (Accounts tab).</p>;
  if (!isOwner) return <p className="rounded border p-4 text-sm text-gray-600">Only the agency owner can create campaigns.</p>;

  const input = "w-full rounded border p-2 text-sm";
  return (
    <div className="space-y-8">
      {plan && (
        <div>
          <h2 className="text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">Start with the target</h2>
          <p className="mb-7 mt-2 max-w-[52ch] text-[17px] text-gray-700">Set what a {plan.noun} is worth to you. The campaign is built from that.</p>
          <TargetPlanner clientId={clientId} noun={plan.noun} currency={data?.currency ?? "INR"} target={target} budget={budget} cap={cap} locked={!!campaign}
            onTarget={setTarget} onBudget={setBudget} onCap={setCap} />
        </div>
      )}
      <div className="max-w-xl space-y-5">
      <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">
        Everything created here starts <b>PAUSED</b>. Nothing spends until you turn it on in Meta Ads Manager. Website campaigns only: Traffic, Sales or Leads.
      </p>
      {err && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{err}</p>}
      {meta.length > 1 && (
        <label className="block text-sm">Ad account
          <select aria-label="Ad account" className={input} value={acc} onChange={(e) => setAccount(e.target.value)}>
            {meta.map((m) => <option key={m.external_id} value={m.external_id}>{m.external_id}</option>)}
          </select>
        </label>
      )}
      <section aria-label="Step 1 campaign" className="space-y-2 rounded border p-3">
        <h2 className="font-medium">1. Campaign</h2>
        <label className="block text-sm">Campaign name
          <input aria-label="Campaign name" className={input} value={cName} onChange={(e) => setCName(e.target.value)} disabled={!!campaign} />
        </label>
        <label className="block text-sm">Objective
          <select aria-label="Objective" className={input} value={objective} onChange={(e) => setObjective(e.target.value)} disabled={!!campaign}>
            <option value="OUTCOME_TRAFFIC">Traffic</option><option value="OUTCOME_SALES">Sales</option><option value="OUTCOME_LEADS">Leads</option>
          </select>
        </label>
        {conv && (
          <>
            <label className="block text-sm">Pixel ID (numbers)
              <input aria-label="Pixel ID" inputMode="numeric" className={input} value={pixelId} onChange={(e) => setPixelId(e.target.value)} disabled={!!campaign} />
            </label>
            <p className="text-xs text-gray-600">Your pixel must already be firing this event, otherwise Meta cannot optimise.</p>
          </>
        )}
        {!plan && <label className="block text-sm">Daily budget ({data?.currency ?? "account currency"})
          <input aria-label="Daily budget" inputMode="decimal" className={input} value={budget} onChange={(e) => setBudget(e.target.value)} disabled={!!campaign} />
        </label>}
        {!goalOk && <p role="alert" className="text-sm text-over-ink">The daily budget must be at least the cost of one {plan?.noun}.</p>}
        {campaign
          ? <p role="status" className="text-sm text-emerald-800">Campaign created (paused). ID {campaign.id}</p>
          : <button type="button" onClick={createCampaign} disabled={busy || !cName.trim() || !(Number(budget) > 0) || !pixelOk || !goalOk} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
              {busy ? "Creating..." : "Create paused campaign"}
            </button>}
      </section>
      {campaign && (
        <section aria-label="Step 2 ad set" className="space-y-2 rounded border p-3">
          <h2 className="font-medium">2. Ad set (who sees it)</h2>
          <label className="block text-sm">Ad set name
            <input aria-label="Ad set name" className={input} value={aName} onChange={(e) => setAName(e.target.value)} disabled={!!adset} />
          </label>
          <label className="block text-sm">Countries (2-letter codes, comma separated)
            <input aria-label="Countries" className={input} value={countries} onChange={(e) => setCountries(e.target.value)} disabled={!!adset} />
          </label>
          <div className="flex gap-2">
            <label className="block flex-1 text-sm">Age from<input aria-label="Age from" inputMode="numeric" className={input} value={ageMin} onChange={(e) => setAgeMin(e.target.value)} disabled={!!adset} /></label>
            <label className="block flex-1 text-sm">Age to<input aria-label="Age to" inputMode="numeric" className={input} value={ageMax} onChange={(e) => setAgeMax(e.target.value)} disabled={!!adset} /></label>
            <label className="block flex-1 text-sm">Gender
              <select aria-label="Gender" className={input} value={gender} onChange={(e) => setGender(e.target.value)} disabled={!!adset}>
                <option value="all">All</option><option value="male">Men</option><option value="female">Women</option>
              </select>
            </label>
          </div>
          {adset
            ? <p role="status" className="text-sm text-emerald-800">Ad set created (paused). ID {adset.id}.</p>
            : <button type="button" onClick={createAdset} disabled={busy || !aName.trim()} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
                {busy ? "Creating..." : "Create paused ad set"}
              </button>}
        </section>
      )}
      {adset && (
        <section aria-label="Step 3 ad" className="space-y-2 rounded border p-3">
          <h2 className="font-medium">3. Ad (image and text)</h2>
          <label className="block text-sm">Ad name
            <input aria-label="Ad name" className={input} value={adName} onChange={(e) => setAdName(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Facebook Page ID (numbers)
            <input aria-label="Page ID" inputMode="numeric" className={input} value={pageId} onChange={(e) => setPageId(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Image link (public https)
            <input aria-label="Image URL" className={input} value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Website link (https)
            <input aria-label="Website URL" className={input} value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Primary text (max 500)
            <textarea aria-label="Primary text" className={input} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Headline (max 100)
            <input aria-label="Headline" className={input} maxLength={100} value={headline} onChange={(e) => setHeadline(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Button
            <select aria-label="Button" className={input} value={cta} onChange={(e) => setCta(e.target.value)} disabled={!!ad}>
              {["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "ORDER_NOW"].map((c) => <option key={c} value={c}>{c.replace(/_/g, " ").toLowerCase()}</option>)}
            </select>
          </label>
          {ad
            ? <p role="status" className="text-sm text-emerald-800">Ad created (paused). ID {ad.id}. Review it in Meta Ads Manager, then turn it on there.</p>
            : <button type="button" onClick={createAd} disabled={busy || !adName.trim() || !pageId.trim() || !imageUrl.trim() || !linkUrl.trim() || !message.trim() || !headline.trim()} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
                {busy ? "Creating..." : "Create paused ad"}
              </button>}
        </section>
      )}
      </div>
    </div>
  );
}
