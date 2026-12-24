"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Active when the path matches. `exact` is for section roots such as the dashboard. */
export function isActivePath(pathname: string | null, href: string, exact = false): boolean {
  if (!pathname) return false;
  return exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");
}

export default function NavLink({ href, exact = false, className, activeClassName, idleClassName = "", children }: {
  href: string; exact?: boolean; className: string; activeClassName: string; idleClassName?: string; children: React.ReactNode;
}) {
  const active = isActivePath(usePathname(), href, exact);
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`${className} ${active ? activeClassName : idleClassName}`}>
      {children}
    </Link>
  );
}
