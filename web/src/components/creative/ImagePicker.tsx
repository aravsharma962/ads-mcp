"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { LINK_HOURS, SOURCE_LABEL, type ImagesResponse } from "@/lib/creative/image-types";
import { send } from "./send";
import { Problem } from "./ui";

/** Choose a library picture for an ad. Picking one makes a link Meta can open for a day and hands it to `onPick`. Owner only. */
export default function ImagePicker({ clientId, onPick }: { clientId: string; onPick: (url: string) => void }) {
  const base = `/api/clients/${clientId}/creative/images`;
  const { data, error, loading } = useApi<ImagesResponse>(base, "Could not load your images.");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (loading && !data) return <p role="status" className="text-sm text-gray-600">Loading your images...</p>;
  if (error) return <Problem text={error} />;
  if (!data) return null;
  const creative = <a href={`/clients/${clientId}/creative`} className="font-semibold underline underline-offset-4">Creative</a>;
  if (!data.set_up) return <p className="text-sm text-gray-700">The image library is not set up yet. Paste an image link instead.</p>;
  if (!data.can_link) return <p className="text-sm text-gray-700">Only the agency owner can use library pictures in an ad.</p>;
  if (data.images.length === 0) return <p className="text-sm text-gray-700">No pictures in the library yet. Add one in {creative}, or paste an image link.</p>;

  async function pick(id: string) {
    setBusy(id); setProblem(null);
    const r = await send<{ url: string }>(`${base}/${id}/link`, "POST");
    setBusy(null);
    if (!r.ok) { setProblem(r.error); return; }
    setPicked(id); onPick(r.data.url);
  }
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-semibold">Pick a picture from the library</legend>
      <div className="mt-2 flex gap-3 overflow-x-auto p-1">
        {data.images.slice(0, 40).map((i) => {
          const what = i.prompt ?? `${SOURCE_LABEL[i.source]}, ${i.created_at.slice(0, 10)}`;
          return (
            <button key={i.id} type="button" disabled={busy !== null} aria-pressed={picked === i.id} aria-label={what} onClick={() => pick(i.id)}
              className={`shrink-0 border-2 bg-gray-100 disabled:opacity-60 ${picked === i.id ? "border-black" : "border-transparent"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- private file behind the session */}
              <img src={i.file_url} alt="" loading="lazy" className="h-28 w-28 object-contain" />
            </button>
          );
        })}
      </div>
      {busy && <p role="status" className="mt-1 text-sm text-gray-600">Making a link for Meta...</p>}
      {picked && !busy && <p role="status" className="mt-1 text-sm text-gray-700">Picture chosen. Anyone with its link can open it for {LINK_HOURS} hours, so create the ad today.</p>}
      <Problem text={problem} />
    </fieldset>
  );
}
