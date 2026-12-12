import Link from "next/link";
import { requireTenantContext, NoTenantError } from "@/lib/tenant";
import NavLink from "@/components/nav/NavLink";

const TOP = "border-b-2 border-transparent px-1 py-4 text-sm text-gray-600 hover:text-gray-900";
const TOP_ACTIVE = "!border-brass-500 font-medium !text-gray-900";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let ctx;
  try {
    ctx = await requireTenantContext();
  } catch (e) {
    if (e instanceof NoTenantError) {
      return (
        <main className="mx-auto mt-24 max-w-md rounded-lg border bg-white p-6">
          <h1 className="mb-2 text-lg font-semibold">No agency access</h1>
          <p className="text-sm text-gray-700">{e.message}</p>
          <form action="/api/auth/logout" method="post" className="mt-4">
            <button className="rounded-md border px-3 py-1.5 text-sm hover:bg-gray-50">Sign out</button>
          </form>
        </main>
      );
    }
    throw e;
  }
  return (
    <div>
      <header className="border-b bg-white print:hidden">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between px-6">
          <div className="flex items-center gap-4 sm:gap-8">
            <Link href="/clients" className="flex items-center gap-2 whitespace-nowrap py-3 font-semibold tracking-tight">
              <span aria-hidden className="grid h-6 w-6 place-items-center rounded bg-black text-xs text-white shadow-[inset_0_-3px_0_var(--color-brass-500)]">A</span>
              Ads Platform
            </Link>
            <nav className="flex gap-5">
              <NavLink href="/clients" className={TOP} activeClassName={TOP_ACTIVE}>Clients</NavLink>
              {ctx.role === "owner" && <NavLink href="/settings/team" className={TOP} activeClassName={TOP_ACTIVE}>Team</NavLink>}
            </nav>
          </div>
          <form action="/api/auth/logout" method="post">
            <button className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm text-gray-600 hover:bg-gray-100 hover:text-gray-900">Sign out</button>
          </form>
        </div>
      </header>
      <div className="mx-auto max-w-[1240px] px-6 py-6">{children}</div>
    </div>
  );
}
