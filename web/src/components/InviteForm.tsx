"use client";

import { useState } from "react";
import { ASSIGNABLE_ROLES, ROLE_LABEL, describeRole, type AssignableRole } from "@/components/team/roleHelp";

export default function InviteForm() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AssignableRole>("member");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/team/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role }) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ ok: false, text: data.error ?? "Could not send the invitation." }); return; }
    setMsg({ ok: true, text: `Invitation sent to ${email}.` });
    setEmail("");
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded bg-white p-4 shadow">
      <h2 className="font-semibold">Invite a teammate</h2>
      <div className="flex flex-wrap gap-3">
        <input type="email" required placeholder="name@agency.com" value={email} onChange={(e) => setEmail(e.target.value)} className="min-w-0 flex-1 basis-52 rounded border px-3 py-2" />
        <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as AssignableRole)} className="rounded border px-3 py-2">
          {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
        <button disabled={busy} className="rounded bg-black px-4 py-2 text-white disabled:opacity-50">Send invite</button>
      </div>
      <p className="text-xs text-gray-500">{ROLE_LABEL[role]}: {describeRole(role)}</p>
      {msg && <p role="status" className={msg.ok ? "text-emerald-800" : "text-rose-700"}>{msg.text}</p>}
    </form>
  );
}
