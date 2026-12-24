"use client";

import { useEffect, useRef, useState } from "react";
import { drawAd, FORMATS, STORY_SAFE, type Format } from "@/lib/creative/compose";
import type { ImageView } from "@/lib/creative/image-types";
import { canvasForSaving, canvasPng, loadPicture } from "./picture";
import { send } from "./send";
import { field, primary, Problem, quiet } from "./ui";

/** Puts words and a colour bar on a picture. Everything happens in the browser until "Save to library". */
export default function ImageMaker({ clientId, image, onSaved, onClose }: { clientId: string; image: ImageView; onSaved: () => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLElement>(null);
  const [picture, setPicture] = useState<HTMLImageElement | null>(null);
  const [format, setFormat] = useState<Format>("square");
  const [headline, setHeadline] = useState("");
  const [offer, setOffer] = useState("");
  const [brand, setBrand] = useState("");
  const [color, setColor] = useState("#0b5475");
  const [guides, setGuides] = useState(true);
  const [cut, setCut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    top.current?.scrollIntoView?.({ block: "start" });   // it opens above the library
    setPicture(null); setProblem(null);
    // Fonts first, or the first drawing would use a fallback font.
    Promise.all([loadPicture(image.file_url), document.fonts?.ready]).then(([img]) => { if (live) setPicture(img); }, (e: Error) => { if (live) setProblem(e.message); });
    return () => { live = false; };
  }, [image.file_url]);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !picture) return;
    setCut(drawAd(ctx, format, { image: picture, width: picture.naturalWidth, height: picture.naturalHeight }, { headline, offer, brand }, color).cut);
  }, [picture, format, headline, offer, brand, color]);

  async function run(fn: (c: HTMLCanvasElement) => Promise<void>) {
    if (!canvas.current) return;
    setBusy(true); setProblem(null);
    try { await fn(canvas.current); } catch (e) { setProblem(e instanceof Error ? e.message : "Could not save the picture."); } finally { setBusy(false); }
  }
  const save = () => run(async (c) => {
    const r = await send(`/api/clients/${clientId}/creative/images?source=composed`, "POST", await canvasForSaving(c));
    if (!r.ok) throw new Error(r.error);
    onSaved();
  });
  const download = () => run(async (c) => {
    const url = URL.createObjectURL(await canvasPng(c));
    const a = document.createElement("a");
    a.href = url; a.download = `ad-${format}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const { w, h } = FORMATS[format];
  const words = [headline, offer, brand].filter((t) => t.trim()).join(". ");
  return (
    <section ref={top} aria-label="Ad maker" className="scroll-mt-4 bg-gray-100 p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-4"><h3 className="text-xl font-bold">Add your words</h3><button type="button" className={quiet} onClick={onClose}>Close</button></div>
      <div className="mt-4 grid gap-8 lg:grid-cols-2">
        <div className="space-y-4">
          <label className="block font-semibold">Shape<select className={field} value={format} onChange={(e) => setFormat(e.target.value as Format)}>{Object.entries(FORMATS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
          <label className="block font-semibold">Headline<input className={field} maxLength={80} value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder="English, Hinglish or Hindi" /></label>
          <label className="block font-semibold">Offer line<input className={field} maxLength={80} value={offer} onChange={(e) => setOffer(e.target.value)} /></label>
          <label className="block font-semibold">Brand name (optional)<input className={field} maxLength={40} value={brand} onChange={(e) => setBrand(e.target.value)} /></label>
          <label className="flex items-center gap-3 font-semibold"><input type="color" className="h-11 w-16 rounded-md border p-1" value={color} onChange={(e) => setColor(e.target.value)} />Brand colour</label>
          {format === "story" && <label className="flex items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={guides} onChange={(e) => setGuides(e.target.checked)} />Show the areas that app buttons cover</label>}
          {cut && <p role="status" className="bg-marker-soft p-3">Some words did not fit and were cut. Use a shorter text.</p>}
          <Problem text={problem} />
          <div className="flex flex-wrap gap-3">
            <button type="button" className={primary} disabled={busy || !picture} onClick={save}>{busy ? "Saving..." : "Save to library"}</button>
            <button type="button" className={`${quiet} bg-white`} disabled={busy || !picture} onClick={download}>Download PNG</button>
          </div>
        </div>
        <div>
          <div className={`relative mx-auto ${format === "story" ? "max-w-[300px]" : "max-w-[440px]"}`}>
            <canvas ref={canvas} width={w} height={h} role="img" aria-label={words ? `Preview: ${words}` : "Preview of the ad"} className="block h-auto w-full bg-white" />
            {format === "story" && guides && (
              <div aria-hidden data-testid="guides" className="pointer-events-none absolute inset-0 text-xs font-semibold text-gray-900">
                <span className="absolute inset-x-0 top-0 border-b border-dashed border-gray-900 bg-white/50 p-2" style={{ height: `${STORY_SAFE.top * 100}%` }}>Covered by the account name</span>
                <span className="absolute inset-x-0 bottom-0 border-t border-dashed border-gray-900 bg-white/50 p-2" style={{ height: `${STORY_SAFE.bottom * 100}%` }}>Covered by the text and button</span>
              </div>
            )}
          </div>
          {!picture && !problem && <p role="status" className="mt-2 text-gray-600">Opening the picture...</p>}
          {format === "story" && guides && <p className="mt-2 text-sm text-gray-600">The marked areas are only a guide. They are not in the saved picture.</p>}
        </div>
      </div>
    </section>
  );
}
