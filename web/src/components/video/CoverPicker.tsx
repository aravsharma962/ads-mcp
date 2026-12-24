"use client";

import { useRef, useState } from "react";
import { send } from "@/components/creative/send";
import { primary, Problem, quiet } from "@/components/creative/ui";
import { videoTitle, type VideoView } from "@/lib/video/types";
import { frameOf } from "./upload";

/** Pick one moment of the video as its cover. The picture is also saved in the image library. */
export default function CoverPicker({ clientId, video, src, onSaved, onClose }: { clientId: string; video: VideoView; /** A local file, or the library address. */ src: string; onSaved: () => void; onClose: () => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const [length, setLength] = useState(0);
  const [time, setTime] = useState(0);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const move = (t: number) => { setTime(t); if (player.current) player.current.currentTime = t; };

  async function save() {
    if (!player.current) return;
    setBusy(true); setProblem(null);
    try {
      const base = `/api/clients/${clientId}/creative`;
      const picture = await send<{ image: { id: string } }>(`${base}/images`, "POST", await frameOf(player.current));
      if (!picture.ok) throw new Error(picture.error);
      const r = await send(`${base}/videos/${video.id}`, "PATCH", { cover_image_id: picture.data.image.id });
      if (!r.ok) throw new Error(r.error);
      onSaved();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Could not save the cover. Try again.");
    } finally { setBusy(false); }
  }
  return (
    <section aria-label="Cover picture" className="bg-gray-100 p-5 sm:p-6">
      <h3 className="text-xl font-bold">Choose a cover picture</h3>
      <p className="mt-1 max-w-[58ch] text-gray-700">People see this picture before the video plays. Pick a clear moment of {videoTitle(video)}.</p>
      {broken ? (
        <p role="alert" className="mt-4 max-w-[58ch] bg-marker-soft p-3">This browser cannot show the video, so you cannot pick a cover here. Try Safari or a phone, or go on without one: Meta then picks a picture itself.</p>
      ) : (
        <div className="mt-4 max-w-md">
          <video ref={player} src={src} crossOrigin={src.startsWith("blob:") ? undefined : "anonymous"} muted playsInline preload="auto" aria-label="Video" className="max-h-[420px] w-full bg-gray-900 object-contain"
            onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) { setLength(d); move(Math.min(1, d / 2)); } }} onError={() => setBroken(true)} />
          <label className="mt-3 block font-semibold">Move to the picture you want
            <input type="range" min={0} max={length || 1} step={0.1} value={time} disabled={!length || busy} onChange={(e) => move(Number(e.target.value))} className="mt-2 block h-8 w-full accent-[var(--color-black)]" />
          </label>
          <p className="text-sm text-gray-600">{time.toFixed(1)} of {length.toFixed(1)} seconds</p>
        </div>
      )}
      <div className="mt-3"><Problem text={problem} /></div>
      <div className="mt-3 flex flex-wrap gap-3">
        {!broken && <button type="button" className={primary} disabled={busy || !length} onClick={save}>{busy ? "Saving..." : "Use this picture"}</button>}
        <button type="button" className={`${quiet} bg-white`} disabled={busy} onClick={onClose}>{broken ? "Close" : "Not now"}</button>
      </div>
    </section>
  );
}
