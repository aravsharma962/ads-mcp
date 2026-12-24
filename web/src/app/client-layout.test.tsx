// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const s = vi.hoisted(() => ({ client: {} as Record<string, unknown>, role: "owner" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/tenant", () => ({ requireTenantContext: async () => ({ tenantId: "t", role: s.role }) }));
vi.mock("@/lib/api", () => ({ getOwnedClient: async () => s.client }));
vi.mock("@/components/nav/ClientNav", () => ({ default: () => null }));

import ClientLayout from "./(app)/clients/[clientId]/layout";

const show = async () => render(await ClientLayout({ children: <p>Page</p>, params: Promise.resolve({ clientId: "c" }) }));
const base = { id: "c", name: "Clinic", currency: "INR", timezone: "Asia/Kolkata" };

describe("client pages before the database updates have been run", () => {
  beforeEach(() => { s.role = "owner"; });
  it("say so and link the owner to the setup check", async () => {
    s.client = base;                     // no is_demo column: migration 017 has not been run
    await show();
    expect(screen.getByRole("note").textContent).toMatch(/database updates have not been run/i);
    expect(screen.getByRole("link", { name: /setup check/i }).getAttribute("href")).toBe("/settings/health");
    expect(screen.getByText("Page")).toBeTruthy();
  });
  it("tell others to ask the owner, without a link they cannot open", async () => {
    s.client = base; s.role = "analyst";
    await show();
    expect(screen.getByRole("note").textContent).toMatch(/ask the agency owner/i);
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("show nothing extra once they have been run", async () => {
    s.client = { ...base, is_demo: false };
    await show();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
