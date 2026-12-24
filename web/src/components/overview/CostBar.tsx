/** Same drawing as Today: the target line sits at 40% of the scale, so the scale ends at 2.5 times the target. */
const SCALE = 2.5;
const LINE = `${100 / SCALE}%`;

/** `value` is the cost per result, or what was spent when there is no result yet. Decoration only: the numbers stand beside it. */
export default function CostBar({ value, limit, over }: { value: number; limit: number; over: boolean }) {
  const width = `${Math.min(100, Math.max(1, (value / (limit * SCALE)) * 100))}%`;
  return (
    <span aria-hidden className="relative block h-7 w-full">
      <span className={`absolute left-0 top-1/2 h-4 -translate-y-1/2 ${over ? "bg-over" : "bg-under"}`} style={{ width }} />
      <span className="absolute inset-y-0 w-[5px] -translate-x-1/2 border-x border-rail bg-marker" style={{ left: LINE }} />
    </span>
  );
}
