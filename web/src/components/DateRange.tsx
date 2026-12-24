"use client";

export type Range = { from: string; to: string };
/** Calendar day in the viewer's time zone. In India the UTC day is still yesterday until 05:30. */
const dayAgo = (now: Date, n: number) => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function presetRange(days: number, now = new Date()): Range {
  return { from: dayAgo(now, days), to: dayAgo(now, 1) };
}

export default function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button type="button" onClick={() => onChange(presetRange(7))} className="rounded border px-3 py-1">Last 7 days</button>
      <button type="button" onClick={() => onChange(presetRange(30))} className="rounded border px-3 py-1">Last 30 days</button>
      <label className="flex items-center gap-1">From
        <input type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} className="rounded border px-2 py-1" />
      </label>
      <label className="flex items-center gap-1">To
        <input type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} className="rounded border px-2 py-1" />
      </label>
    </div>
  );
}
