"use client";

import { useEffect, useRef, useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { send } from "@/components/creative/send";
import { Problem, quiet } from "@/components/creative/ui";
import { videoAdvice, videoFacts } from "@/lib/video/advice";
import { videoTitle, type MetaVideoState, type VideosResponse } from "@/lib/video/types";

const EVERY_MS = 5000, TRIES = 60;
type State = MetaVideoState["state"] | "checking" | "sending" | "slow";

/** Choose a library video for an ad and get it ready in Meta. `onReady` gets the video once Meta can use it, and null while it cannot. Owner only. */
export default function VideoPicker({ clientId, account, locked, onReady }: { clientId: string; account: string; locked: boolean; onReady: (id: string | null) => void }) {
  const { data, error, loading } = useApi<VideosResponse>(`/api/clients/${clientId}/creative/videos`, "Could not load your videos.");
  const [picked, setPicked] = useState<string | null>(null);
  const [state, setState] = useState<State>("none");
  const [problem, setProblem] = useState<string | null>(null);
  /** Counts choices, so an answer about an earlier choice is ignored. */
  const turn = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { turn.current++; if (timer.current) clearTimeout(timer.current); }, []);

  const ask = (action: "send" | "status", video: string) => send<MetaVideoState>(`/api/clients/${clientId}/launch/video`, "POST", { action, account, video });
  function show(id: string, s: MetaVideoState, now: number, tries: number) {
    setProblem(s.state === "failed" ? s.message ?? "Meta could not use this video." : null);
    if (s.state === "ready") onReady(id);
    if (s.state === "processing" && tries >= TRIES) { setState("slow"); return; }
    setState(s.state);
    if (s.state === "processing") timer.current = setTimeout(() => void follow(id, now, tries + 1), EVERY_MS);
  }
  async function follow(id: string, now: number, tries: number, misses = 0) {
    const r = await ask("status", id);
    if (turn.current !== now) return;
    if (r.ok) { show(id, r.data, now, tries); return; }
    if (misses < 2) { timer.current = setTimeout(() => void follow(id, now, tries + 1, misses + 1), EVERY_MS); return; }
    setState("slow"); setProblem(r.error);
  }
  async function run(action: "send" | "status", id: string) {
    const now = ++turn.current;
    if (timer.current) clearTimeout(timer.current);
    setPicked(id); setProblem(null); setState(action === "send" ? "sending" : "checking"); onReady(null);
    const r = await ask(action, id);
    if (turn.current !== now) return;
    if (r.ok) show(id, r.data, now, 0); else { setState("none"); setProblem(r.error); }
  }

  if (loading && !data) return <p role="status" className="text-sm text-gray-600">Loading your videos...</p>;
  if (error) return <Problem text={error} />;
  if (!data) return null;
  const creative = <a href={`/clients/${clientId}/creative`} className="font-semibold underline underline-offset-4">Creative</a>;
  if (!data.set_up) return <p className="text-sm text-gray-700">Videos are not set up yet. Use a picture, or ask the platform admin to run the database update 019_creative_videos.sql.</p>;
  if (!data.can_send) return <p className="text-sm text-gray-700">Only the agency owner can use videos in an ad, and not for a demo client.</p>;
  if (data.videos.length === 0) return <p className="text-sm text-gray-700">No videos in the library yet. Add one under Videos in {creative}.</p>;
  const chosen = data.videos.find((v) => v.id === picked);
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0" disabled={locked || state === "sending"}>
        <legend className="text-sm font-semibold">Pick a video from the library</legend>
        <div className="mt-2 flex gap-3 overflow-x-auto p-1">
          {data.videos.map((v) => (
            <button key={v.id} type="button" aria-pressed={picked === v.id} onClick={() => run("status", v.id)}
              className={`w-28 shrink-0 border-2 bg-gray-100 text-left disabled:opacity-60 ${picked === v.id ? "border-black" : "border-transparent"}`}>
              {v.cover_url
                /* eslint-disable-next-line @next/next/no-img-element -- private file behind the session */
                ? <img src={v.cover_url} alt="" loading="lazy" className="h-36 w-full object-contain" />
                : <span className="flex h-36 items-center justify-center p-2 text-center text-xs text-gray-600">No cover picture</span>}
              <span className="block truncate p-1.5 text-xs font-semibold">{videoTitle(v)}</span>
            </button>
          ))}
        </div>
      </fieldset>
      {chosen && (
        <div className="text-sm text-gray-700">
          <p>{videoFacts(chosen)}</p>
          {videoAdvice(chosen).map((a) => <p key={a}>{a}</p>)}
          {!chosen.cover_url && <p>No cover picture. Meta will pick one, or choose one in {creative} first.</p>}
        </div>
      )}
      <Problem text={problem} />
      {picked && !locked && (state === "none" || state === "failed") && (
        <div>
          <button type="button" className={quiet} onClick={() => run("send", picked)}>{state === "failed" || problem ? "Send it to Meta again" : "Send this video to Meta"}</button>
          <p className="mt-1 text-sm text-gray-600">Meta needs its own copy before an ad can use it. This makes no ad and spends nothing.</p>
        </div>
      )}
      {state === "checking" && <p role="status" className="text-sm text-gray-600">Checking with Meta...</p>}
      {state === "sending" && <p role="status" className="text-sm text-gray-700">Sending the video to Meta. This can take up to a minute.</p>}
      {state === "processing" && <p role="status" className="text-sm text-gray-700">Meta is preparing the video. This often takes a few minutes. You can fill in the rest of the ad now.</p>}
      {state === "slow" && picked && (
        <div>
          {!problem && <p role="status" className="text-sm text-gray-700">Meta is still working on it. Come back to it in a few minutes.</p>}
          <button type="button" className={`${quiet} mt-1`} onClick={() => run("status", picked)}>Check again</button>
        </div>
      )}
      {state === "ready" && <p role="status" className="text-sm text-emerald-800">Meta has the video. You can create the ad.</p>}
    </div>
  );
}
