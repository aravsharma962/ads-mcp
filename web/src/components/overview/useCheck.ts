"use client";

import { useState } from "react";
import { messageOf, send } from "@/components/reports/send";

type Result = { new_alerts: number; proposals: number };
/** Runs "Check now" for one client and keeps its message. */
export function useCheck(clientId: string, done: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function check() {
    setBusy(true); setMessage(null);
    try {
      const r = await send<Result>("POST", `/api/clients/${clientId}/check`, undefined, "Could not check this client. Try again in a moment.");
      setMessage({ ok: true, text: r.new_alerts > 0 ? `Checked. ${r.new_alerts} new ${r.new_alerts === 1 ? "alert" : "alerts"}.` : "Checked. No new alerts." });
    } catch (e) {
      setMessage({ ok: false, text: messageOf(e) });
    }
    setBusy(false);
    done();                                   // also after a failure: the reason is saved with the client
  }
  return { busy, message, check };
}
