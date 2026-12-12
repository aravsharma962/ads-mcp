// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import InviteForm from "./InviteForm";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("InviteForm", () => {
  it("defaults to the member role and explains it", () => {
    render(<InviteForm />);
    expect((screen.getByLabelText("Role") as HTMLSelectElement).value).toBe("member");
    expect(screen.getByText(/Member: Can view data only/)).toBeTruthy();
  });
  it("never offers owner", () => {
    render(<InviteForm />);
    expect(Array.from((screen.getByLabelText("Role") as HTMLSelectElement).options).map((o) => o.value)).not.toContain("owner");
  });
  it("sends the chosen role with the email", async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true }, 201));
    render(<InviteForm />);
    fireEvent.change(screen.getByPlaceholderText("name@agency.com"), { target: { value: "new@x.com" } });
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "creative_editor" } });
    expect(screen.getByText(/Creative editor: Can view data, draft creative/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await screen.findByText("Invitation sent to new@x.com.");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ email: "new@x.com", role: "creative_editor" });
  });
  it("shows the server error", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "This email cannot be invited." }, 409));
    render(<InviteForm />);
    fireEvent.change(screen.getByPlaceholderText("name@agency.com"), { target: { value: "a@b.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() => expect(screen.getByText("This email cannot be invited.")).toBeTruthy());
  });
});
