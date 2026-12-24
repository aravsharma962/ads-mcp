"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { send } from "../creative/send";
import type { AdFormat, AdsResponse } from "@/lib/competitors/adlibrary";

const FORMAT: Record<AdFormat, string> = { image: "Image", video: "Video", carousel: "Carousel", unknown: "Format not known" };
const plural = (n: number) => `${n} ad${n === 1 ? "" : "s"}`;

/** Ads the person copied from the Meta Ad Library, and test ideas from them. `onIdeas` reloads the list the ideas are saved in. */
export default function AdNotes({ clientId, competitorId, canWrite, onIdeas }: { clientId: string; competitorId: string; canWrite: boolean; onIdeas: () => void }) {
  const base = `/api/clients/${clientId}/competitors/${competitorId}/ads`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<AdsResponse>(base, "Could not load their ads.", reload);
  const [text, setText] = useState("");
  const [format, setFormat] = useState<AdFormat>("unknown");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function add() {
    setBusy(true); setProblem(null); setDone(null);
    const r = await send<{ added: number; already_saved: number; left_out: number }>(base, "POST", { text, format });
    setBusy(false);
    if (!r.ok) { setProblem(r.error); return; }
    const d = r.data;
    setDone([`${plural(d.added)} saved.`, d.already_saved ? `${plural(d.already_saved)} already there.` : "", d.left_out ? `${plural(d.left_out)} left out. Paste the rest separately.` : ""].filter(Boolean).join(" "));
    setText(""); setReload((n) => n + 1);
  }
  async function ideas() {
    setBusy(true); setProblem(null); setDone(null);
    const r = await send(`${base}/ideas`, "POST");
    setBusy(false);
    if (!r.ok) { setProblem(r.error); return; }
    setDone("Ideas saved below, under Tests you could try."); onIdeas();
  }
  return (
    <section aria-label="Their ads" className="space-y-3 border-t pt-4">
      <h3 className="font-semibold">Their ads</h3>
      {loading && !data && <p role="status" className="text-sm text-gray-600">Loading their ads...</p>}
      {error && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{error}</p>}
      {data && !data.set_up && <p className="text-sm text-gray-700">Pasting ads is not set up yet. Ask the platform admin to run the database update 016_creative_images.sql.</p>}
      {data?.set_up && canWrite && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label className="block text-sm font-semibold">Text copied from their Meta Ad Library page
            <textarea rows={5} className="mt-1 block w-full rounded-md border p-2 font-normal" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <p className="text-sm text-gray-600">Open the page yourself, select everything, copy and paste. This app never opens the Ad Library. Phone numbers and emails are removed.</p>
          <label className="block text-sm font-semibold">If the format is not in the text, save it as
            <select className="mt-1 block rounded-md border p-2 font-normal" value={format} onChange={(e) => setFormat(e.target.value as AdFormat)}>{Object.entries(FORMAT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <button type="submit" disabled={busy || text.trim().length < 20} className="rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-60">{busy ? "Working..." : "Save these ads"}</button>
        </form>
      )}
      {problem && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{problem}</p>}
      {done && <p role="status" className="bg-gray-100 p-3 text-sm">{done}</p>}
      {data?.set_up && (data.ads.length === 0 ? <p className="text-sm text-gray-700">No ads saved yet.</p> : (
        <>
          <p className="text-sm text-gray-700">{plural(data.ads.length)}, longest running first. A long run is a hint that an ad works, not proof.</p>
          <ul>
            {data.ads.map((a) => (
              <li key={a.id} className="border-t py-3 text-sm">
                <p className="font-semibold">{a.advertiser || "Advertiser not in the text"}</p>
                <p className="text-gray-600">{FORMAT[a.format]}, {a.started_on ? `running since ${a.started_on}` : "start date not in the text"}</p>
                {a.ad_text ? <details className="mt-1"><summary className="cursor-pointer break-words">{a.ad_text.split("\n")[0].slice(0, 120)}</summary><p className="mt-1 whitespace-pre-wrap break-words">{a.ad_text}</p></details> : <p>No text.</p>}
              </li>
            ))}
          </ul>
          {canWrite && (data.ai_available
            ? <button type="button" disabled={busy} className="rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-60" onClick={ideas}>Suggest ideas we could test</button>
            : <p className="text-sm text-gray-700">AI is not set up, so ideas cannot be suggested. Read the oldest ads first and note what they have in common.</p>)}
        </>
      ))}
    </section>
  );
}
