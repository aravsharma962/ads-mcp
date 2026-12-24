import { z } from "zod";
import { apiContext, json } from "@/lib/api";
import { createLimiter } from "@/lib/ratelimit";
import { loadBrandingRow, saveBranding, toBranding, type BrandingRow } from "@/lib/reports/branding";
import { normHex } from "@/lib/reports/colour";
import { NOT_SET_UP, NotSetUpError, dbFailure } from "@/lib/reports/db";
import { MAX_LOGO_BYTES, checkLogo, decodeLogo, type LogoResult } from "@/lib/reports/logo";
import { readCappedBody } from "@/lib/revenue/store";
import { SafeFetchError, safeFetchImage } from "@/lib/safe-fetch/safe-fetch";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

const FORBIDDEN = () => json({ error: "Only the agency owner can change report branding." }, 403);
const line = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/);
const Body = z.object({
  display_name: line(80), contact_line: line(160),
  accent: z.string().refine((v) => v.trim() === "" || normHex(v) !== null),
  logo: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("keep") }).strict(), z.object({ kind: z.literal("remove") }).strict(),
    z.object({ kind: z.literal("upload"), data: z.string().min(1) }).strict(), z.object({ kind: z.literal("url"), url: z.string().trim().min(1).max(2000) }).strict(),
  ]),
}).strict();
/** A 200 KB logo is about 270 KB as text. */
const MAX_BODY = 300 * 1024;
const perTenant = createLimiter({ limit: 30, windowMs: 60 * 60_000 });

const answer = (row: BrandingRow | null) => ({
  set_up: true, display_name: row?.display_name ?? "", accent: row?.accent ?? "", contact_line: row?.contact_line ?? "", logo: toBranding(row)?.logo ?? null,
});

export async function GET() {
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return FORBIDDEN();
  try {
    return json(answer(await loadBrandingRow(a.db, a.ctx.tenantId)));
  } catch (e) {
    if (e instanceof NotSetUpError) return json({ ...answer(null), set_up: false, message: NOT_SET_UP });
    return json({ error: "Could not load the report branding." }, 500);
  }
}

/** The picture is downloaded once and stored, so a report never depends on (or reveals its reader to) another site. */
async function logoFromUrl(url: string): Promise<LogoResult> {
  if (!/^https:\/\//i.test(url)) return { ok: false, error: "The logo address must start with https." };
  try {
    return checkLogo(await safeFetchImage(url, { maxBytes: MAX_LOGO_BYTES }));
  } catch (e) {
    if (e instanceof SafeFetchError && e.code === "too_large") return { ok: false, error: "The logo is larger than 200 KB. Save a smaller version and try again." };
    return { ok: false, error: e instanceof SafeFetchError ? e.message : "Could not read that address." };
  }
}

export async function PUT(request: Request) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return FORBIDDEN();
  const raw = await readCappedBody(request, MAX_BODY);
  if (raw === null) return json({ error: "The logo is larger than 200 KB. Save a smaller version and try again." }, 413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { input = null; }
  const parsed = Body.safeParse(input);
  if (!parsed.success) return json({ error: "Check the name (80 characters), contact line (160 characters) and colour (like #0b5475)." }, 400);
  if (!perTenant.hit(a.ctx.tenantId)) return json({ error: "Too many changes in the last hour. Try again later." }, 429);

  const v = parsed.data;
  const patch: Partial<BrandingRow> = { display_name: v.display_name || null, contact_line: v.contact_line || null, accent: normHex(v.accent) };
  if (v.logo.kind === "remove") Object.assign(patch, { logo_mime: null, logo_base64: null });
  if (v.logo.kind === "upload" || v.logo.kind === "url") {
    const logo = v.logo.kind === "upload" ? decodeLogo(v.logo.data) : await logoFromUrl(v.logo.url);
    if (!logo.ok) return json({ error: logo.error }, 400);
    Object.assign(patch, { logo_mime: logo.mime, logo_base64: logo.base64 });
  }
  try {
    const svc = createServiceClient();
    await saveBranding(svc, a.ctx.tenantId, patch);
    return json(answer(await loadBrandingRow(svc, a.ctx.tenantId)));
  } catch (e) {
    const f = dbFailure(e, "Could not save the report branding.");
    return json({ error: f.error }, f.status);
  }
}
