// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import ProfileView from "./ProfileView";
import type { ProfileResponse, ProfileRow } from "@/lib/profile/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const CID = "ca000000-0000-4000-8000-000000000001";

const item = (id: string, done: boolean, href: string, label = id) => ({ id, label, done, next_step: done ? "Done." : `Do ${id}`, href });
const base = (o: Partial<ProfileResponse> = {}): ProfileResponse => ({
  profile: null, history: [], can_edit: true, default_currency: "INR",
  checklist: {
    items: [item("ad_account", true, `/clients/${CID}/accounts`, "Connect an ad account"), item("tracking", false, `/clients/${CID}/tracking`, "Install website tracking"),
      item("targets", false, `/clients/${CID}/targets`, "Set performance targets"), item("profile", false, `/clients/${CID}/profile`, "Fill in the business profile"), item("team", false, "/settings/team", "Invite a teammate")] as never,
    done_count: 1, total: 5, audit_ready: true, audit_readiness: "Ready for a read-only audit. 1 of 5 setup steps are done. Add a business profile before drafting campaigns.",
  },
  ...o,
});
const saved = (o: Partial<ProfileRow> = {}): ProfileRow => ({
  id: "p1", tenant_id: "t", client_id: CID, version: 2, objective: "Get 100 qualified leads", kpi_target: { cpl_max: 400 }, currency: "INR", monthly_budget: 60000, margin_pct: 30,
  capacity_per_month: 120, offers: [{ name: "Free audit", description: "30 min call", price: 0 }], exclusions: "No alcohol brands", tone: "Calm", assets_notes: null, attribution_notes: null,
  approval_owner: "aaaaaaaa-0000-4000-8000-000000000001", created_by: "u", created_at: "2026-12-08T10:00:00Z", ...o,
});

describe("ProfileView states", () => {
  it("loading then error", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "Could not load the business profile. Try again." }, 500));
    render(<ProfileView clientId={CID} />);
    expect(screen.getByRole("status").textContent).toMatch(/Loading/);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the business profile");
  });
});

describe("setup checklist", () => {
  it("shows the count, the audit readiness text, and a link for each step that is not done", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByText(/1 of 5 steps done/);
    expect(screen.getByText(/Ready for a read-only audit/)).toBeTruthy();
    const list = screen.getByRole("list", { name: "Setup checklist" });
    const links = within(list).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`/clients/${CID}/tracking`, `/clients/${CID}/targets`, `/clients/${CID}/profile`, "/settings/team"]);
    expect(within(list).getByText("Do tracking")).toBeTruthy();
    expect(within(list).getByText("Connect an ad account").closest("li")?.textContent).toMatch(/Done/);
  });
});

