import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { runAutopilot } from "@/lib/autopilot/autopilot";
import { recordCronRun } from "@/lib/health/heartbeat";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Called by the scheduler (GitHub Actions) with x-cron-secret. Does nothing unless AUTOPILOT_ENABLED=1. */
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return json({ error: "Not found." }, 404);
  if (!secretMatches(request.headers.get("x-cron-secret"), expected)) return json({ error: "Unauthorized." }, 401);
  const svc = createServiceClient();
  const summary = await runAutopilot(svc);
  await recordCronRun(svc, "autopilot");
  return json(summary);
}

export async function GET() {
  return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
}
