import { requireTenantContext, NoTenantError } from "@/lib/tenant";
import Rail from "@/components/nav/Rail";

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
    <div className="min-h-screen lg:flex">
      <Rail isOwner={ctx.role === "owner"} />
      <div className="min-w-0 flex-1 px-5 py-6 lg:px-9">{children}</div>
    </div>
  );
}
