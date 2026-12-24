"use client";

import { useId, useState } from "react";
import { useSearch } from "./useSearch";

/** A search box with results underneath. Picking one calls `onPick` and clears the box. */
export default function SearchPicker<T>({ clientId, account, kind, label, hint, keyOf, textOf, picked, max, disabled, onPick }: {
  clientId: string; account: string; kind: "place" | "interest"; label: string; hint: string;
  keyOf: (t: T) => string; textOf: (t: T) => string; picked: string[]; max: number; disabled: boolean; onPick: (t: T) => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const { items, busy, error } = useSearch<T>(clientId, kind, account, q);
  const full = picked.length >= max;
  const left = items?.filter((i) => !picked.includes(keyOf(i)));
  return (
    <div>
      <label htmlFor={id} className="block text-sm">{label}</label>
      <input id={id} type="search" autoComplete="off" maxLength={80} className="w-full rounded border p-2 text-sm" value={q} disabled={disabled || full}
        aria-describedby={`${id}-hint`} onChange={(e) => setQ(e.target.value)} />
      <p id={`${id}-hint`} className="mt-1 text-xs text-gray-600">{full ? `You can add up to ${max}.` : hint}</p>
      {busy && <p role="status" className="mt-1 text-sm text-gray-600">Searching...</p>}
      {error && <p role="alert" className="mt-1 text-sm text-over-ink">{error}</p>}
      {left && (left.length === 0
        ? <p role="status" className="mt-1 text-sm text-gray-600">Nothing new found. Check the spelling or try a shorter word.</p>
        : <ul aria-label={`Results for ${label.toLowerCase()}`} className="mt-1 max-h-64 overflow-y-auto rounded border">
            {left.map((i) => (
              <li key={keyOf(i)} className="border-b last:border-b-0">
                <button type="button" className="w-full px-3 py-2.5 text-left text-sm hover:bg-gray-100" onClick={() => { onPick(i); setQ(""); }}>{textOf(i)}</button>
              </li>
            ))}
          </ul>)}
    </div>
  );
}
