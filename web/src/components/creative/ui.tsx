import type { PolicyFlag } from "@/lib/creative/policy";

export const field = "mt-1 block w-full rounded-md border px-3 py-2.5 font-normal";
export const primary = "min-h-[46px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60";
export const quiet = "rounded-md border px-3 py-2 text-sm font-semibold hover:bg-gray-50 disabled:opacity-60";

export const Problem = ({ text }: { text: string | null }) => (text ? <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{text}</p> : null);
export const Loading = ({ what }: { what: string }) => <p role="status" className="text-gray-600">Loading {what}...</p>;
export const NotSetUp = () => (
  <p className="max-w-[58ch] bg-marker-soft p-4">This part is not set up yet. Ask the platform admin to run the database update 016_creative_images.sql, then reload this page.</p>
);

export function Flags({ flags }: { flags: PolicyFlag[] }) {
  if (flags.length === 0) return null;
  const seen = [...new Map(flags.map((f) => [f.category, f])).values()];
  return (
    <ul className="mt-3 space-y-1 text-sm" aria-label="Policy notes">
      {seen.map((f) => <li key={f.category} className={f.severity === "needs_human_review" ? "text-over-ink" : "text-gray-700"}>{f.severity === "needs_human_review" ? "Needs a person to review: " : "Check: "}{f.message}</li>)}
    </ul>
  );
}
