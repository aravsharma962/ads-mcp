import { z } from "zod";
import { json, notFound, readJson } from "@/lib/api";
import { bulkGate } from "@/lib/bulk/http";
import { cancelJob, continueJob, reopenJob, settleItem, startJob, stepJob } from "@/lib/bulk/run";
import { JOB_ACTIONS } from "@/lib/bulk/types";
import { createLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; jobId: string; action: string }> };
export const maxDuration = 60;
const burst = createLimiter({ limit: 120, windowMs: 60_000 });

const Action = z.enum(JOB_ACTIONS);
const Start = z.object({ reviewed: z.boolean().default(false) }).strict();
const Settle = z.object({ item_id: z.string().uuid(), outcome: z.enum(["there", "not_there"]), meta_id: z.string().trim().regex(/^\d{5,30}$/).optional() }).strict();

/** Owner only. `step` sends at most one request to Meta; everything made is paused. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, true);
  if (g instanceof Response) return g;
  const p = await params, action = Action.safeParse(p.action);
  if (!action.success) return notFound();
  if (!burst.hit(g.client.id)) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  const { a, client } = g, svc = createServiceClient(), now = new Date();
  const run = async () => {
    switch (action.data) {
      case "start": {
        const b = Start.safeParse((await readJson(request)) ?? {});
        return b.success ? startJob(a, svc, client, p.jobId, b.data.reviewed, now) : { ok: false as const, status: 400, error: "Check the form and try again." };
      }
      case "settle": {
        const b = Settle.safeParse(await readJson(request));
        return b.success ? settleItem(a, svc, client, p.jobId, b.data, now) : { ok: false as const, status: 400, error: "Enter the ID from Meta Ads Manager (numbers only)." };
      }
      case "step": return stepJob(a, svc, client, p.jobId, now);
      case "cancel": return cancelJob(a, svc, client, p.jobId, now);
      case "continue": return continueJob(a, svc, client, p.jobId, now);
      case "reopen": return reopenJob(a, svc, client, p.jobId, now);
    }
  };
  const r = await run();
  return r.ok ? json(r.body) : json({ error: r.error }, r.status);
}
