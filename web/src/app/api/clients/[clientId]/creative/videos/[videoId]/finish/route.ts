import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { videoGate } from "@/lib/video/http";
import { finishUpload, videoView } from "@/lib/video/store";

type Ctx = { params: Promise<{ clientId: string; videoId: string }> };

/** The browser says the upload is done. The stored file is checked before the video is listed. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await videoGate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot add videos." });
  if (g instanceof Response) return g;
  const r = await finishUpload(createServiceClient(), g.video);
  return r.ok ? json({ video: videoView(r.value) }, 201) : json({ error: r.error }, r.status);
}
