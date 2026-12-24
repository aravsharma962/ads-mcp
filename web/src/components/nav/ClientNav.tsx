"use client";

import { usePathname } from "next/navigation";
import NavLink from "./NavLink";
import { CLIENT_NAV_GROUPS, groupForPath } from "./groups";

/** Pages of the current part, in one row under the client's name. The parts themselves are on the rail. */
export default function ClientNav({ clientId }: { clientId: string }) {
  const base = `/clients/${clientId}`;
  const group = CLIENT_NAV_GROUPS[groupForPath(usePathname(), base)];
  return (
    <nav aria-label={`${group.title} pages`} className="-mx-5 overflow-x-auto border-b px-5 lg:-mx-9 lg:px-9 print:hidden">
      <ul className="flex gap-6">
        {group.items.map((i) => (
          <li key={i.label}>
            <NavLink href={base + i.path} exact={i.path === "" || i.path === "/launch"} className="block whitespace-nowrap border-b-[3px] py-2.5 text-[15px] text-gray-600 hover:text-gray-900" activeClassName="!border-black font-semibold !text-gray-900"
              idleClassName="border-transparent">{i.label}</NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
