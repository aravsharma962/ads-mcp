import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { recordCronRun } from "@/lib/health/heartbeat";
import { runLeads } from "@/lib/leadbox/sync";
import { createServiceClient } from "@/lib/supabase/service";

export const maxDuration = 60;

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Called by the scheduler about every 30 minutes with x-cron-secret. Safe to call again: a lead is stored once. */
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return json({ error: "Not found." }, 404);
  if (!secretMatches(request.headers.get("x-cron-secret"), expected)) return json({ error: "Unauthorized." }, 401);
  try {
    const svc = createServiceClient();
    const result = await runLeads(svc);
    await recordCronRun(svc, "leads");
    return json(result);
  } catch {
    return json({ error: "Could not read the leads." }, 500);
  }
}

export async function GET() {
  return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
}
