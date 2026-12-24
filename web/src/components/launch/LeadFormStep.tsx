"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";

type Form = { id: string; name: string; leads: number | null; questions: string[] };
const FIELDS = [["FULL_NAME", "Full name"], ["PHONE", "Phone number"], ["EMAIL", "Email"], ["CITY", "City"]] as const;
const MAX_QUESTIONS = 5;

/** Pick an instant form of the Page or make one. The answers people give are never loaded here. */
export default function LeadFormStep({ clientId, account, pageId, chosen, locked, suggestHigherIntent, onChoose }: {
  clientId: string; account: string; pageId: string; chosen: { id: string; name: string } | null; locked: boolean;
  suggestHigherIntent: boolean; onChoose: (f: { id: string; name: string } | null) => void;
}) {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<{ forms: Form[] }>(
    `/api/clients/${clientId}/launch/forms?${new URLSearchParams({ account, page_id: pageId })}`, "The forms could not be loaded.", reload);
  const [made, setMade] = useState<Form[]>([]);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [website, setWebsite] = useState("");
  const [thanks, setThanks] = useState("Thank you. We will call you soon.");
  const [fields, setFields] = useState<string[]>(["FULL_NAME", "PHONE"]);
  const [custom, setCustom] = useState<string[]>([]);
  const [higher, setHigher] = useState(suggestHigherIntent);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const forms = [...made, ...(data?.forms ?? []).filter((f) => !made.some((m) => m.id === f.id))];
  const count = fields.length + custom.length;
  const https = (v: string) => /^https:\/\/\S+\.\S+/i.test(v.trim());
  const ready = name.trim() && https(privacy) && https(website) && thanks.trim().length >= 3 && count <= MAX_QUESTIONS
    && (fields.includes("PHONE") || fields.includes("EMAIL")) && custom.every((q) => q.trim().length >= 3);
  const input = "w-full rounded border p-2 text-sm";

  async function create() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/clients/${clientId}/launch/forms`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          account, page_id: pageId, name: name.trim(), privacy_url: privacy.trim(), website_url: website.trim(), thank_you: thanks.trim(),
          fields, custom_questions: custom.map((q) => q.trim()), higher_intent: higher,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.id) throw new Error(body.error ?? "The form may or may not have been made. Load the list again before a second try.");
      const f = { id: String(body.id), name: name.trim(), leads: 0, questions: [] };
      setMade((m) => [f, ...m]); setMaking(false); onChoose({ id: f.id, name: f.name });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The form may or may not have been made. Load the list again before a second try.");
    } finally { setBusy(false); }
  }

  const picked = forms.find((f) => f.id === chosen?.id);
  return (
    <section aria-label="Lead form" className="space-y-3 rounded border p-3">
      <h2 className="font-medium">3. Form</h2>
      <p className="text-sm text-gray-600">The answers people give stay in Meta (Leads Centre in Meta Business Suite). This app does not download them.</p>
      {loading && <p role="status" className="text-sm text-gray-600">Loading the forms of this Page...</p>}
      {error && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{error}</p>}
      {!loading && !error && forms.length === 0 && <p className="text-sm text-gray-600">This Page has no active form yet. Make one below.</p>}
      {forms.length > 0 && (
        <label className="block text-sm">Form to use
          <select aria-label="Form to use" className={input} value={chosen?.id ?? ""} disabled={locked}
            onChange={(e) => { const f = forms.find((x) => x.id === e.target.value); onChoose(f ? { id: f.id, name: f.name } : null); }}>
            <option value="">Choose a form</option>
            {forms.map((f) => <option key={f.id} value={f.id}>{f.leads ? `${f.name} (${f.leads.toLocaleString("en-IN")} leads)` : f.name}</option>)}
          </select>
        </label>
      )}
      {picked && picked.questions.length > 0 && <p className="text-sm text-gray-600">Asks for: {picked.questions.join(", ")}</p>}
      {!locked && !loading && (
        <div className="flex flex-wrap gap-2">
          {!making && <button type="button" className="rounded border px-3 py-1.5 text-sm hover:bg-gray-100" onClick={() => setMaking(true)}>Make a new form</button>}
          <button type="button" className="rounded border px-3 py-1.5 text-sm hover:bg-gray-100" onClick={() => setReload((n) => n + 1)}>Load the list again</button>
        </div>
      )}
      {making && !locked && (
        <div className="space-y-3 border-t pt-3">
          <h3 className="font-medium">New form</h3>
          <label className="block text-sm">Form name (only you see it)
            <input aria-label="Form name" className={input} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <fieldset className="text-sm">
            <legend>Ask for (up to {MAX_QUESTIONS} in total)</legend>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
              {FIELDS.map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 py-1">
                  <input type="checkbox" className="h-5 w-5 accent-[var(--color-black)]" checked={fields.includes(k)} disabled={!fields.includes(k) && count >= MAX_QUESTIONS}
                    onChange={(e) => setFields(FIELDS.map(([x]) => x as string).filter((x) => (x === k ? e.target.checked : fields.includes(x))))} />{label}
                </label>
              ))}
            </div>
          </fieldset>
          {!fields.includes("PHONE") && !fields.includes("EMAIL") && <p role="alert" className="text-sm text-over-ink">Ask for a phone number or an email, or you cannot reach the person.</p>}
          {custom.map((q, n) => (
            <div key={n} className="flex items-end gap-2">
              <label className="block min-w-0 flex-1 text-sm">Your question {n + 1}
                <input aria-label={`Your question ${n + 1}`} className={input} maxLength={80} value={q} onChange={(e) => setCustom(custom.map((x, i) => (i === n ? e.target.value : x)))} />
              </label>
              <button type="button" aria-label={`Remove question ${n + 1}`} className="rounded border px-3 py-2 text-sm hover:bg-gray-100" onClick={() => setCustom(custom.filter((_, i) => i !== n))}>Remove</button>
            </div>
          ))}
          {count < MAX_QUESTIONS && <button type="button" className="rounded border px-3 py-1.5 text-sm hover:bg-gray-100" onClick={() => setCustom([...custom, ""])}>Add your own question</button>}
          <p className="text-xs text-gray-600">Do not ask about health, religion, caste, ID numbers or bank details. Meta does not allow it.</p>
          <label className="block text-sm">Privacy policy link (https)
            <input aria-label="Privacy policy link" inputMode="url" className={input} value={privacy} onChange={(e) => setPrivacy(e.target.value)} />
          </label>
          <label className="block text-sm">Text after sending (max 200)
            <textarea aria-label="Text after sending" className={input} maxLength={200} value={thanks} onChange={(e) => setThanks(e.target.value)} />
          </label>
          <label className="block text-sm">Website link shown after sending (https)
            <input aria-label="Website link after sending" inputMode="url" className={input} value={website} onChange={(e) => setWebsite(e.target.value)} />
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={higher} onChange={(e) => setHigher(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]" />
            <span><span className="block font-semibold">Ask people to check their answers before sending</span>
              <span className="block text-gray-600">Meta calls this higher intent. Usually fewer leads, but more serious ones.{suggestHigherIntent ? " A good choice for clinics and property." : ""}</span></span>
          </label>
          <p className="bg-marker-soft p-3 text-sm">A form cannot be edited or deleted here once it is made. Check it before you create it.</p>
          {err && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{err}</p>}
          <button type="button" onClick={create} disabled={busy || !ready} className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50">{busy ? "Creating..." : "Create form"}</button>
        </div>
      )}
    </section>
  );
}
