"use client";

import { useState } from "react";
import { ASSIGNABLE_ROLES, ROLE_LABEL, describeRole } from "./roleHelp";
import type { AnyRole } from "@/lib/roles/can";

type Member = { id: string; email: string; role: string };
const known = (r: string): r is AnyRole => r in ROLE_LABEL;
class ApiMessage extends Error {}

export default function TeamMembers({ members, currentUserId }: { members: Member[]; currentUserId: string }) {
  const [roles, setRoles] = useState<Record<string, string>>(() => Object.fromEntries(members.map((m) => [m.id, m.role])));
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function change(id: string, role: string) {
    const before = roles[id];
    setBusy(id); setMsg(null);
    setRoles((r) => ({ ...r, [id]: role }));
    try {
      const res = await fetch(`/api/team/members/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiMessage(typeof body.error === "string" ? body.error : "Could not change the role.");
      setMsg({ ok: true, text: "Role updated." });
    } catch (e) {
      setRoles((r) => ({ ...r, [id]: before }));
      setMsg({ ok: false, text: e instanceof ApiMessage ? e.message : "Could not change the role. Try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-800" : "text-rose-700"}`}>{msg.text}</p>}
      <ul className="divide-y rounded-lg border bg-white">
        {members.map((m) => {
          const role = roles[m.id];
          const canPick = m.id !== currentUserId && role !== "owner";
          return (
            <li key={m.id} className="space-y-1 px-4 py-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span>{m.email}</span>
                {canPick ? (
                  <select aria-label={`Role for ${m.email}`} className="rounded border px-2 py-1" value={role} disabled={busy === m.id} onChange={(e) => change(m.id, e.target.value)}>
                    {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                ) : (
                  <span className="text-gray-500">{known(role) ? ROLE_LABEL[role] : role}</span>
                )}
              </div>
              {known(role) && <p className="text-xs text-gray-500">{describeRole(role)}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
