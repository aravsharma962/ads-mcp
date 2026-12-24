import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = vi.hoisted(() => ({ user: null as { id: string } | null, asked: 0 }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => { auth.asked++; return { data: auth.user && { claims: { sub: auth.user.id } } }; } } }) }));
import { middleware } from "./middleware";

const go = (path: string) => middleware(new NextRequest(`http://localhost${path}`));
beforeEach(() => { auth.user = null; auth.asked = 0; });

describe("middleware", () => {
  it("lets a shared report open without signing in", async () => {
    expect((await go(`/r/${"A".repeat(43)}`)).headers.get("location")).toBeNull();
  });
  it("lets a signed-in person through", async () => {
    auth.user = { id: "u1" };
    expect((await go("/clients")).headers.get("location")).toBeNull();
  });
  it.each(["/api/clients", "/login", "/fonts/a.woff2", "/t.js"])("does not spend a session check on %s", async (p) => {
    expect((await go(p)).headers.get("location")).toBeNull();
    expect(auth.asked).toBe(0);
  });
  it.each(["/loginx", "/apix", "/"])("still checks %s", async (p) => { await go(p); expect(auth.asked).toBe(1); });
  it.each(["/", "/clients", "/reports", "/rx/abc", "/settings/branding"])("still sends %s to the login page", async (p) => {
    expect((await go(p)).headers.get("location")).toBe("http://localhost/login");
  });
});
