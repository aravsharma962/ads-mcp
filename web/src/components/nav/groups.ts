/** The four parts of a client's workspace. Paths are relative to /clients/[clientId]; the first item is where the rail button leads. */
export type NavIcon = "today" | "results" | "create" | "setup";
export const CLIENT_NAV_GROUPS: { title: string; icon: NavIcon; items: { label: string; path: string }[] }[] = [
  { title: "Today", icon: "today", items: [
    { label: "What to do", path: "" }, { label: "Approvals", path: "/approvals" }, { label: "All ads", path: "/actions" },
    { label: "Lead inbox", path: "/inbox" }, { label: "Alerts", path: "/alerts" },
    { label: "Autopilot", path: "/autopilot" }, { label: "Assistant", path: "/assistant" },
  ] },
  { title: "Results", icon: "results", items: [
    { label: "Dashboard", path: "/dashboard" }, { label: "Report", path: "/report" }, { label: "Website leads", path: "/leads" }, { label: "Google Ads", path: "/google" },
    { label: "Revenue", path: "/revenue" }, { label: "Site pages", path: "/pages" }, { label: "Growth", path: "/growth" },
  ] },
  { title: "Create", icon: "create", items: [
    { label: "New campaign", path: "/launch" }, { label: "Bulk ads", path: "/launch/bulk" }, { label: "Audiences", path: "/audiences" }, { label: "Creative", path: "/creative" },
    { label: "Competitors", path: "/competitors" }, { label: "Experiments", path: "/experiments" },
  ] },
  { title: "Setup", icon: "setup", items: [
    { label: "Targets", path: "/targets" }, { label: "Accounts", path: "/accounts" }, { label: "Tracking", path: "/tracking" },
    { label: "Profile", path: "/profile" }, { label: "Brain", path: "/brain" }, { label: "Plan", path: "/plan" },
  ] },
];

/** The part a page belongs to, from its address. Today is the home part. */
export function groupForPath(pathname: string | null, base: string): number {
  const rest = pathname?.startsWith(base + "/") ? pathname.slice(base.length) : "";
  const i = CLIENT_NAV_GROUPS.findIndex((g) => g.items.some((x) => x.path !== "" && (rest === x.path || rest.startsWith(x.path + "/"))));
  return i < 0 ? 0 : i;
}
