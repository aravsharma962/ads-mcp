import type { Status } from "@/lib/metrics";
import StatusBadge, { STATUS_CLASS } from "./StatusBadge";

export default function KpiCard({ label, value, status, definition, hint }: {
  label: string; value: string; status: Status; definition: string; hint?: string;
}) {
  return (
    <div data-status={status} className={`group relative rounded border p-3.5 ${STATUS_CLASS[status]}`}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">{label}</span>
        <span tabIndex={0} aria-label={`Definition of ${label}`} title={definition} className="grid h-4 w-4 cursor-help place-items-center rounded-full border border-current text-[10px] opacity-70 hover:opacity-100">?</span>
      </div>
      <div className={`mt-2 font-semibold tracking-tight ${value.length > 12 ? "text-sm leading-6" : "text-2xl"}`}>{value}</div>
      <div className="mt-2"><StatusBadge status={status} label={hint} /></div>
      <span role="tooltip" className="pointer-events-none absolute left-0 top-full z-10 mt-1 hidden w-56 rounded bg-black p-2 text-xs font-normal text-white shadow-lg group-hover:block group-focus-within:block">
        {definition}
      </span>
    </div>
  );
}
