"use client";

import { useEffect, useState } from "react";

const WAIT_MS = 400;

/** Searches Meta a moment after typing stops. Older answers are thrown away. */
export function useSearch<T>(clientId: string, kind: "place" | "interest", account: string, q: string) {
  const [state, setState] = useState<{ items: T[] | null; busy: boolean; error: string | null }>({ items: null, busy: false, error: null });
  const text = q.trim();
  useEffect(() => {
    if (text.length < 2 || !account) { setState({ items: null, busy: false, error: null }); return; }
    const ctl = new AbortController();
    setState({ items: null, busy: true, error: null });
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/clients/${clientId}/launch/search?${new URLSearchParams({ kind, account, q: text })}`, { signal: ctl.signal });
        const body = await res.json().catch(() => ({}));
        if (ctl.signal.aborted) return;
        if (!res.ok) throw new Error(body.error ?? "Search did not work. Try again.");
        setState({ items: body.items ?? [], busy: false, error: null });
      } catch (e) {
        if (!ctl.signal.aborted) setState({ items: null, busy: false, error: e instanceof Error ? e.message : "Search did not work. Try again." });
      }
    }, WAIT_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [clientId, kind, account, text]);
  return state;
}
