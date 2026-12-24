"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { ANGLES, CONCEPT_CTAS, ctaLabel, LANGUAGE_LABEL, LANGUAGES, type ConceptsResponse, type ConceptView, type GenerateConceptsResponse, type Language } from "@/lib/creative/concept-types";
import { send } from "./send";
import { field, Flags, Loading, NotSetUp, primary, Problem, quiet } from "./ui";

type Draft = Record<"angle" | "audience" | "hook" | "primary_text" | "headline" | "cta" | "image_idea" | "reel_script", string> & { language: Language };
const EMPTY: Draft = { angle: "", audience: "", hook: "", primary_text: "", headline: "", cta: "LEARN_MORE", image_idea: "", reel_script: "", language: "en" };

const FIELDS: { key: keyof Omit<Draft, "cta" | "language">; label: string; max: number; rows?: number; needed?: boolean }[] = [
  { key: "angle", label: "Angle: the one reason to respond", max: 200, needed: true },
  { key: "audience", label: "Who it speaks to", max: 300, needed: true },
  { key: "hook", label: "Opening line", max: 200, needed: true },
  { key: "primary_text", label: "Main text", max: 1000, rows: 4, needed: true },
  { key: "headline", label: "Headline", max: 80, needed: true },
  { key: "image_idea", label: "Image idea (optional)", max: 800, rows: 2 },
  { key: "reel_script", label: "15-second reel script (optional)", max: 1500, rows: 4 },
];

