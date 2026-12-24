"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { HOUSING_REFUSED, housingCountries, looksLikeProperty, mentionsRera } from "@/lib/launch/property";
import { placesProblem, reachOf } from "@/lib/launch/targeting";
import AudienceFields, { FIRST_AUDIENCE, placeText, radiusOk, splitCountries, toPlaces, type AudienceState } from "./AudienceFields";
import LaunchSummary from "./LaunchSummary";
import LeadFormStep from "./LeadFormStep";
import ImagePicker from "@/components/creative/ImagePicker";
import VideoPicker from "@/components/video/VideoPicker";
import TargetPlanner from "./TargetPlanner";

const DESTINATIONS = [
  ["website", "Website", "People open your page. Needs a pixel that records leads."],
  ["form", "Form on Facebook and Instagram", "People fill in a short form without leaving the app. No pixel needed."],
  ["whatsapp", "WhatsApp chat", "People start a chat with the business. The Page needs a WhatsApp number connected to it."],
] as const;
type Dest = (typeof DESTINATIONS)[number][0];

type Accounts = { accounts: { platform: string; external_id: string }[]; currency: string };
type Done = { id: string; step: string };

async function post(clientId: string, body: Record<string, unknown>): Promise<Done> {
  const res = await fetch(`/api/clients/${clientId}/launch`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "No clear answer came back. Look in Meta Ads Manager before trying again.");
  return data as Done;
}

