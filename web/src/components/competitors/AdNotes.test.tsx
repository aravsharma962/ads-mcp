// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import AdNotes from "./AdNotes";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ad = { id: "a", library_id: "1234567", advertiser: "Rival", started_on: "2026-10-05", ad_text: "Boards that glow", format: "video", created_at: "" };
const serve = (get: unknown, write: () => Response) => fetchMock.mockImplementation(async (_u: string, i?: RequestInit) => (i?.method === "POST" ? write() : json(get)));
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("AdNotes", () => {
  it("saves pasted ads and reports what was already there", async () => {
    serve({ set_up: true, ads: [ad], ai_available: true }, () => json({ added: 1, already_saved: 2, left_out: 0 }, 201));
    render(<AdNotes clientId="c" competitorId="k" canWrite onIdeas={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/Text copied/), { target: { value: "Library ID: 1234567 and more" } });
    fireEvent.click(screen.getByText("Save these ads"));
    await screen.findByText("1 ad saved. 2 ads already there.");
    expect(screen.getByText("Video, running since 2026-10-05")).toBeTruthy();
  });
  it("ideas reload the observations; errors are shown", async () => {
    const onIdeas = vi.fn();
    serve({ set_up: true, ads: [ad], ai_available: true }, () => json({}, 201));
    render(<AdNotes clientId="c" competitorId="k" canWrite onIdeas={onIdeas} />);
    fireEvent.click(await screen.findByText("Suggest ideas we could test"));
    await screen.findByText(/Ideas saved below/);
    expect(onIdeas).toHaveBeenCalled();
    serve({}, () => json({ error: "The monthly AI limit is used up." }, 429));
    fireEvent.click(screen.getByText("Suggest ideas we could test"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/limit is used up/);
  });
  it("read only, no AI and not set up", async () => {
    serve({ set_up: true, ads: [ad], ai_available: false }, () => json({}));
    render(<AdNotes clientId="c" competitorId="k" canWrite={false} onIdeas={vi.fn()} />);
    await screen.findByText("Rival");
    expect(screen.queryByText("Save these ads")).toBeNull();
    cleanup(); serve({ set_up: false, ads: [], ai_available: true }, () => json({}));
    render(<AdNotes clientId="c" competitorId="k" canWrite onIdeas={vi.fn()} />);
    await screen.findByText(/016_creative_images/);
  });
});
