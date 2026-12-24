"use client";

import { useEffect, useRef, useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { send } from "@/components/creative/send";
import { field, Loading, primary, Problem, quiet } from "@/components/creative/ui";
import { videoAdvice, videoFacts } from "@/lib/video/advice";
import { LABEL_MAX, MAX_TOTAL_BYTES, MAX_VIDEOS, mb, videoTitle, type VideosResponse, type VideoView } from "@/lib/video/types";
import CoverPicker from "./CoverPicker";
import { uploadVideo } from "./upload";

function LibraryVideo({ base, v, canWrite, onCover, onRemoved }: { base: string; v: VideoView; canWrite: boolean; onCover: () => void; onRemoved: () => void }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function remove() {
    setBusy(true); setProblem(null);
    const r = await send(`${base}/${v.id}`, "DELETE");
    setBusy(false);
    if (r.ok) onRemoved(); else setProblem(r.error);
  }
  const advice = videoAdvice(v), facts = videoFacts(v);
  return (
    <li className="flex flex-col gap-4 border-t py-5 sm:flex-row">
      {v.file_url
        ? <video src={v.file_url} poster={v.cover_url ?? undefined} controls playsInline preload="none" aria-label={videoTitle(v)} className="h-56 w-40 shrink-0 bg-gray-900 object-contain" />
        : <p className="flex h-56 w-40 shrink-0 items-center justify-center bg-gray-100 p-3 text-center text-sm text-gray-600">Example, no video</p>}
      <div className="min-w-0 flex-1">
        <p className="break-words font-semibold">{videoTitle(v)}</p>
        <p className="text-sm text-gray-600">{[facts, mb(v.bytes)].filter(Boolean).join(", ")}</p>
        {advice.length > 0 && <ul aria-label="Advice" className="mt-2 max-w-[58ch] space-y-1 text-sm text-gray-700">{advice.map((a) => <li key={a}>{a}</li>)}</ul>}
        {!v.example && !v.cover_url && <p className="mt-2 text-sm text-gray-700">No cover picture yet. Without one, Meta picks a picture itself.</p>}
        {!v.example && canWrite && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={quiet} onClick={onCover}>{v.cover_url ? "Change the cover" : "Choose a cover"}</button>
            {sure
              ? <><button type="button" disabled={busy} className={`${quiet} text-over-ink`} onClick={remove}>Yes, remove</button><button type="button" className={quiet} onClick={() => setSure(false)}>Keep</button></>
              : <button type="button" className={quiet} onClick={() => setSure(true)}>Remove</button>}
          </div>
        )}
        {sure && <p className="mt-2 text-sm text-gray-700">Ads already made in Meta keep their own copy of the video.</p>}
        <div className="mt-2"><Problem text={problem} /></div>
      </div>
    </li>
  );
}

export default function VideosView({ clientId, canWrite }: { clientId: string; canWrite: boolean }) {
  const base = `/api/clients/${clientId}/creative/videos`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<VideosResponse>(base, "Could not load the videos.", reload);
  const [label, setLabel] = useState("");
  const [part, setPart] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [cover, setCover] = useState<{ video: VideoView; src: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const local = useRef<string | null>(null);
  /** Lets go of the last local file; its address keeps the whole video in memory. */
  const release = () => { if (local.current) URL.revokeObjectURL(local.current); local.current = null; };
  useEffect(() => () => { running.current?.abort(); release(); }, []);
  if (loading && !data) return <Loading what="the videos" />;
  if (error && !data) return <Problem text={error} />;
  if (!data) return null;
  if (!data.set_up) return <p className="max-w-[58ch] bg-marker-soft p-4">Videos are not set up yet. Ask the platform admin to run the database update 019_creative_videos.sql, then reload this page.</p>;

  const refresh = (text: string | null) => { setDone(text); setReload((n) => n + 1); };
  const closeCover = () => { setCover(null); release(); };
  async function upload(f: File) {
    closeCover(); setProblem(null); setDone(null); setPart(0);
    const ctl = running.current = new AbortController(), url = local.current = URL.createObjectURL(f);
    const r = await uploadVideo(clientId, f, label, { url, onPart: setPart, signal: ctl.signal });
    setPart(null);
    if (!r.ok) { release(); setProblem(r.error); return; }
    setLabel(""); refresh("Video saved. Now choose its cover picture.");
    setCover({ video: r.data.video, src: url });
  }
  const own = data.videos.filter((v) => !v.example);
  const busy = part !== null, full = own.length >= MAX_VIDEOS;
  return (
    <div className="space-y-10">
      {canWrite && (
        <section aria-label="Add a video">
          <h3 className="text-2xl font-bold tracking-tight">Add a video</h3>
          <p className="mt-1 max-w-[58ch] text-gray-700">MP4 or MOV, up to 50 MB. A tall 9:16 video of 15 to 30 seconds suits Reels and Stories best.</p>
          <label className="mt-4 block max-w-md font-semibold">Name (optional)<input className={field} maxLength={LABEL_MAX} value={label} disabled={busy} onChange={(e) => setLabel(e.target.value)} placeholder="Clinic tour" /></label>
          <input ref={file} id="own-video" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" className="sr-only" disabled={busy || full} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
          <label htmlFor="own-video" className="sr-only">Choose a video</label>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" disabled={busy || full} className={cover ? quiet : primary} onClick={() => file.current?.click()}>{busy ? "Uploading..." : "Upload a video"}</button>
            {busy && <button type="button" className={quiet} onClick={() => running.current?.abort()}>Cancel</button>}
          </div>
          {busy && (
            <div className="mt-3 max-w-md">
              <progress aria-label="Upload progress" className="h-2 w-full accent-[var(--color-black)]" max={1} value={part} />
              <p role="status" className="text-sm text-gray-700">{part < 1 ? `${Math.floor(part * 100)}% uploaded. Keep this page open.` : "Checking the video..."}</p>
            </div>
          )}
          <p className="mt-3 text-sm text-gray-600">{full ? `This client has ${MAX_VIDEOS} videos, which is the limit. Remove one first.` : `${mb(data.used_bytes)} of ${MAX_TOTAL_BYTES / 1024 / 1024} MB used for this client.`}</p>
        </section>
      )}
      <Problem text={problem ?? error} />
      {done && <p role="status" className="bg-gray-100 p-3">{done}</p>}
      {cover && <CoverPicker key={`${cover.video.id}${cover.src}`} clientId={clientId} video={cover.video} src={cover.src} onClose={closeCover} onSaved={() => { closeCover(); refresh("Cover saved. The picture is also in your image library."); }} />}
      <section aria-label="Video library">
        <h3 className="text-xl font-bold">Video library</h3>
        <p className="mt-1 max-w-[58ch] text-sm text-gray-700">The app cannot tell if a video has sound. Many people watch without it, so put the main words on the screen.</p>
        {data.videos.length === 0 ? <p className="mt-3 text-gray-700">{canWrite ? "Empty. Upload a video to start." : "Empty. Your role can see videos but not add them."}</p> : (
          <>
            {data.videos.some((v) => v.example) && <p role="note" className="mt-3 max-w-[58ch] bg-marker-soft p-3">These are made-up examples. They go away when you upload a video.</p>}
            <ul className="mt-4">{data.videos.map((v) => <LibraryVideo key={v.id} base={base} v={v} canWrite={canWrite} onCover={() => { closeCover(); setDone(null); setCover({ video: v, src: v.file_url! }); }} onRemoved={() => { if (cover?.video.id === v.id) closeCover(); refresh("Video removed."); }} />)}</ul>
          </>
        )}
      </section>
    </div>
  );
}
