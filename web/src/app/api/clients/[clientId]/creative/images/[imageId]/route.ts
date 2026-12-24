import { json } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { imageGate } from "@/lib/creative/image-gate";
import { deleteImage } from "@/lib/creative/image-store";

type Ctx = { params: Promise<{ clientId: string; imageId: string }> };

export async function DELETE(request: Request, { params }: Ctx) {
  const g = await imageGate(request, params, { mutate: true, cap: "write_creative", denied: "Your role cannot remove images." });
  if (g instanceof Response) return g;
  const r = await deleteImage(createServiceClient(), g.image);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
