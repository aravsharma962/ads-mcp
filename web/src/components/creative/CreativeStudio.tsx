"use client";

import { useState } from "react";
import ConceptResultsView from "./ConceptResultsView";
import ConceptsView from "./ConceptsView";
import CreativeView from "./CreativeView";
import ImagesView from "./ImagesView";
import VideosView from "@/components/video/VideosView";

const PARTS = [["concepts", "Concepts"], ["images", "Images"], ["videos", "Videos"], ["results", "Results by concept"], ["texts", "Texts and tired ads"]] as const;
type Part = (typeof PARTS)[number][0];

export default function CreativeStudio({ clientId, canWrite = false, canApprove = false }: { clientId: string; canWrite?: boolean; canApprove?: boolean }) {
  const [part, setPart] = useState<Part>("concepts");
  const [likeId, setLikeId] = useState<string | null>(null);
  const [idea, setIdea] = useState("");
  return (
    <div className="max-w-4xl">
      <nav aria-label="Creative" className="mb-8 flex gap-x-6 overflow-x-auto border-b">
        {PARTS.map(([key, label]) => (
          <button key={key} type="button" aria-current={part === key ? "page" : undefined} onClick={() => setPart(key)}
            className={`whitespace-nowrap border-b-2 pb-2.5 ${part === key ? "border-black font-semibold" : "border-transparent text-gray-700 hover:text-gray-900"}`}>{label}</button>
        ))}
      </nav>
      {part === "concepts" && <ConceptsView clientId={clientId} canWrite={canWrite} likeId={likeId} onLike={setLikeId} onImage={(i) => { setIdea(i); setPart("images"); }} />}
      {part === "images" && <ImagesView clientId={clientId} canWrite={canWrite} idea={idea} />}
      {part === "videos" && <VideosView clientId={clientId} canWrite={canWrite} />}
      {part === "results" && <ConceptResultsView clientId={clientId} canWrite={canWrite} onLike={(id) => { setLikeId(id); setPart("concepts"); }} />}
      {part === "texts" && <CreativeView clientId={clientId} canWrite={canWrite} canApprove={canApprove} />}
    </div>
  );
}
