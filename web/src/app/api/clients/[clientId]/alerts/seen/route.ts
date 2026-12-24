import { editor, problem } from "@/lib/alerts/http";
import { setAlertStatus } from "@/lib/alerts/store";
import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

/** Owner or manager. Marks every new alert of this client as seen. */
export async function POST(request: Request, { params }: Ctx) {
  const e = await editor(request, (await params).clientId);
  if (e instanceof Response) return e;
  try {
    return json({ changed: await setAlertStatus(createServiceClient(), e.client.id, null, "seen") });
  } catch (err) {
    return problem(err, "Could not save this.");
  }
}
