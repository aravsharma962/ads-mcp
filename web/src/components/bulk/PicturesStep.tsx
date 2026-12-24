"use client";

import { useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { Problem, field, quiet } from "@/components/creative/ui";
import { SOURCE_LABEL, type ImageView, type ImagesResponse } from "@/lib/creative/image-types";
import { MAX_PICTURES, type BulkPicture } from "@/lib/bulk/plan";

const host = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };

export default function PicturesStep({ clientId, pictures, onAdd, onRemove }: {
  clientId: string; pictures: BulkPicture[]; onAdd: (p: BulkPicture) => void; onRemove: (n: number) => void;
}) {
  const { data, error, loading } = useApi<ImagesResponse>(`/api/clients/${clientId}/creative/images`, "Could not load your pictures.");
  const [url, setUrl] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const full = pictures.length >= MAX_PICTURES;
  const images = data?.images ?? [];
  const at = (id: string) => pictures.findIndex((p) => p.source === "library" && p.image_id === id);
  const label = (i: ImageView) => i.prompt ?? `${SOURCE_LABEL[i.source]}, ${i.created_at.slice(0, 10)}`;

  function addUrl() {
    const v = url.trim();
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/i.test(v)) { setBad("Enter the full web address of a picture, starting with https."); return; }
    if (pictures.some((p) => p.source === "url" && p.url === v)) { setBad("That picture is already in the list."); return; }
    setBad(null); setUrl("");
    onAdd({ media_kind: "image", source: "url", url: v, label: host(v).slice(0, 200) });
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">{pictures.length} of {MAX_PICTURES} chosen. Each picture is sent to Meta once, however many ads use it.</p>
      {loading && <p role="status" className="text-sm text-gray-600">Loading your pictures...</p>}
      {error && <Problem text={error} />}
      {data && images.length === 0 && (
        <p className="text-sm text-gray-700">{data.set_up ? "There are no pictures in the library yet. " : "The picture library is not set up yet. "}
          {data.set_up && <>Add some in <a href={`/clients/${clientId}/creative`} className="font-semibold underline underline-offset-4">Creative</a>, or use a web address below.</>}{!data.set_up && "Use a web address below."}</p>
      )}
      {images.length > 0 && (
        <fieldset className="min-w-0">
          <legend className="text-sm font-semibold">Your picture library</legend>
          <div className="mt-2 flex gap-3 overflow-x-auto p-1">
            {images.slice(0, 60).map((i) => {
              const n = at(i.id);
              return (
                <button key={i.id} type="button" aria-pressed={n >= 0} aria-label={label(i)} disabled={n < 0 && full}
                  onClick={() => (n >= 0 ? onRemove(n + 1) : onAdd({ media_kind: "image", source: "library", image_id: i.id, label: label(i).slice(0, 200) }))}
                  className={`shrink-0 border-2 bg-gray-100 disabled:opacity-50 ${n >= 0 ? "border-black" : "border-transparent"}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- private file behind the session */}
                  <img src={i.file_url} alt="" loading="lazy" className="h-24 w-24 object-contain" />
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-1 basis-60 text-sm font-semibold">Or a picture&apos;s web address (https)
          <input inputMode="url" className={field} value={url} disabled={full} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <button type="button" className={`${quiet} min-h-[46px]`} disabled={full || !url.trim()} onClick={addUrl}>Add picture</button>
      </div>
      <Problem text={bad} />
      {pictures.length > 0 && (
        <ol aria-label="Chosen pictures" className="border-t">
          {pictures.map((p, i) => {
            const own = p.source === "library" ? images.find((x) => x.id === p.image_id) : null;
            return (
              <li key={p.source === "library" ? p.image_id : p.url} className="flex items-center gap-3 border-b py-2 text-sm">
                {/* eslint-disable-next-line @next/next/no-img-element -- private file behind the session */}
                {own && <img src={own.file_url} alt="" className="h-12 w-12 shrink-0 bg-gray-100 object-contain" />}
                <span className="min-w-0 flex-1"><span className="block font-semibold">Picture {i + 1}</span>
                  <span className="block break-all text-gray-600">{p.source === "url" ? p.url : data && !own ? "No longer in the library. Remove it." : p.label}</span></span>
                <button type="button" aria-label={`Remove picture ${i + 1}`} className={quiet} onClick={() => onRemove(i + 1)}>Remove</button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
