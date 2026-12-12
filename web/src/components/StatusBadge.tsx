import type { Status } from "@/lib/metrics";

export const STATUS_LABEL: Record<Status, string> = {
  on_target: "On target",
  better: "Better",
  off_target: "Off target",
  no_data: "No data",
};

/** Tinted fills carry the status; text colours are the 800 steps so contrast stays above 4.5:1. */
export const STATUS_CLASS: Record<Status, string> = {
  on_target: "status-on_target bg-emerald-50 text-emerald-900",
  better: "status-better bg-sky-50 text-sky-900",
  off_target: "status-off_target bg-rose-50 text-rose-900",
  no_data: "status-no_data bg-gray-100 text-gray-600",
};

const DOT: Record<Status, string> = {
  on_target: "bg-emerald-600", better: "bg-sky-600", off_target: "bg-rose-600", no_data: "bg-gray-400",
};

export default function StatusBadge({ status, label }: { status: Status; label?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[status]}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[status]}`} />
      {label ?? STATUS_LABEL[status]}
    </span>
  );
}
