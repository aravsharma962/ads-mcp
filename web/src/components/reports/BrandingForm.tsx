"use client";

import { useEffect, useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { DEFAULT_ACCENT, normHex, readable } from "@/lib/reports/colour";
import { messageOf, send } from "./send";

type Data = { set_up: boolean; message?: string; display_name: string; accent: string; contact_line: string; logo: string | null };
type Logo = { kind: "keep" } | { kind: "remove" } | { kind: "upload"; data: string } | { kind: "url"; url: string };
const MAX = 200 * 1024;

const readFile = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error("The logo file could not be read. Choose it again."));
  r.readAsDataURL(f);
});

/** Owner only. How the agency looks on reports; nothing else in the app changes. */
export default function BrandingForm() {
  const { data, error, loading } = useApi<Data>("/api/branding", "Could not load the report branding.");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [accent, setAccent] = useState("");
  const [logo, setLogo] = useState<Logo>({ kind: "keep" });
  const [preview, setPreview] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const fill = (d: Data) => { setName(d.display_name ?? ""); setContact(d.contact_line ?? ""); setAccent(d.accent ?? ""); setPreview(d.logo ?? null); setLogo({ kind: "keep" }); setLogoUrl(""); };
  useEffect(() => { if (data) fill(data); }, [data]);

  const hex = normHex(accent);
  const colourNote = accent.trim() === "" ? "Empty means the standard blue." : !hex ? "Write it like #0b5475." : !readable(hex) ? "Too light to read on white, so reports use the standard blue." : "Readable on white.";
  const field = "mt-1 block w-full rounded-md border px-3 py-2.5 font-normal";

  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(null); setSaved(false);
    if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) return setErr("The logo must be a PNG, JPEG or WebP image.");
    if (f.size > MAX) return setErr("The logo is larger than 200 KB. Save a smaller version and try again.");
    try {
      const uri = await readFile(f);
      setLogo({ kind: "upload", data: uri.slice(uri.indexOf(",") + 1) }); setPreview(uri); setLogoUrl("");
    } catch (e) { setErr(messageOf(e)); }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null); setSaved(false);
    try {
      const url = logoUrl.trim();
      fill(await send<Data>("PUT", "/api/branding", { display_name: name, contact_line: contact, accent, logo: url ? { kind: "url", url } : logo }));
      setSaved(true);
    } catch (x) { setErr(messageOf(x)); } finally { setBusy(false); }
  }

  return (
    <section aria-label="Report branding">
      <h1 className="text-3xl font-bold tracking-tight">Your name on reports</h1>
      <p className="mt-2 text-gray-700">Clients see this on shared links and PDFs. Links you already made keep the look they had.</p>
      {loading && !data && <p role="status" className="mt-6 text-gray-600">Loading...</p>}
      {error && <p role="alert" className="mt-6 rounded-md bg-over-soft p-3 text-over-ink">{error}</p>}
      {data?.set_up === false && <p role="status" className="mt-6 bg-marker-soft p-4">{data.message}</p>}
      {data && data.set_up !== false && (
        <form onSubmit={save} className="mt-7 space-y-6">
          <label className="block font-semibold">Agency name
            <input className={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block font-semibold">Contact line
            <input className={field} value={contact} maxLength={160} onChange={(e) => setContact(e.target.value)} aria-describedby="contact-help" />
            <span id="contact-help" className="mt-1 block text-sm font-normal text-gray-600">Shown at the end of every report. Anyone with a report link can read it.</span>
          </label>
          <div>
            <label className="block font-semibold" htmlFor="accent">Colour</label>
            <div className="mt-1 flex items-center gap-3">
              <input id="accent" className="w-36 rounded-md border px-3 py-2.5" placeholder={DEFAULT_ACCENT} value={accent} maxLength={7} onChange={(e) => setAccent(e.target.value)} aria-describedby="accent-help" />
              <span aria-hidden className="h-10 w-10 rounded-md border" style={{ background: hex && readable(hex) ? hex : DEFAULT_ACCENT }} />
            </div>
            <p id="accent-help" className="mt-1 text-sm text-gray-600">{colourNote}</p>
          </div>
          <fieldset className="space-y-3">
            <legend className="font-semibold">Logo</legend>
            {preview && (
              <div className="flex items-center gap-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview} alt="Your logo" className="max-h-12 max-w-[180px] object-contain" />
                <button type="button" onClick={() => { setPreview(null); setLogo({ kind: "remove" }); }} className="underline underline-offset-4">Remove</button>
              </div>
            )}
            <label className="block text-sm">Choose a file (PNG, JPEG or WebP, up to 200 KB)
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0])} className="mt-1 block w-full text-base" />
            </label>
            <label className="block text-sm">Or copy it from a web address
              <input type="url" inputMode="url" className={`${field} text-base`} placeholder="https://" value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} />
            </label>
          </fieldset>
          {err && <p role="alert" className="rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
          <div className="flex items-center gap-4">
            <button disabled={busy} className="min-h-[48px] rounded-md bg-black px-6 font-semibold text-white hover:opacity-90 disabled:opacity-60">{busy ? "Saving..." : "Save"}</button>
            {saved && <p role="status">Saved.</p>}
          </div>
        </form>
      )}
    </section>
  );
}
