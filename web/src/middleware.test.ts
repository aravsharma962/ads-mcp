import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: auth.user } }) } }) }));
import { middleware } from "./middleware";

const go = (path: string) => middleware(new NextRequest(`http://localhost${path}`));
beforeEach(() => { auth.user = null; });

describe("middleware", () => {
  it("lets a shared report open without signing in", async () => {
    expect((await go(`/r/${"A".repeat(43)}`)).headers.get("location")).toBeNull();
  });
  it.each(["/", "/clients", "/reports", "/rx/abc", "/settings/branding"])("still sends %s to the login page", async (p) => {
    expect((await go(p)).headers.get("location")).toBe("http://localhost/login");
  });
});
