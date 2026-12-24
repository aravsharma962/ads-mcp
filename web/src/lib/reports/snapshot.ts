import { z } from "zod";
import { REPORT_OUTCOMES } from "@/lib/actions/types";
import type { ClientReport } from "./client-report";
import { readable } from "./colour";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Period = z.object({ from: Day, to: Day }).strict();
const Amount = z.number().finite().min(0);
const Pair = z.object({ now: Amount.nullable(), before: Amount.nullable() }).strict();
const Ad = z.object({ name: z.string().max(120), spend: Amount, results: Amount, cost: Amount.nullable() }).strict();
const Lines = z.array(z.string().max(300));

/** Stored snapshots are checked with this on the way in and again on every read. Unknown fields are refused. */
export const SnapshotSchema: z.ZodType<ClientReport> = z.object({
  v: z.literal(1), client_name: z.string().max(200), currency: z.string().regex(/^[A-Z]{3}$/), result_label: z.enum(["lead", "signup", "purchase"]),
  period: Period, previous: Period, outcome: z.enum(REPORT_OUTCOMES), headline: z.string().min(1).max(300), goal: z.string().max(200).nullable(),
  spend: Pair, results: Pair, cost: Pair, best: z.array(Ad).max(3), worst: z.array(Ad).max(3), changes: Lines.max(20), next_steps: Lines.max(10),
  branding: z.object({
    name: z.string().max(80).nullable(), accent: z.string().regex(/^#[0-9a-f]{6}$/).refine(readable),
    logo: z.string().max(280_100).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/).nullable(), contact: z.string().max(160).nullable(),
  }).strict(),
  google: z.object({ spend: Amount, conversions: Amount, cost: Amount.nullable() }).strict().optional(),
}).strict();

export function readSnapshot(v: unknown): ClientReport | null {
  const r = SnapshotSchema.safeParse(v);
  return r.success ? r.data : null;
}