describe("editing", () => {
  it("an owner fills in the form and saves a new version; the body is exactly what was typed", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    expect((screen.getByLabelText("Currency") as HTMLInputElement).value).toBe("INR");
    fireEvent.change(screen.getByLabelText("Main goal"), { target: { value: "Get 100 qualified leads" } });
    fireEvent.change(screen.getByLabelText("Monthly budget"), { target: { value: "60000" } });
    fireEvent.change(screen.getByLabelText("Profit margin (%)"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Max cost per lead"), { target: { value: "400" } });
    fireEvent.change(screen.getByLabelText("Things to avoid"), { target: { value: "No alcohol brands" } });
    fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
    fireEvent.change(screen.getByLabelText("Offer 1 name"), { target: { value: "Free audit" } });
    fireEvent.change(screen.getByLabelText("Offer 1 price"), { target: { value: "0" } });
    fetchMock.mockResolvedValueOnce(json({ profile: saved({ version: 1 }), created: true }, 201));
    fetchMock.mockResolvedValueOnce(json(base({ profile: saved({ version: 1 }) })));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("Saved as version 1.");
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/clients/${CID}/profile`);
    expect(fetchMock.mock.calls[1][1].method).toBe("PUT");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      objective: "Get 100 qualified leads", kpi_target: { cpl_max: 400 }, currency: "INR", monthly_budget: 60000, margin_pct: 30, capacity_per_month: null,
      offers: [{ name: "Free audit", description: null, price: 0 }], exclusions: "No alcohol brands", tone: null, assets_notes: null, attribution_notes: null, approval_owner: null,
    });
  });
  it("loads the latest version into the form and keeps the approval owner when saving", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ profile: saved() })));
    render(<ProfileView clientId={CID} />);
    await waitFor(() => expect((screen.getByLabelText("Main goal") as HTMLTextAreaElement).value).toBe("Get 100 qualified leads"));
    expect((screen.getByLabelText("Max cost per lead") as HTMLInputElement).value).toBe("400");
    expect((screen.getByLabelText("Offer 1 name") as HTMLInputElement).value).toBe("Free audit");
    fetchMock.mockResolvedValueOnce(json({ profile: saved(), created: false }, 200));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("No changes to save.");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).approval_owner).toBe("aaaaaaaa-0000-4000-8000-000000000001");
  });
  it("shows the server's message next to the field", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fetchMock.mockResolvedValueOnce(json({ error: "Check the fields below and try again.", fields: { objective: "Describe the main goal in at least 3 characters.", margin_pct: "Too big." } }, 400));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("Describe the main goal in at least 3 characters.");
    expect(screen.getByText("Too big.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Check the fields below");
  });
  it("catches a number typed as text before sending anything", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fireEvent.change(screen.getByLabelText("Main goal"), { target: { value: "Grow sales" } });
    fireEvent.change(screen.getByLabelText("Monthly budget"), { target: { value: "sixty thousand" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByText("Enter a number.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("an offer with a price but no name is caught before sending", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fireEvent.change(screen.getByLabelText("Main goal"), { target: { value: "Grow sales" } });
    fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
    fireEvent.change(screen.getByLabelText("Offer 1 price"), { target: { value: "99" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByText("Give every offer a name.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("completely empty offer rows are dropped, and offers stop at 20", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    for (let i = 0; i < 25; i++) { const b = screen.getByRole("button", { name: "Add offer" }) as HTMLButtonElement; if (!b.disabled) fireEvent.click(b); }
    expect(screen.queryByLabelText("Offer 21 name")).toBeNull();
    expect(screen.getByLabelText("Offer 20 name")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Main goal"), { target: { value: "Grow sales" } });
    fetchMock.mockResolvedValueOnce(json({ profile: saved(), created: true }, 201)).mockResolvedValueOnce(json(base()));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("Saved as version 2.");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).offers).toEqual([]);
  });
  it("an offer can be removed", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ profile: saved() })));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Offer 1 name");
    fireEvent.click(screen.getByRole("button", { name: "Remove offer 1" }));
    expect(screen.queryByLabelText("Offer 1 name")).toBeNull();
  });
  it("the button is disabled while saving so a double click sends one request", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fireEvent.change(screen.getByLabelText("Main goal"), { target: { value: "Grow sales" } });
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { resolve = r; }));
    const btn = screen.getByRole("button", { name: /Save profile|Saving/ }) as HTMLButtonElement;
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);   // 1 load + 1 save
    fetchMock.mockResolvedValueOnce(json(base()));
    resolve(json({ profile: saved(), created: true }, 201));
    await screen.findByText("Saved as version 2.");
  });
  it("a permission error from the server is shown", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fetchMock.mockResolvedValueOnce(json({ error: "You do not have permission to change the business profile." }, 403));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect((await screen.findByRole("alert")).textContent).toContain("do not have permission");
  });
  it("a network failure shows a plain message", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not save the profile/);
  });
});

describe("read-only roles", () => {
  it("fields are disabled, there is no save button, and the reason is stated", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ can_edit: false, profile: saved() })));
    render(<ProfileView clientId={CID} />);
    await screen.findByLabelText("Main goal");
    expect((screen.getByLabelText("Main goal") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByLabelText("Monthly budget") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add offer" })).toBeNull();
    expect(screen.getByText(/Only owners and managers can change the business profile/)).toBeTruthy();
  });
});

describe("version history", () => {
  it("lists versions newest first", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ profile: saved(), history: [
      { version: 2, created_at: "2026-12-08T10:00:00Z", created_by: "u", objective: "Get 100 qualified leads" },
      { version: 1, created_at: "2026-12-01T10:00:00Z", created_by: "u", objective: "Get leads" },
    ] })));
    render(<ProfileView clientId={CID} />);
    const list = await screen.findByRole("list", { name: "Version history" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Version 2");
    expect(rows[1].textContent).toContain("Get leads");
  });
  it("says so when nothing is saved yet", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<ProfileView clientId={CID} />);
    expect(await screen.findByText("No profile saved yet.")).toBeTruthy();
  });
});
