import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { recordCronRun } from "@/lib/health/heartbeat";
import { runVideoCleanup } from "@/lib/video/store";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Called by the scheduler with x-cron-secret, once a day is enough. Deletes uploads that were never finished or were removed. */
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return json({ error: "Not found." }, 404);
  if (!secretMatches(request.headers.get("x-cron-secret"), expected)) return json({ error: "Unauthorized." }, 401);
  try {
    const svc = createServiceClient();
    const result = await runVideoCleanup(svc);
    await recordCronRun(svc, "videos");
    return json(result);
  } catch {
    return json({ error: "Could not clean up the video uploads." }, 500);
  }
}

export async function GET() {
  return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
}
