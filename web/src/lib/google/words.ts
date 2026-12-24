/** Google can share one conversion between ads, so a count may have a part: 3.5. */
export const count = (n: number): string => n.toLocaleString("en-IN", { maximumFractionDigits: 1 });

const TYPES: Record<string, string> = {
  SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Display", VIDEO: "YouTube", DEMAND_GEN: "Demand Gen", SHOPPING: "Shopping", MULTI_CHANNEL: "App", LOCAL: "Local", SMART: "Smart",
};
export const typeName = (t: string): string => TYPES[t] ?? "Other";
export const statusName = (s: string): string => ({ ENABLED: "On", PAUSED: "Paused", REMOVED: "Removed" })[s] ?? "";
/** 1234567890 as Google writes it: 123-456-7890. */
export const dashed = (id: string): string => id.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
