import NavLink from "./NavLink";
import { CLIENT_NAV_GROUPS } from "./groups";

const LINK = "block whitespace-nowrap rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 hover:text-gray-900";
const ACTIVE = "bg-white font-medium !text-gray-900 shadow-[inset_3px_0_0_var(--color-brass-500)]";

/** Left rail on large screens, a single scrolling row on small ones. */
export default function ClientNav({ clientId }: { clientId: string }) {
  const base = `/clients/${clientId}`;
  return (
    <nav aria-label="Client sections" className="print:hidden">
      <div className="-mx-6 flex gap-1 overflow-x-auto border-b px-6 pb-2 lg:sticky lg:top-6 lg:mx-0 lg:block lg:space-y-5 lg:overflow-visible lg:border-0 lg:px-0 lg:pb-0">
        {CLIENT_NAV_GROUPS.map((g) => (
          <div key={g.title} className="flex gap-1 lg:block">
            <p className="hidden px-3 pb-1 text-xs font-medium text-gray-500 lg:block">{g.title}</p>
            <ul className="flex gap-1 lg:block lg:space-y-0.5">
              {g.items.map((i) => (
                <li key={i.label}>
                  <NavLink href={base + i.path} exact={i.path === ""} className={LINK} activeClassName={ACTIVE}>{i.label}</NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
