import { json, notFound } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { videoGate } from "@/lib/video/http";
import { videoLink } from "@/lib/video/store";

type Ctx = { params: Promise<{ clientId: string; videoId: string }> };

/** For signed-in members of the agency only. Sends the player to a one-hour storage link: a video is too big to pass through this app. */
export async function GET(request: Request, { params }: Ctx) {
  const g = await videoGate(request, params, {});
  if (g instanceof Response) return g;
  if (g.video.status !== "ready") return notFound();
  const url = await videoLink(createServiceClient(), g.video, 3600);
  if (!url) return json({ error: "Could not load the video right now." }, 502);
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, no-store", "referrer-policy": "no-referrer", vary: "Cookie" } });
}
