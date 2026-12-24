import { send, type Sent } from "@/components/creative/send";
import { SEND_MAX } from "@/components/creative/picture";
import { LABEL_MAX, MAX_VIDEO_BYTES, type StartedUpload, type VideoMime, type VideoView } from "@/lib/video/types";

type Info = { duration: number | null; width: number | null; height: number | null };
const NO_INFO: Info = { duration: null, width: null, height: null };

/** The type to announce. Some phones and computers give a .mov no type at all. The server looks at the file itself later. */
export function fileMime(file: File): VideoMime | null {
  if (file.type === "video/mp4" || file.type === "video/quicktime") return file.type;
  if (/\.mov$/i.test(file.name)) return "video/quicktime";
  return /\.(mp4|m4v)$/i.test(file.name) ? "video/mp4" : null;
}

/** Length and size as this browser reads them. Nothing at all when it cannot open the video; that is no reason to stop. */
export function readInfo(url: string, waitMs = 8000): Promise<Info> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const done = (i: Info) => { clearTimeout(timer); v.onloadedmetadata = v.onerror = null; v.removeAttribute("src"); resolve(i); };
    const timer = setTimeout(() => done(NO_INFO), waitMs);
    v.preload = "metadata"; v.muted = true;
    v.onloadedmetadata = () => done({ duration: Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration * 100) / 100 : null, width: v.videoWidth || null, height: v.videoHeight || null });
    v.onerror = () => done(NO_INFO);
    v.src = url;
  });
}

/** Straight to storage with the one-time link, never through our own server. XHR, because fetch cannot report progress. */
function putFile(url: string, file: Blob, mime: string, onPart: (part: number) => void, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("content-type", mime);
    x.setRequestHeader("x-upsert", "false");
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;      // public by design; the link's own token is what allows the upload
    if (key) x.setRequestHeader("apikey", key);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPart(e.loaded / e.total); };
    x.onload = () => resolve(x.status >= 200 && x.status < 300);
    x.onerror = x.onabort = () => resolve(false);
    signal.addEventListener("abort", () => x.abort());
    if (signal.aborted) resolve(false); else x.send(file);
  });
}

export async function uploadVideo(clientId: string, file: File, label: string, o: { url: string; onPart: (part: number) => void; signal: AbortSignal }): Promise<Sent<{ video: VideoView }>> {
  const mime = fileMime(file);
  if (!mime) return { ok: false, error: "Use an MP4 or MOV video." };
  if (file.size > MAX_VIDEO_BYTES) return { ok: false, error: "The video can be at most 50 MB. Save a smaller version, for example 1080p, and try again." };
  if (file.size === 0) return { ok: false, error: "This file is empty." };
  const base = `/api/clients/${clientId}/creative/videos`;
  const info = await readInfo(o.url);
  if (o.signal.aborted) return { ok: false, error: "Upload cancelled." };
  const start = await send<StartedUpload>(base, "POST", { mime, bytes: file.size, label: label.trim().slice(0, LABEL_MAX), ...info });
  if (!start.ok) return start;
  const cancel = () => send(`${base}/${start.data.id}`, "DELETE");
  if (!(await putFile(start.data.upload_url, file, start.data.mime, o.onPart, o.signal))) {
    await cancel();
    return { ok: false, error: o.signal.aborted ? "Upload cancelled." : "The upload stopped before it was finished. Check your internet and try again." };
  }
  const finish = () => send<{ video: VideoView }>(`${base}/${start.data.id}/finish`, "POST");
  const done = await finish();
  if (done.ok) return done;
  const again = await finish();      // a short hiccup while checking should not cost a 50 MB upload
  return again.ok ? again : done;
}

const MAX_SIDE = 1920;
/** The frame on screen as a JPEG that is small enough for the image library. */
export async function frameOf(video: HTMLVideoElement): Promise<Blob> {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h || video.readyState < 2) throw new Error("The picture is not loaded yet. Wait a moment and try again.");
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not take the picture.");
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.9, 0.7]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= SEND_MAX) return blob;
  }
  throw new Error("This browser could not take the picture.");
}
