"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CLIENT_NAV_GROUPS, groupForPath, type NavIcon } from "./groups";

const ICONS: Record<NavIcon | "clients" | "team" | "brand" | "check" | "bell" | "out", React.ReactNode> = {
  today: <path d="M4 7h11M4 12h16M4 17h7M13 3v18" />,
  results: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  create: <path d="M12 4v16M4 12h16" />,
  setup: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.5" /><circle cx="8" cy="17" r="2.5" /></>,
  clients: <path d="M4 20V6l8-3v17M12 9h8v11M2 20h20M8 8v0M8 12v0M8 16v0M16 13v0M16 17v0" />,
  team: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6M16 4.8a3.5 3.5 0 010 6.4M18.5 14.5c1.8.8 2.8 2.7 3 5.5" /></>,
  brand: <path d="M5 4h14v11H5zM9 8h6M9 11h4M8 20h8M12 15v5" />,
  check: <path d="M4 6l2 2 3-4M4 13l2 2 3-4M4 20l2 2 3-4M13 7h7M13 14h7M13 20h7" />,
  bell: <path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4" />,
  out: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" />,
};
const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg aria-hidden width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{ICONS[name]}</svg>
);

const ITEM = "group block w-[62px] text-center text-[12.5px] font-medium lg:w-[68px] lg:text-[13px]";
const face = (on: boolean) => `mx-auto mb-1 grid h-8 w-12 place-items-center rounded-md lg:h-9 ${on ? "bg-marker text-rail" : "text-rail-muted group-hover:bg-rail-accent group-hover:text-white"}`;

/** Dark strip down the left on large screens, across the top on small ones. Inside a client it holds the four parts. */
export default function Rail({ isOwner }: { isOwner: boolean }) {
  const pathname = usePathname();
  const clientId = /^\/clients\/([^/]+)/.exec(pathname ?? "")?.[1];
  const base = `/clients/${clientId}`;
  const current = clientId ? groupForPath(pathname, base) : -1;
  const link = (href: string, icon: keyof typeof ICONS, label: string, on: boolean) => (
    <Link key={label} href={href} aria-current={on ? "page" : undefined} className={`${ITEM} ${on ? "text-white" : "text-rail-muted hover:text-white"}`}>
      <span className={face(on)}><Icon name={icon} /></span>{label}
    </Link>
  );
  return (
    <nav aria-label="Main" className="on-dark flex items-center gap-1 overflow-x-auto bg-rail px-3 py-2 lg:sticky lg:top-0 lg:h-screen lg:w-[88px] lg:shrink-0 lg:flex-col lg:gap-3 lg:overflow-visible lg:px-0 lg:py-5 print:hidden">
      {clientId
        ? CLIENT_NAV_GROUPS.map((g, i) => link(base + g.items[0].path, g.icon, g.title, i === current))
        : link("/clients", "clients", "Clients", pathname === "/clients")}
      <div className="ml-auto flex gap-1 lg:ml-0 lg:mt-auto lg:flex-col lg:gap-3">
        {clientId && link("/clients", "clients", "Clients", false)}
        {!clientId && isOwner && link("/settings/team", "team", "Team", !!pathname?.startsWith("/settings/team"))}
        {!clientId && isOwner && link("/settings/branding", "brand", "Branding", !!pathname?.startsWith("/settings/branding"))}
        {!clientId && isOwner && link("/settings/alerts", "bell", "Alerts", !!pathname?.startsWith("/settings/alerts"))}
        {!clientId && isOwner && link("/settings/health", "check", "Setup check", !!pathname?.startsWith("/settings/health"))}
        <form action="/api/auth/logout" method="post">
          <button className={`${ITEM} text-rail-muted hover:text-white`}><span className={face(false)}><Icon name="out" /></span>Sign out</button>
        </form>
      </div>
    </nav>
  );
}