export default function LaunchView({ clientId, isOwner, plan, property = false, clinic = false }: {
  clientId: string; isOwner: boolean;
  /** Starts the page with the target planner. `noun` is what the client pays for: lead, signup or sale. */
  plan?: { noun: string; target: number | null; objective: "OUTCOME_LEADS" | "OUTCOME_SALES" };
  /** What the client's name and profile say about the business. */
  property?: boolean; clinic?: boolean;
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
  const [leadsTo, setLeadsTo] = useState<Dest>("website");
  const dest: Dest = objective === "OUTCOME_LEADS" ? leadsTo : "website";
  const needsPixel = conv && dest === "website";
  const pixelOk = !needsPixel || /^\d{5,30}$/.test(pixelId.trim());
  const [target, setTarget] = useState(plan?.target ? String(plan.target) : "");
  const [cap, setCap] = useState(true);
  const goal = plan && conv && cap && Number(target) > 0 ? { cost_goal: Number(target) } : {};
  const goalOk = !("cost_goal" in goal) || !(Number(budget) > 0) || Number(budget) >= Number(target);
  const [campaign, setCampaign] = useState<Done | null>(null);
  const [adset, setAdset] = useState<Done | null>(null);
  const [aName, setAName] = useState("");
  const [aud, setAud] = useState<AudienceState>(FIRST_AUDIENCE);
  const [form, setForm] = useState<{ id: string; name: string } | null>(null);
  const [ad, setAd] = useState<(Done & { creative_id?: string }) | null>(null);
  const [adName, setAdName] = useState("");
  const [pageId, setPageId] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [library, setLibrary] = useState(false);
  const [media, setMedia] = useState<"picture" | "video">("picture");
  /** The library video, once Meta has it ready. */
  const [videoId, setVideoId] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [message, setMessage] = useState("");
  const [headline, setHeadline] = useState("");
  const [cta, setCta] = useState("LEARN_MORE");
  const pageOk = /^\d{5,30}$/.test(pageId.trim());

  const countries = splitCountries(aud.countries);
  const places = toPlaces(aud.places);
  const placeMsg = countries.some((c) => !/^[A-Z]{2}$/.test(c)) ? "Use 2-letter country codes, for example IN or AE." : placesProblem(countries, places);
  const audienceOk = !placeMsg && aud.places.every((p) => radiusOk(p.radius));
  const reach = reachOf(countries, places);
  const isProperty = property || looksLikeProperty([cName, aName, adName, message, headline]);
  const housing = isProperty && housingCountries(reach).length > 0;
  /** The server refuses property ads in some countries, so it is told the countries whenever that can matter. */
  const reachBody = isProperty || housingCountries(reach).length > 0 ? { countries: reach } : {};
  const destBody = dest === "website" ? {} : { destination: dest };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Could not create it."); } finally { setBusy(false); }
  }
  const createCampaign = () => run(async () => {
    setCampaign(await post(clientId, { step: "campaign", account: acc, name: cName, daily_budget: Number(budget), objective, ...(needsPixel ? { pixel_id: pixelId.trim() } : {}), ...goal, ...destBody, ...reachBody }));
  });
  const createAdset = () => run(async () => {
    setAdset(await post(clientId, {
      step: "adset", account: acc, campaign_id: campaign?.id, name: aName, objective, ...(needsPixel ? { pixel_id: pixelId.trim() } : {}), ...goal,
      ...destBody, ...(dest === "website" ? {} : { page_id: pageId.trim() }),
      countries, places, interests: aud.interests, similar_people: aud.similar,
      age_min: Number(aud.ageMin), age_max: Number(aud.ageMax), gender: aud.gender,
    }));
  });

  const createAd = () => run(async () => {
    setAd(await post(clientId, {
      step: "ad", account: acc, ad_set_id: adset?.id, name: adName, page_id: pageId.trim(), ...(media === "video" ? { video: videoId } : { image_url: imageUrl.trim() }),
      ...(dest === "website" ? { link_url: linkUrl.trim() } : {}), message, headline, ...(dest === "whatsapp" ? {} : { call_to_action_type: cta }),
      ...destBody, ...(dest === "form" ? { lead_form_id: form?.id } : {}), ...reachBody,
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
        Everything created here starts <b>PAUSED</b>. Nothing spends until you turn it on in Meta Ads Manager. Traffic and Sales send people to a website. Leads can also use a form or WhatsApp.
      </p>
      {err && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{err}</p>}
      {meta.length > 1 && (
        <label className="block text-sm">Ad account
          <select aria-label="Ad account" className={input} value={acc} onChange={(e) => setAccount(e.target.value)}>
            {meta.map((m) => <option key={m.external_id} value={m.external_id}>{m.external_id}</option>)}
          </select>
        </label>
      )}
      <AudienceFields clientId={clientId} account={acc} value={aud} locked={!!adset} problem={placeMsg && `${placeMsg.charAt(0).toUpperCase()}${placeMsg.slice(1).replace(/\.$/, "")}.`} onChange={setAud} />
      {housing && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{HOUSING_REFUSED}</p>}
      {isProperty && !housing && (
        <p role="status" className="bg-marker-soft p-3 text-sm">{mentionsRera(`${message} ${headline}`)
          ? "Property ad: the text mentions RERA. Check that the registration number is right."
          : "Property ad: put the project's RERA registration number in the ad text or on the image. RERA rules ask for it in ads for registered projects."}</p>
      )}
      <section aria-label="Step 1 campaign" className="space-y-2 rounded border p-3">
        <h2 className="font-medium">1. Campaign</h2>
        <label className="block text-sm">Campaign name
          <input aria-label="Campaign name" className={input} value={cName} onChange={(e) => setCName(e.target.value)} disabled={!!campaign} />
        </label>
        <label className="block text-sm">Objective
          <select aria-label="Objective" className={input} value={objective} onChange={(e) => { setObjective(e.target.value); setCta("LEARN_MORE"); }} disabled={!!campaign}>
            <option value="OUTCOME_TRAFFIC">Traffic</option><option value="OUTCOME_SALES">Sales</option><option value="OUTCOME_LEADS">Leads</option>
          </select>
        </label>
        {objective === "OUTCOME_LEADS" && (
          <fieldset className="border-t pt-3 text-sm" disabled={!!campaign}>
            <legend className="float-left mb-1 w-full font-semibold">Where should people go?</legend>
            <div className="clear-both space-y-2">
              {DESTINATIONS.map(([k, label, help]) => (
                <label key={k} className="flex items-start gap-3 py-1">
                  <input type="radio" name="destination" value={k} aria-label={label} checked={dest === k} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]"
                    onChange={() => { setLeadsTo(k); setCta(k === "form" ? "SIGN_UP" : "LEARN_MORE"); }} />
                  <span><span className="block">{label}</span><span className="block text-gray-600">{help}</span></span>
                </label>
              ))}
            </div>
            {dest === "whatsapp" && (
              <p className="mt-2 bg-marker-soft p-3">Meta counts a chat that is started as the result{"cost_goal" in goal ? ", so your cost goal is per chat, not per lead" : ""}. Today counts chats too, so the target there is also read as a cost per chat.</p>
            )}
          </fieldset>
        )}
        {needsPixel && (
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
          : <button type="button" onClick={createCampaign} disabled={busy || !cName.trim() || !(Number(budget) > 0) || !pixelOk || !goalOk || !audienceOk || housing} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
              {busy ? "Creating..." : "Create paused campaign"}
            </button>}
      </section>
      {campaign && (
        <section aria-label="Step 2 ad set" className="space-y-2 rounded border p-3">
          <h2 className="font-medium">2. Ad set (the audience above)</h2>
          <label className="block text-sm">Ad set name
            <input aria-label="Ad set name" className={input} value={aName} onChange={(e) => setAName(e.target.value)} disabled={!!adset} />
          </label>
          {dest !== "website" && (
            <label className="block text-sm">Facebook Page ID (numbers)
              <input aria-label="Page ID" inputMode="numeric" className={input} value={pageId} onChange={(e) => setPageId(e.target.value)} disabled={!!adset} />
              <span className="mt-1 block text-xs text-gray-600">{dest === "form" ? "The form lives on this Page. The connected Meta login must manage it." : "Chats go to the WhatsApp number connected to this Page."}</span>
            </label>
          )}
          {adset
            ? <p role="status" className="text-sm text-emerald-800">Ad set created (paused). ID {adset.id}.</p>
            : <button type="button" onClick={createAdset} disabled={busy || !aName.trim() || !audienceOk || housing || (dest !== "website" && !pageOk)} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
                {busy ? "Creating..." : "Create paused ad set"}
              </button>}
        </section>
      )}
      {adset && dest === "form" && (
        <LeadFormStep clientId={clientId} account={acc} pageId={pageId.trim()} chosen={form} locked={!!ad} suggestHigherIntent={isProperty || clinic} onChoose={setForm} />
      )}
      {adset && (
        <section aria-label="Step 3 ad" className="space-y-2 rounded border p-3">
          <h2 className="font-medium">{dest === "form" ? "4" : "3"}. Ad ({media} and text)</h2>
          <label className="block text-sm">Ad name
            <input aria-label="Ad name" className={input} value={adName} onChange={(e) => setAdName(e.target.value)} disabled={!!ad} />
          </label>
          {dest === "website" ? (
          <label className="block text-sm">Facebook Page ID (numbers)
            <input aria-label="Page ID" inputMode="numeric" className={input} value={pageId} onChange={(e) => setPageId(e.target.value)} disabled={!!ad} />
          </label>
          ) : <p className="text-sm text-gray-600">Page {pageId.trim()}, the same as in the ad set.</p>}
          <fieldset className="text-sm" disabled={!!ad || busy}>
            <legend className="font-semibold">What should the ad show?</legend>
            <div className="mt-1 flex gap-6">
              {([["picture", "Picture"], ["video", "Video"]] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 py-1">
                  <input type="radio" name="media" checked={media === k} className="h-5 w-5 accent-[var(--color-black)]" onChange={() => { setMedia(k); setVideoId(null); }} />{label}
                </label>
              ))}
            </div>
          </fieldset>
          {media === "video" ? <VideoPicker key={acc} clientId={clientId} account={acc} locked={!!ad || busy} onReady={setVideoId} /> : <>
          <label className="block text-sm">Image link (public https)
            <input aria-label="Image URL" className={input} value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} disabled={!!ad} />
          </label>
          {!ad && (library
            ? <ImagePicker clientId={clientId} onPick={setImageUrl} />
            : <button type="button" onClick={() => setLibrary(true)} className="text-sm font-semibold underline underline-offset-4">Choose from your image library</button>)}
          </>}
          {dest === "website" && <label className="block text-sm">Website link (https)
            <input aria-label="Website URL" className={input} value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} disabled={!!ad} />
          </label>}
          <label className="block text-sm">Primary text (max 500)
            <textarea aria-label="Primary text" className={input} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} disabled={!!ad} />
          </label>
          <label className="block text-sm">Headline (max 100)
            <input aria-label="Headline" className={input} maxLength={100} value={headline} onChange={(e) => setHeadline(e.target.value)} disabled={!!ad} />
          </label>
          {dest === "whatsapp" ? <p className="text-sm text-gray-600">The button opens a WhatsApp chat. Meta sets its text.</p> : <label className="block text-sm">Button
            <select aria-label="Button" className={input} value={cta} onChange={(e) => setCta(e.target.value)} disabled={!!ad}>
              {(dest === "form" ? ["SIGN_UP", "LEARN_MORE", "GET_QUOTE"] : ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "ORDER_NOW"]).map((c) => <option key={c} value={c}>{c.replace(/_/g, " ").toLowerCase()}</option>)}
            </select>
          </label>}
          {ad
            ? <p role="status" className="text-sm text-emerald-800">Ad created (paused). ID {ad.id}. Review it in Meta Ads Manager, then turn it on there.</p>
            : <button type="button" onClick={createAd} disabled={busy || !adName.trim() || !pageId.trim() || (media === "video" ? !videoId : !imageUrl.trim()) || (dest === "website" && !linkUrl.trim()) || (dest === "form" && !form) || housing || !message.trim() || !headline.trim()} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
                {busy ? "Creating..." : "Create paused ad"}
              </button>}
        </section>
      )}
      {campaign && adset && ad && (
        <LaunchSummary destination={dest} conversions={conv} property={isProperty} where={[...aud.places.map((p) => placeText(p) + (p.radius.trim() ? ` and ${p.radius.trim()} km around` : "")), ...countries].join("; ")}
          lines={[
            { label: "Campaign", name: cName, id: campaign.id }, { label: "Ad set", name: aName, id: adset.id },
            ...(dest === "form" && form ? [{ label: "Form", name: form.name, id: form.id }] : []), { label: "Ad", name: adName, id: ad.id },
          ]} />
      )}
      </div>
    </div>
  );
}
