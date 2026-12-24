/** "24 Dec, 2:30 pm" in the client's time zone. The year is shown only when it is not this year. */
export function leadTime(iso: string, timezone: string, now = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const show = (tz: string) => {
    const year = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric" }).format(d);
    return new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "numeric", month: "short", ...(year(at) !== year(now) ? { year: "numeric" } : {}), hour: "numeric", minute: "2-digit", hour12: true }).format(at);
  };
  try { return show(timezone); } catch { return show("UTC"); }
}
