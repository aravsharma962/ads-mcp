import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { recordCronRun } from "@/lib/health/heartbeat";
import { runDaily } from "@/lib/reports/daily";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Called by the scheduler (GitHub Actions) with x-cron-secret. Safe to call again: one summary per client per day. */
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return json({ error: "Not found." }, 404);
  if (!secretMatches(request.headers.get("x-cron-secret"), expected)) return json({ error: "Unauthorized." }, 401);
  try {
    const svc = createServiceClient();
    const result = await runDaily(svc);
    await recordCronRun(svc, "daily-summary");
    return json(result);
  } catch {
    return json({ error: "Could not write the daily summaries." }, 500);
  }
}

export async function GET() {
  return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
}
