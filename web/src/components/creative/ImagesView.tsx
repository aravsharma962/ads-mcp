"use client";

import { useRef, useState } from "react";
import { useApi } from "../actions/useApi";
import { IMAGE_PROMPT_MAX, IMAGE_PROMPT_MIN } from "@/lib/creative/image-policy";
import { LINK_HOURS, SOURCE_LABEL, type ImagesResponse, type ImageShape, type ImageView } from "@/lib/creative/image-types";
import ImageMaker from "./ImageMaker";
import { prepareUpload } from "./picture";
import { send } from "./send";
import { field, Loading, NotSetUp, primary, Problem, quiet } from "./ui";

function LibraryImage({ base, i, canWrite, canLink, onUse, onRemoved }: { base: string; i: ImageView; canWrite: boolean; canLink: boolean; onUse: () => void; onRemoved: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  async function makeLink() {
    setBusy(true); setProblem(null); setNote(null);
    const r = await send<{ url: string }>(`${base}/${i.id}/link`, "POST");
    setBusy(false);
    if (r.ok) setLink(r.data.url); else setProblem(r.error);
  }
  async function remove() {
    setBusy(true); setProblem(null);
    const r = await send(`${base}/${i.id}`, "DELETE");
    setBusy(false);
    if (r.ok) onRemoved(); else setProblem(r.error);
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link!); setNote("Copied."); } catch { setNote("Could not copy. Select the link instead."); }
  }
  const day = i.created_at.slice(0, 10), what = i.prompt ?? `${SOURCE_LABEL[i.source]}, ${day}`;
  return (
    <li className="flex flex-col gap-4 border-t py-5 sm:flex-row">
      {/* eslint-disable-next-line @next/next/no-img-element -- private file behind the session, not for the image optimiser */}
      <img src={i.file_url} alt={what} loading="lazy" className="h-40 w-40 shrink-0 bg-gray-100 object-contain" />
      <div className="min-w-0 flex-1">
        <p className="break-words font-semibold">{what}</p>
        {i.prompt && <p className="text-sm text-gray-600">{SOURCE_LABEL[i.source]}, {day}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {canWrite && <button type="button" className={quiet} onClick={onUse}>Add words</button>}
          <a href={i.file_url} download={`image-${day}.${i.mime.slice(6)}`} className={quiet}>Download</a>
          {canLink && !link && <button type="button" disabled={busy} className={quiet} onClick={makeLink}>Make a link for Meta</button>}
          {canWrite && (sure
            ? <><button type="button" disabled={busy} className={`${quiet} text-over-ink`} onClick={remove}>Yes, remove</button><button type="button" className={quiet} onClick={() => setSure(false)}>Keep</button></>
            : <button type="button" className={quiet} onClick={() => setSure(true)}>Remove</button>)}
        </div>
        {link && (
          <div className="mt-3 bg-marker-soft p-3">
            <label className="block text-sm font-semibold">Link for Meta<input readOnly className={field} value={link} onFocus={(e) => e.target.select()} /></label>
            <p className="mt-2 text-sm">Anyone with this link can open the picture for {LINK_HOURS} hours. Paste it as the image link in New campaign. Removing the picture stops the link.</p>
            <button type="button" className={`${quiet} mt-2 bg-white`} onClick={copy}>Copy link</button>{note && <span role="status" className="ml-3 text-sm">{note}</span>}
          </div>
        )}
        <div className="mt-2"><Problem text={problem} /></div>
      </div>
    </li>
  );
}

