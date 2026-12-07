// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import AudiencesView from "./AudiencesView";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const accounts = { accounts: [{ platform: "meta", external_id: "act_111" }] };

describe("AudiencesView", () => {
  it("creates a pixel audience with the expected body and shows the id", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts)).mockResolvedValueOnce(json({ ok: true, id: "6000000009", kind: "pixel" }, 201));
    render(<AudiencesView clientId="c1" isOwner />);
    const btn = await screen.findByRole("button", { name: /create website audience/i });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Pixel ID"), { target: { value: "1234567890" } });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    await screen.findByText(/Audience created. ID 6000000009/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      kind: "pixel", account: "act_111", name: "Purchasers 30d", pixel_id: "1234567890", event: "Purchase", retention_days: 30,
    });
  });

  it("creates a lookalike with the expected body", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts)).mockResolvedValueOnce(json({ ok: true, id: "6000000010", kind: "lookalike" }, 201));
    render(<AudiencesView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Lookalike name"), { target: { value: "LAL IN" } });
    fireEvent.change(screen.getByLabelText("Source audience ID"), { target: { value: "6000000001" } });
    fireEvent.click(screen.getByRole("button", { name: /create lookalike/i }));
    await screen.findByText(/Lookalike created. ID 6000000010/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      kind: "lookalike", account: "act_111", name: "LAL IN", source_audience_id: "6000000001", country: "IN", ratio_percent: 1,
    });
  });

  it("shows the server's plain error", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts)).mockResolvedValueOnce(json({ error: "Creating audiences in Meta is not enabled on this platform yet." }, 409));
    render(<AudiencesView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Pixel ID"), { target: { value: "1234567890" } });
    fireEvent.click(screen.getByRole("button", { name: /create website audience/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not enabled/));
  });

  it("mentions the limits: no customer list, ~100 people, takes time", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts));
    render(<AudiencesView clientId="c1" isOwner />);
    await screen.findByLabelText("Pixel ID");
    expect(document.body.textContent).toMatch(/customer list/i);
    expect(document.body.textContent).toMatch(/100 people/);
    expect(document.body.textContent).toMatch(/takes time/);
  });

  it("members see no form; no Meta account shows a hint", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts));
    const { unmount } = render(<AudiencesView clientId="c1" isOwner={false} />);
    await screen.findByText(/Only the agency owner/);
    expect(screen.queryByLabelText("Pixel ID")).toBeNull();
    unmount();
    fetchMock.mockResolvedValueOnce(json({ accounts: [] }));
    render(<AudiencesView clientId="c1" isOwner />);
    await screen.findByText(/Connect a Meta ad account first/);
  });
});
