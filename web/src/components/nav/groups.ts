/** Client sections, grouped by the job they do. Paths are relative to /clients/[clientId]. */
export const CLIENT_NAV_GROUPS: { title: string; items: { label: string; path: string }[] }[] = [
  { title: "Monitor", items: [
    { label: "Dashboard", path: "" }, { label: "Report", path: "/report" }, { label: "Revenue", path: "/revenue" },
    { label: "Leads", path: "/leads" }, { label: "Site pages", path: "/pages" },
  ] },
  { title: "Decide", items: [
    { label: "Actions", path: "/actions" }, { label: "Approvals", path: "/approvals" }, { label: "Autopilot", path: "/autopilot" },
    { label: "Growth", path: "/growth" }, { label: "Experiments", path: "/experiments" },
  ] },
  { title: "Create", items: [
    { label: "Launch", path: "/launch" }, { label: "Audiences", path: "/audiences" },
    { label: "Creative", path: "/creative" }, { label: "Competitors", path: "/competitors" },
  ] },
  { title: "Learn", items: [{ label: "Brain", path: "/brain" }, { label: "Assistant", path: "/assistant" }] },
  { title: "Setup", items: [
    { label: "Profile", path: "/profile" }, { label: "Targets", path: "/targets" }, { label: "Accounts", path: "/accounts" },
    { label: "Tracking", path: "/tracking" }, { label: "Plan", path: "/plan" },
  ] },
];