function ConceptForm({ draft, busy, onChange, onSave }: { draft: Draft; busy: boolean; onChange: (d: Draft) => void; onSave: () => void }) {
  const set = (k: keyof Draft, v: string) => onChange({ ...draft, [k]: v } as Draft);
  const ready = FIELDS.every((f) => !f.needed || draft[f.key].trim().length > 1) && draft.primary_text.trim().length >= 5;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <form aria-label="Your own concept" className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
        {FIELDS.map((f) => (
          <label key={f.key} className="block font-semibold">{f.label}
            {f.rows ? <textarea rows={f.rows} maxLength={f.max} className={field} value={draft[f.key]} onChange={(e) => set(f.key, e.target.value)} />
              : <input maxLength={f.max} className={field} value={draft[f.key]} onChange={(e) => set(f.key, e.target.value)} />}
          </label>
        ))}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block font-semibold">Button<select className={field} value={draft.cta} onChange={(e) => set("cta", e.target.value)}>{CONCEPT_CTAS.map((c) => <option key={c} value={c}>{ctaLabel(c)}</option>)}</select></label>
          <label className="block font-semibold">Written in<select className={field} value={draft.language} onChange={(e) => set("language", e.target.value)}>{LANGUAGES.map((l) => <option key={l} value={l}>{LANGUAGE_LABEL[l]}</option>)}</select></label>
        </div>
        <button type="submit" disabled={busy || !ready} className={primary}>{busy ? "Saving..." : "Save concept"}</button>
      </form>
      <aside aria-label="Angles to try" className="self-start bg-gray-100 p-6">
        <h4 className="text-lg font-semibold">Angles to try</h4>
        <p className="mt-1 text-gray-700">Pick a different one for each concept. If two ads answer the same question, they are the same idea.</p>
        <ul className="mt-3 border-t border-gray-300">
          {ANGLES.map((a) => (
            <li key={a.name} className="border-b border-gray-300">
              <button type="button" className="w-full py-2 text-left hover:underline" onClick={() => set("angle", a.name)}><span className="font-semibold">{a.name}.</span> {a.ask}</button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

const asText = (c: ConceptView) => [c.hook, c.primary_text, `Headline: ${c.headline}`, `Button: ${ctaLabel(c.cta)}`].join("\n\n");

function Concept({ c, canWrite, canAi, busy, onLike, onImage, onCopyToForm, onRemove }: {
  c: ConceptView; canWrite: boolean; canAi: boolean; busy: boolean; onLike: () => void; onImage: () => void; onCopyToForm: () => void; onRemove: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const lang = c.language === "hi" ? "hi" : c.language === "hinglish" ? "hi-Latn" : "en";
  async function copy() {
    try { await navigator.clipboard.writeText(asText(c)); setCopied("Copied."); } catch { setCopied("Could not copy. Select the text instead."); }
  }
  return (
    <li className="border-t py-6">
      <h4 className="text-lg font-semibold">{c.angle}</h4>
      <p className="text-gray-600">For {c.audience}</p>
      <div lang={lang} className="mt-3 max-w-[62ch] space-y-2">
        <p className="text-lg font-semibold">{c.hook}</p>
        <p className="whitespace-pre-wrap">{c.primary_text}</p>
        <p><span lang="en" className="text-gray-600">Headline: </span>{c.headline}</p>
      </div>
      <p className="mt-2"><span className="text-gray-600">Button: </span>{ctaLabel(c.cta)}</p>
      {(c.image_idea || c.reel_script) && (
        <details className="mt-3">
          <summary className="cursor-pointer font-semibold">Image idea and reel script</summary>
          {c.image_idea && <p className="mt-2">{c.image_idea}</p>}
          {c.reel_script && <p lang={lang} className="mt-3 whitespace-pre-wrap">{c.reel_script}</p>}
        </details>
      )}
      <Flags flags={c.policy_flags} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className={quiet} onClick={copy}>Copy text</button>
        {canWrite && c.image_idea && <button type="button" className={quiet} onClick={onImage}>Make the image</button>}
        {canWrite && canAi && <button type="button" disabled={busy} className={quiet} onClick={onLike}>More like this</button>}
        {canWrite && <button type="button" className={quiet} onClick={onCopyToForm}>Change a copy</button>}
        {canWrite && (sure
          ? <><button type="button" disabled={busy} className={`${quiet} text-over-ink`} onClick={onRemove}>Yes, remove</button><button type="button" className={quiet} onClick={() => setSure(false)}>Keep</button></>
          : <button type="button" className={quiet} onClick={() => setSure(true)}>Remove</button>)}
        {copied && <span role="status" className="text-sm text-gray-700">{copied}</span>}
      </div>
    </li>
  );
}

export default function ConceptsView({ clientId, canWrite, likeId = null, onLike, onImage }: {
  clientId: string; canWrite: boolean;
  /** Set when the person asked for more like one concept. */
  likeId?: string | null; onLike: (id: string | null) => void; onImage: (idea: string) => void;
}) {
  const base = `/api/clients/${clientId}/creative/concepts`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<ConceptsResponse>(base, "Could not load the concepts.", reload);
  const [language, setLanguage] = useState<Language>("en");
  const [count, setCount] = useState("5");
  const [notes, setNotes] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"ai" | "save" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (loading && !data) return <Loading what="the concepts" />;
  if (error) return <Problem text={error} />;
  if (!data) return null;
  if (!data.set_up) return <NotSetUp />;
  const like = data.concepts.find((c) => c.id === likeId) ?? null;
  const canAi = data.ai_available;
  const nothingToGoOn = !data.has_profile && notes.trim().length < 10;
  const form = draft ?? (canAi ? null : EMPTY);

  async function run(kind: "ai" | "save", fn: () => Promise<string | null>) {
    setBusy(kind); setProblem(null); setDone(null);
    const failed = await fn();
    setBusy(null);
    if (failed) setProblem(failed); else setReload((n) => n + 1);
  }
  const generate = () => run("ai", async () => {
    const r = await send<GenerateConceptsResponse>(`${base}/generate`, "POST", { language, count: Number(count), notes: notes.trim(), ...(like ? { like_concept_id: like.id } : {}) });
    if (!r.ok) return r.error;
    const n = r.data.concepts.length, less = r.data.asked - n;
    setDone(`${n} new concept${n === 1 ? "" : "s"} saved below.${less > 0 ? ` You asked for ${r.data.asked}. The rest were left out because they were ${r.data.too_similar > 0 ? "too close to another idea" : "incomplete"}.` : ""}`);
    onLike(null);
    return null;
  });
  const save = () => run("save", async () => {
    const r = await send(base, "POST", form);
    if (!r.ok) return r.error;
    setDone("Concept saved below."); setDraft(null);
    return null;
  });
  const remove = (id: string) => run("save", async () => { const r = await send(`${base}/${id}`, "DELETE"); return r.ok ? null : r.error; });
  const toForm = (c: ConceptView) => { setDraft({ angle: c.angle, audience: c.audience, hook: c.hook, primary_text: c.primary_text, headline: c.headline, cta: c.cta, image_idea: c.image_idea, reel_script: c.reel_script, language: c.language }); document.getElementById("own-concept")?.scrollIntoView?.({ block: "start" }); };

  return (
    <div className="space-y-10">
      {canWrite && (
        <section aria-label="Get concepts" className="space-y-5">
          <div>
            <h3 className="text-2xl font-bold tracking-tight">{like ? `More like "${like.angle}"` : "Get different ideas, not new wording"}</h3>
            <p className="mt-1 max-w-[62ch] text-gray-700">Meta finds buyers mostly from the ad itself. Give it several ideas that speak to different people.</p>
          </div>
          {canAi ? (
            <form className="max-w-2xl space-y-4" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
              {!data.has_profile && <p className="bg-marker-soft p-4">The business profile is empty, so describe the offer in the notes.</p>}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block font-semibold">Language<select className={field} value={language} onChange={(e) => setLanguage(e.target.value as Language)}>{LANGUAGES.map((l) => <option key={l} value={l}>{LANGUAGE_LABEL[l]}</option>)}</select></label>
                <label className="block font-semibold">How many<select className={field} value={count} onChange={(e) => setCount(e.target.value)}>{[4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>
              </div>
              <label className="block font-semibold">Notes for this set{data.has_profile ? " (optional)" : ""}
                <textarea rows={3} maxLength={1500} className={field} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Offer, area, dates, anything true and new" />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" disabled={busy !== null || nothingToGoOn} className={primary}>{busy === "ai" ? "Writing, about a minute..." : `Write ${count} concepts`}</button>
                {like && <button type="button" className={quiet} onClick={() => onLike(null)}>Start fresh instead</button>}
                {!draft && <button type="button" className={quiet} onClick={() => setDraft(EMPTY)}>Write my own</button>}
              </div>
              <p className="text-sm text-gray-600">Uses the business profile, approved Brain sources, the target and ads that worked. Check every fact before you use it.</p>
            </form>
          ) : <p className="max-w-[62ch] bg-marker-soft p-4">AI is not set up, so concepts cannot be written for you. Use the form and the list of angles below.</p>}
        </section>
      )}
      <Problem text={problem} />
      {done && <p role="status" className="bg-gray-100 p-3">{done}</p>}
      {canWrite && form && (
        <section id="own-concept" aria-label="Write your own" className="scroll-mt-4 space-y-4">
          <div className="flex items-baseline justify-between gap-4"><h3 className="text-xl font-bold">Write your own</h3>{canAi && <button type="button" className={quiet} onClick={() => setDraft(null)}>Close</button>}</div>
          <ConceptForm draft={form} busy={busy !== null} onChange={setDraft} onSave={save} />
        </section>
      )}
      <section aria-label="Saved concepts">
        <h3 className="text-xl font-bold">Saved concepts</h3>
        {data.concepts.length === 0
          ? <p className="mt-2 text-gray-700">{canWrite ? "None yet. Your first set will appear here." : "None yet. Your role can read concepts but not add them."}</p>
          : <><p className="mt-1 text-sm text-gray-600">{data.policy_note}</p>
            <ul className="mt-4">{data.concepts.map((c) => (
              <Concept key={c.id} c={c} canWrite={canWrite} canAi={canAi} busy={busy !== null} onImage={() => onImage(c.image_idea)} onCopyToForm={() => toForm(c)} onRemove={() => remove(c.id)}
                onLike={() => { onLike(c.id); setLanguage(c.language); window.scrollTo?.({ top: 0 }); }} />
            ))}</ul></>}
      </section>
    </div>
  );
}