export default function ImagesView({ clientId, canWrite, idea = "" }: { clientId: string; canWrite: boolean; /** Starts the description with a concept's image idea. */ idea?: string }) {
  const base = `/api/clients/${clientId}/creative/images`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<ImagesResponse>(base, "Could not load the images.", reload);
  const [prompt, setPrompt] = useState(idea.slice(0, IMAGE_PROMPT_MAX));
  const [shape, setShape] = useState<ImageShape>("square");
  const [busy, setBusy] = useState<"upload" | "ai" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState<ImageView | null>(null);
  const file = useRef<HTMLInputElement>(null);
  if (loading && !data) return <Loading what="the images" />;
  if (error) return <Problem text={error} />;
  if (!data) return null;
  if (!data.set_up) return <NotSetUp />;

  const refresh = (text: string) => { setDone(text); setReload((n) => n + 1); };
  async function run(kind: "upload" | "ai", fn: () => Promise<void>) {
    setBusy(kind); setProblem(null); setDone(null);
    try { await fn(); } catch (e) { setProblem(e instanceof Error ? e.message : "Something went wrong. Try again."); } finally { setBusy(null); }
  }
  const upload = (f: File) => run("upload", async () => {
    const r = await send(base, "POST", await prepareUpload(f));
    if (!r.ok) throw new Error(r.error);
    refresh("Image saved.");
  });
  const generate = () => run("ai", async () => {
    const r = await send(`${base}/generate`, "POST", { prompt: prompt.trim(), shape });
    setReload((n) => n + 1);   // the number used may have changed either way
    if (!r.ok) throw new Error(r.error);
    setDone("Image saved. Look at it closely before you use it.");
  });
  const g = data.generation, left = Math.max(0, g.cap - g.used);
  return (
    <div className="space-y-10">
      {canWrite && (
        <section aria-label="Add an image" className="grid gap-8 lg:grid-cols-2">
          <div>
            <h3 className="text-2xl font-bold tracking-tight">Use your own photo</h3>
            <p className="mt-1 text-gray-700">Real photos of the place, the team and the work are the safest choice. PNG, JPEG or WebP, up to 5 MB.</p>
            <input ref={file} id="own-photo" type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy !== null}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
            <label htmlFor="own-photo" className="sr-only">Choose a photo</label>
            <button type="button" disabled={busy !== null} className={`${editing ? quiet : primary} mt-4`} onClick={() => file.current?.click()}>{busy === "upload" ? "Uploading..." : "Upload a photo"}</button>
          </div>
          <div>
            <h3 className="text-xl font-bold">Make a picture with AI</h3>
            {!g.on ? <p className="mt-2 text-gray-700">This is switched off on this platform. You can still upload photos and add words to them.</p> : (
              <form className="mt-2 space-y-4" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
                <label className="block font-semibold">Describe the scene
                  <textarea rows={4} maxLength={IMAGE_PROMPT_MAX} className={field} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="A clean terrace in Pune after rain, morning light" />
                </label>
                <label className="block font-semibold">Shape<select className={field} value={shape} onChange={(e) => setShape(e.target.value as ImageShape)}><option value="square">Square</option><option value="portrait">Tall</option></select></label>
                <p className="text-sm text-gray-600">No words, logos, famous people, doctors or before and after pictures. Add your words in the next step, where they stay sharp.</p>
                <button type="submit" disabled={busy !== null || left === 0 || prompt.trim().length < IMAGE_PROMPT_MIN} className={quiet}>{busy === "ai" ? "Making it, up to two minutes..." : "Make the picture"}</button>
                <p className="text-sm text-gray-600">{left === 0 ? `Your agency has used its ${g.cap} AI images for this month.` : `${left} of ${g.cap} left this month for your agency.`}</p>
              </form>
            )}
          </div>
        </section>
      )}
      <Problem text={problem} />
      {done && <p role="status" className="bg-gray-100 p-3">{done}</p>}
      {editing && <ImageMaker clientId={clientId} image={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh("Your ad picture is saved in the library."); }} />}
      <section aria-label="Image library">
        <h3 className="text-xl font-bold">Image library</h3>
        {data.images.length === 0 ? <p className="mt-2 text-gray-700">{canWrite ? "Empty. Upload a photo to start." : "Empty. Your role can see images but not add them."}</p> : (
          <ul className="mt-4">{data.images.map((i) => <LibraryImage key={i.id} base={base} i={i} canWrite={canWrite} canLink={data.can_link} onUse={() => setEditing(i)} onRemoved={() => { if (editing?.id === i.id) setEditing(null); refresh("Image removed."); }} />)}</ul>
        )}
      </section>
    </div>
  );
}
