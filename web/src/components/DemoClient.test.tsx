// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import DemoClient from "./DemoClient";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("DemoClient", () => {
  it("offers to add one and shows the server's reason when it cannot", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "Run supabase/migrations/017_demo_reduce.sql first." }), { status: 409 }));
    render(<DemoClient demoId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a demo client" }));
    expect((await screen.findByRole("alert")).textContent).toContain("017_demo_reduce.sql");
    expect(fetchMock).toHaveBeenCalledWith("/api/demo", { method: "POST" });
  });
  it("removes only after a second click", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<DemoClient demoId="d1" />);
    expect(screen.queryByRole("button", { name: "Add a demo client" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove demo client" }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/demo", { method: "DELETE" });
  });
});
