/** "12 minutes ago". `now` comes from the caller, so server and browser write the same text. */
export function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "just now";
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (min < 60) return say(min, "minute");
  if (min < 48 * 60) return say(Math.floor(min / 60), "hour");
  return say(Math.floor(min / 1440), "day");
}
