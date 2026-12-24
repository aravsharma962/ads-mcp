"use client";

import { useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { Flags, Problem, field, quiet } from "@/components/creative/ui";
import type { AssetRow } from "@/lib/creative/assets";
import type { ConceptsResponse } from "@/lib/creative/concept-types";
import { MAX_DESCRIPTION, MAX_HEADLINE, MAX_MESSAGE, MAX_TEXTS, textFlags, type BulkText } from "@/lib/bulk/plan";
import { readSheet } from "@/lib/bulk/sheet";

export const isBlank = (t: BulkText) => !t.message.trim() && !t.headline.trim() && !t.description.trim();
const EMPTY: BulkText = { message: "", headline: "", description: "" };

export default function TextsStep({ clientId, texts, onChange, onRemove }: {
  clientId: string; texts: BulkText[]; onChange: (t: BulkText[]) => void; onRemove: (n: number) => void;
}) {
  const [panel, setPanel] = useState<"saved" | "paste" | null>(null);
  const [opened, setOpened] = useState(false);      // stays loaded, so approved headlines are offered while typing
  const [paste, setPaste] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [added, setAdded] = useState<string | null>(null);
  const used = texts.filter((t) => !isBlank(t)).length, room = MAX_TEXTS - used;
  const set = (i: number, p: Partial<BulkText>) => onChange(texts.map((t, n) => (n === i ? { ...t, ...p } : t)));
  /** New texts take the place of empty boxes first, so no number changes for a text that is already filled in. */
  function add(more: BulkText[]) {
    const next = [...texts];
    for (const t of more) { const i = next.findIndex(isBlank); if (i >= 0) next[i] = t; else if (next.length < MAX_TEXTS) next.push(t); }
    onChange(next);
  }
  function readPaste() {
    const r = readSheet(paste, room);
    add(r.texts); setErrors(r.errors);
    setAdded(r.texts.length ? `${r.texts.length} text${r.texts.length === 1 ? "" : "s"} added.` : null);
    if (r.texts.length && !r.errors.length) setPaste("");
  }
  const count = (v: string, max: number) => <span className={v.trim().length > max ? "font-normal text-over-ink" : "font-normal text-gray-600"}>{v.trim().length} of {max}</span>;

  return (
    <div className="space-y-5">
      <ol className="space-y-6">
        {texts.map((t, i) => (
          <li key={i} className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold">Text {i + 1}</h3>
              {texts.length > 1 && <button type="button" aria-label={`Remove text ${i + 1}`} className={quiet} onClick={() => onRemove(i + 1)}>Remove</button>}
            </div>
            <label className="block text-sm font-semibold">Main text {count(t.message, MAX_MESSAGE)}
              <textarea aria-label={`Main text ${i + 1}`} rows={3} className={field} value={t.message} maxLength={2000} onChange={(e) => set(i, { message: e.target.value })} />
            </label>
            <label className="block text-sm font-semibold">Headline {count(t.headline, MAX_HEADLINE)}
              <input aria-label={`Headline ${i + 1}`} list="approved-headlines" className={field} value={t.headline} maxLength={300} onChange={(e) => set(i, { headline: e.target.value })} />
            </label>
            <label className="block text-sm font-semibold">Description, optional {count(t.description, MAX_DESCRIPTION)}
              <input aria-label={`Description ${i + 1}`} className={field} value={t.description} maxLength={500} onChange={(e) => set(i, { description: e.target.value })} />
            </label>
            <Flags flags={textFlags(t)} />
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={quiet} disabled={texts.length >= MAX_TEXTS} onClick={() => onChange([...texts, EMPTY])}>Add another text</button>
        <button type="button" className={quiet} aria-expanded={panel === "saved"} onClick={() => { setOpened(true); setPanel(panel === "saved" ? null : "saved"); }}>Use a saved text</button>
        <button type="button" className={quiet} aria-expanded={panel === "paste"} onClick={() => setPanel(panel === "paste" ? null : "paste")}>Paste from a spreadsheet</button>
      </div>
      {room === 0 && <p className="text-sm text-gray-600">You can use up to {MAX_TEXTS} texts in one run.</p>}
      {opened && <div hidden={panel !== "saved"}><SavedTexts clientId={clientId} full={room === 0} onPick={(t) => add([t])} /></div>}
      {panel === "paste" && (
        <div className="space-y-3 bg-gray-100 p-4">
          <label className="block text-sm font-semibold">Rows from your spreadsheet
            <textarea aria-label="Rows from your spreadsheet" rows={5} className={`${field} bg-white font-mono text-sm`} value={paste} onChange={(e) => { setPaste(e.target.value); setErrors([]); setAdded(null); }} />
          </label>
          <p className="text-sm text-gray-700">Copy the cells with their first row. The first row must say: text, headline, description. The description column is optional.</p>
          <button type="button" className={`${quiet} bg-white`} disabled={!paste.trim() || room === 0} onClick={readPaste}>Add these rows</button>
          {added && <p role="status" className="text-sm">{added}</p>}
          {errors.length > 0 && <ul role="alert" className="space-y-1 rounded-md bg-over-soft p-3 text-sm text-over-ink">{errors.slice(0, 20).map((e) => <li key={e}>{e}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}

/** Whole concepts, and main texts that were approved in Creative. Approved headlines are offered while typing a headline. */
function SavedTexts({ clientId, full, onPick }: { clientId: string; full: boolean; onPick: (t: BulkText) => void }) {
  const concepts = useApi<ConceptsResponse>(`/api/clients/${clientId}/creative/concepts`, "Could not load the concepts.");
  const assets = useApi<{ assets: AssetRow[] }>(`/api/clients/${clientId}/creative`, "Could not load the approved texts.");
  const approved = (assets.data?.assets ?? []).filter((a) => a.status === "approved");
  const rows = [
    ...(concepts.data?.concepts ?? []).slice(0, 30).map((c) => ({ id: c.id, from: `Concept: ${c.angle}`, text: { message: c.primary_text, headline: c.headline, description: "" } })),
    ...approved.filter((a) => a.kind === "primary_text").slice(0, 30).map((a) => ({ id: a.id, from: "Approved main text", text: { message: a.content, headline: "", description: "" } })),
  ];
  const error = concepts.error ?? assets.error;
  return (
    <div className="bg-gray-100 p-4">
      <datalist id="approved-headlines">{approved.filter((a) => a.kind === "headline").slice(0, 50).map((a) => <option key={a.id} value={a.content} />)}</datalist>
      {(concepts.loading || assets.loading) && <p role="status" className="text-sm text-gray-600">Loading saved texts...</p>}
      <Problem text={error} />
      {!concepts.loading && !assets.loading && !error && rows.length === 0 && <p className="text-sm text-gray-700">There are no concepts or approved texts yet. Make some in <a href={`/clients/${clientId}/creative`} className="font-semibold underline underline-offset-4">Creative</a>.</p>}
      {rows.length > 0 && (
        <ul aria-label="Saved texts" className="max-h-80 divide-y divide-gray-300 overflow-y-auto">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start gap-3 py-3 text-sm">
              <span className="min-w-0 flex-1"><span className="block text-gray-600">{r.from}</span>
                {r.text.headline && <span className="block break-words font-semibold">{r.text.headline}</span>}
                <span className="line-clamp-3 break-words">{r.text.message}</span></span>
              <button type="button" className={`${quiet} shrink-0 bg-white`} disabled={full} aria-label={`Use this text: ${(r.text.headline || r.text.message).slice(0, 60)}`} onClick={() => onPick(r.text)}>Use</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
