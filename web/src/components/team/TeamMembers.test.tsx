// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import TeamMembers from "./TeamMembers";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ME = "u-me";
const members = [
  { id: ME, email: "me@agency.com", role: "owner" },
  { id: "u2", email: "mgr@agency.com", role: "manager" },
  { id: "u3", email: "old@agency.com", role: "member" },
  { id: "u4", email: "boss2@agency.com", role: "owner" },
];

describe("TeamMembers", () => {
  it("shows each person with a role label and what that role can do", () => {
    render(<TeamMembers members={members} currentUserId={ME} />);
    expect(screen.getByText("mgr@agency.com")).toBeTruthy();
    expect(screen.getAllByText(/Everything, including approving/).length).toBe(2);
    expect(screen.getByText(/Can view data, edit the business profile/)).toBeTruthy();
    expect(screen.getByText(/original read-only role/)).toBeTruthy();
  });
  it("offers a role picker only for other people who are not owners, and never offers owner", () => {
    render(<TeamMembers members={members} currentUserId={ME} />);
    expect(screen.queryByLabelText("Role for me@agency.com")).toBeNull();
    expect(screen.queryByLabelText("Role for boss2@agency.com")).toBeNull();
    const sel = screen.getByLabelText("Role for mgr@agency.com") as HTMLSelectElement;
    expect(sel.value).toBe("manager");
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["manager", "analyst", "creative_editor", "member"]);
  });
  it("changing a role sends PATCH with only the role and confirms", async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true, user_id: "u3", role: "analyst" }));
    render(<TeamMembers members={members} currentUserId={ME} />);
    fireEvent.change(screen.getByLabelText("Role for old@agency.com"), { target: { value: "analyst" } });
    await screen.findByText("Role updated.");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/team/members/u3");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ role: "analyst" });
    expect((screen.getByLabelText("Role for old@agency.com") as HTMLSelectElement).value).toBe("analyst");
    expect(screen.getByText(/^Can view data only\.$/)).toBeTruthy();
  });
  it("a refused change shows the server message and puts the old role back", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "Only the agency owner can change roles." }, 403));
    render(<TeamMembers members={members} currentUserId={ME} />);
    fireEvent.change(screen.getByLabelText("Role for old@agency.com"), { target: { value: "manager" } });
    expect((await screen.findByRole("alert")).textContent).toContain("Only the agency owner");
    expect((screen.getByLabelText("Role for old@agency.com") as HTMLSelectElement).value).toBe("member");
  });
  it("a network failure shows a plain message", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    render(<TeamMembers members={members} currentUserId={ME} />);
    fireEvent.change(screen.getByLabelText("Role for old@agency.com"), { target: { value: "manager" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not change the role/);
  });
  it("disables the picker while a change is in flight (no double submit)", async () => {
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { resolve = r; }));
    render(<TeamMembers members={members} currentUserId={ME} />);
    const sel = screen.getByLabelText("Role for old@agency.com") as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: "analyst" } });
    await waitFor(() => expect(sel.disabled).toBe(true));
    resolve(json({ ok: true, user_id: "u3", role: "analyst" }));
    await waitFor(() => expect(sel.disabled).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
