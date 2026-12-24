import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { recordCronRun } from "@/lib/health/heartbeat";
import { runMetaFeedback } from "@/lib/revenue/meta-feedback";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Called by a scheduler with x-cron-secret, like /api/cron/autopilot. Does nothing unless both platform switches are on. */
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return json({ error: "Not found." }, 404);
  if (!secretMatches(request.headers.get("x-cron-secret"), expected)) return json({ error: "Unauthorized." }, 401);
  const svc = createServiceClient();
  const result = await runMetaFeedback(svc);
  await recordCronRun(svc, "meta-feedback");
  return json(result);
}

export async function GET() {
  return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
}
