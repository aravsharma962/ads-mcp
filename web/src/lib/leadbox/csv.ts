import { STATUS_LABEL, type InboxRow } from "./types";

/**
 * Spreadsheet programs run a cell that starts with = + - or @ as a formula, and people can type anything into a form.
 * Such cells get a ' in front, which makes them plain text. Every cell is quoted.
 */
export function csvCell(value: string | number | null): string {
  let s = value === null ? "" : String(value).replace(/\r\n?/g, "\n").replace(/\0/g, "");
  if (typeof value === "string" && /^[\s\u00a0\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20|%]/.test(s) || /^[\t\n]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const timeIn = (iso: string, timezone: string) => {
  const o = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const fmt = (tz: string) => new Intl.DateTimeFormat("en-CA", { ...o, timeZone: tz }).format(new Date(iso)).replace(",", "");
  try { return fmt(timezone); } catch { return fmt("UTC"); }
};
/** Country code, a space, then the number: a plain +91... would be read as a formula, and digits alone as 9.1E+11. */
const phoneCell = (dial: string | null, raw: string | null) => (dial ? (/^91\d{10}$/.test(dial) ? `91 ${dial.slice(2)}` : `${dial.slice(0, 2)} ${dial.slice(2)}`) : raw);

export function leadsCsv(rows: InboxRow[], timezone: string): string {
  const head = ["Time", "Name", "Phone", "Email", "Form", "Ad", "Status", "Sale amount", "Note", "Answers"];
  const lines = rows.map((r) => [
    timeIn(r.created_time, timezone), r.unreadable ? "Cannot be opened" : r.contact?.name ?? null, phoneCell(r.contact?.dial ?? null, r.contact?.phone ?? null), r.contact?.email ?? null,
    r.form, r.ad, STATUS_LABEL[r.status], r.sale_amount, r.note, (r.contact?.answers ?? []).map((a) => `${a.question}: ${a.answer}`).join("\n"),
  ]);
  // The first character tells Excel the file is UTF-8, so Hindi names are shown correctly.
  return `\ufeff${[head, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
