import { leadsCsv } from "@/lib/leadbox/csv";
import { PRIVATE, failure, inboxApi, keyMissing } from "@/lib/leadbox/http";
import { loadForExport } from "@/lib/leadbox/store";
import { CSV_MAX_ROWS } from "@/lib/leadbox/types";
import { isDemo } from "@/lib/demo/guard";

export const maxDuration = 60;
/** Vercel refuses larger answers. */
const MAX_BYTES = 4_200_000;

/** Owner only: the newest leads as a spreadsheet file. */
export async function GET(request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  const off = isDemo(a.client) ? null : keyMissing();
  if (off) return off;
  try {
    let rows = await loadForExport(a.svc, a.client, CSV_MAX_ROWS);
    let csv = leadsCsv(rows, a.client.timezone);
    while (Buffer.byteLength(csv) > MAX_BYTES) { rows = rows.slice(0, Math.floor(rows.length * 0.8)); csv = leadsCsv(rows, a.client.timezone); }
    return new Response(csv, { headers: {
      ...PRIVATE, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="leads.csv"', "x-content-type-options": "nosniff",
    } });
  } catch (e) {
    return failure(e, "Could not make the file. Try again in a moment.");
  }
}
