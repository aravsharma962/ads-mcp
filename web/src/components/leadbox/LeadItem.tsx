"use client";

import { useId, useState } from "react";
import { messageOf, send } from "@/components/reports/send";
import { shortMoney } from "@/components/today/money";
import { INBOX_STATUSES, NOTE_MAX, STATUS_LABEL, type InboxRow, type InboxStatus, type SaveResponse } from "@/lib/leadbox/types";
import { leadTime } from "./time";

type Props = {
  base: string; row: InboxRow; currency: string; timezone: string; canEdit: boolean; isOwner: boolean; demo: boolean;
  /** null: the lead was deleted. */
  onChange: (patch: Partial<InboxRow> | null) => void;
};
const LINK = "inline-flex min-h-[44px] flex-1 items-center justify-center rounded-md border px-4 font-semibold hover:bg-gray-50 sm:flex-none";

export default function LeadItem({ base, row, currency, timezone, canEdit, isOwner, demo, onChange }: Props) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [note, setNote] = useState(row.note ?? "");
  const [amount, setAmount] = useState(row.sale_amount === null ? "" : String(row.sale_amount));
  const [asking, setAsking] = useState(false);
  const c = row.contact;
  const name = c?.name ?? (row.hidden ? "Name hidden" : row.unreadable ? "Details cannot be opened" : "No name given");

  async function save(body: { status?: InboxStatus; amount?: number | null; note?: string | null }, done?: string) {
    setBusy(true); setErr(null); setInfo(null);
    try {
      const r = await send<SaveResponse>("PATCH", `${base}/${row.id}`, body);
      if (body.status !== undefined || body.amount !== undefined) {
        onChange({ status: r.demo ? body.status ?? row.status : r.status, sale_amount: r.sale_amount });
        if (r.status !== "won") setAmount("");
        if (r.told_meta) setInfo("Your numbers are corrected. Meta was already told about the earlier status, and that cannot be taken back.");
        else if (r.counted === "later") setInfo("Status saved. The cost numbers will follow in a few minutes.");
        else if (done) setInfo(done);
      }
      if (body.note !== undefined) { onChange({ note: body.note, has_note: body.note !== null }); setInfo(r.demo ? "Demo: the note is not saved." : "Note saved."); }
    } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  function saveAmount() {
    const text = amount.replace(/[,\s]/g, "");
    if (text !== "" && !/^\d{1,9}(\.\d{1,2})?$/.test(text)) { setInfo(null); setErr("Enter the amount as a number, for example 45000."); return; }
    void save({ status: "won", amount: text === "" ? null : Number(text) }, demo ? "Demo: the amount is not saved." : "Sale amount saved.");
  }
  async function remove() {
    setBusy(true); setErr(null);
    try { await send("DELETE", `${base}/${row.id}`, undefined, "Could not delete this lead."); onChange(null); } catch (e) { setErr(messageOf(e)); setBusy(false); }
  }

  return (
    <li className="border-b py-4">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="min-w-0 break-words text-lg font-semibold">{name}</h3>
        <p className="shrink-0 text-sm text-gray-600">{leadTime(row.created_time, timezone)}</p>
      </div>
      {c?.phone && <p className="break-words">{c.phone}</p>}
      <p className="break-words text-sm text-gray-600">{row.ad ? `${row.form}, from ad ${row.ad}` : row.form}</p>
      {row.same_number > 0 && <p className="mt-1 inline-block bg-marker-soft px-2 py-0.5 text-sm text-gray-900">Same number as {row.same_number} other {row.same_number === 1 ? "lead" : "leads"}</p>}
      {row.unreadable && <p className="mt-1 text-sm text-gray-700">This lead was saved with a different LEADS_ENC_KEY. Put the old key back to open it.</p>}

      {canEdit ? (
        <div className="mt-3 flex flex-wrap items-end gap-2.5">
          {c?.dial && (demo ? (
            <>
              <button type="button" disabled className={`${LINK} opacity-60`}>Call</button>
              <button type="button" disabled className={`${LINK} opacity-60`}>WhatsApp</button>
            </>
          ) : (
            <>
              <a href={`tel:+${c.dial}`} aria-label={`Call ${name}`} className={LINK}>Call</a>
              <a href={`https://wa.me/${c.dial}`} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${name}`} className={LINK}>WhatsApp</a>
            </>
          ))}
          <label className="block w-full text-sm font-semibold sm:w-auto">Status
            <select value={row.status} disabled={busy} onChange={(e) => save({ status: e.target.value as InboxStatus })} className="mt-1 block min-h-[44px] w-full rounded-md border px-3 text-base font-normal sm:w-44">
              {INBOX_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
        </div>
      ) : <p className="mt-1">{STATUS_LABEL[row.status]}{row.has_note ? ", has a note" : ""}</p>}

      {canEdit && row.status === "won" && (
        <div className="mt-3 flex flex-wrap items-end gap-2.5">
          <label className="block text-sm font-semibold">Sale amount in {currency} (optional)
            <input inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1 block min-h-[44px] w-44 rounded-md border px-3 text-base font-normal" />
          </label>
          <button type="button" disabled={busy} onClick={saveAmount} className="min-h-[44px] rounded-md border px-4 hover:bg-gray-50 disabled:opacity-60">Save amount</button>
          {row.sale_amount !== null && <p className="pb-2.5 text-sm text-gray-600">Saved: {shortMoney(row.sale_amount, currency)}</p>}
        </div>
      )}
      {info && <p role="status" className="mt-3 bg-gray-100 p-3 text-sm">{info}</p>}
      {err && <p role="alert" className="mt-3 rounded-md bg-over-soft p-3 text-sm text-over-ink">{err}</p>}

      {canEdit && (
        <>
          {!open && row.note && <p className="mt-3 whitespace-pre-line break-words text-gray-700">Note: {row.note}</p>}
          <button type="button" aria-expanded={open} aria-controls={`${uid}-more`} onClick={() => setOpen(!open)} className="mt-1 min-h-[44px] underline underline-offset-4">{open ? "Hide answers and note" : "Answers and note"}</button>
          <div id={`${uid}-more`} hidden={!open}>
            {c && (c.email || c.answers.length > 0) && (
              <dl className="mb-4 border-t">
                {[...(c.email ? [{ question: "Email", answer: c.email }] : []), ...c.answers].map((a, i) => (
                  <div key={i} className="border-b py-2 sm:flex sm:gap-4"><dt className="text-sm text-gray-600 sm:w-1/3 sm:shrink-0">{a.question}</dt><dd className="break-words">{a.answer}</dd></div>
                ))}
              </dl>
            )}
            <label htmlFor={`${uid}-note`} className="block text-sm font-semibold">Note</label>
            <textarea id={`${uid}-note`} rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded-md border px-3 py-2 text-base" />
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" disabled={busy || note.trim() === (row.note ?? "")} onClick={() => save({ note: note.trim() || null })} className="min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60">Save note</button>
              {isOwner && !demo && (asking ? (
                <>
                  <button type="button" disabled={busy} onClick={remove} className="min-h-[44px] rounded-md border px-4 font-semibold text-over-ink disabled:opacity-60">Delete for good</button>
                  <button type="button" disabled={busy} onClick={() => setAsking(false)} className="min-h-[44px] underline underline-offset-4">Keep it</button>
                </>
              ) : <button type="button" onClick={() => setAsking(true)} aria-label={`Delete ${name}`} className="min-h-[44px] px-1 text-over-ink underline underline-offset-4">Delete this lead</button>)}
            </div>
            {asking && <p className="mt-2 text-sm text-gray-700">This removes the person&apos;s details and what was counted for them here. Meta keeps its own copy.</p>}
          </div>
        </>
      )}
    </li>
  );
}
