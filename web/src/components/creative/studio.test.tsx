// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import CreativeStudio from "./CreativeStudio";
import ConceptResultsView from "./ConceptResultsView";
import ImagesView from "./ImagesView";
import ImagePicker from "./ImagePicker";
import { MAX_UPLOAD_BYTES } from "@/lib/creative/image-types";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const concept = (o = {}) => ({ id: "k1", set_id: "s", source: "ai", language: "hi", angle: "The doubt", audience: "Shop owners", hook: "धूल की चिंता?", primary_text: "काम बंद होने के बाद।", headline: "साफ काम", cta: "GET_QUOTE", image_idea: "A clean shop at night", reel_script: "0-5s", policy_flags: [], created_at: "2026-12-01", ...o });
const concepts = (o = {}) => ({ set_up: true, concepts: [concept()], ai_available: true, has_profile: true, policy_note: "Not an approval from Meta.", ...o });
const image = { id: "i1", source: "uploaded", mime: "image/png", bytes: 10, prompt: null, created_at: "2026-12-02T00:00:00Z", file_url: "/file/i1" };
const images = (o = {}) => ({ set_up: true, images: [image], can_link: true, generation: { on: true, used: 28, cap: 30 }, ...o });
const results = (o = {}) => ({ set_up: true, ad_account: true, currency: "INR", result_label: "lead", limit: 400, days: 7, results: [], unlinked: [], ...o });
/** Answers by the end of the address; writes are kept in `sent`. */
let sent: { url: string; method: string; body: any }[];
function serve(get: Record<string, unknown>, write: (url: string) => Response = () => json({}, 201)) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") { sent.push({ url, method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body }); return write(url); }
    const k = Object.keys(get).filter((x) => url.endsWith(x)).sort((a, b) => b.length - a.length)[0];
    return k ? json(get[k]) : json({ error: "no route" }, 500);
  });
}
beforeEach(() => { sent = []; fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("concepts", () => {
  it("asks for a set and says how many were left out", async () => {
    serve({ "/concepts": concepts() }, () => json({ concepts: [concept(), concept({ id: "k2" })], asked: 6, too_similar: 4, unusable: 0 }, 201));
    render(<CreativeStudio clientId="c1" canWrite />);
    fireEvent.change(await screen.findByLabelText("Language"), { target: { value: "hi" } });
    fireEvent.change(screen.getByLabelText("How many"), { target: { value: "6" } });
    fireEvent.click(screen.getByText("Write 6 concepts"));
    expect(await screen.findByText(/2 new concepts saved below. You asked for 6.*too close to another idea/)).toBeTruthy();
    expect(sent[0]).toMatchObject({ url: "/api/clients/c1/creative/concepts/generate", body: { language: "hi", count: 6, notes: "" } });
  });
  it("without AI: a blank form and the angle checklist do the job", async () => {
    serve({ "/concepts": concepts({ ai_available: false, concepts: [] }) });
    render(<CreativeStudio clientId="c1" canWrite />);
    await screen.findByText(/AI is not set up/);
    expect(screen.queryByText(/^Write 5/)).toBeNull();
    fireEvent.click(within(screen.getByLabelText("Angles to try")).getByText("Proof."));
    expect((screen.getByLabelText(/^Angle:/) as HTMLInputElement).value).toBe("Proof");
    expect((screen.getByText("Save concept") as HTMLButtonElement).disabled).toBe(true);
    for (const [l, v] of [["Who it speaks to", "Shops"], ["Opening line", "Seen at night?"], ["Main text", "Two hundred boards fitted."], ["Headline", "200 boards"]]) fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
    fireEvent.click(screen.getByText("Save concept"));
    await screen.findByText("Concept saved below.");
    expect(sent[0].body).toMatchObject({ angle: "Proof", cta: "LEARN_MORE", language: "en" });
  });
  it("read-only roles see concepts but no way to change them", async () => {
    serve({ "/concepts": concepts() });
    render(<CreativeStudio clientId="c1" />);
    expect((await screen.findByText("धूल की चिंता?")).closest("[lang=hi]")).toBeTruthy();
    for (const t of ["Remove", "More like this", "Change a copy", "Make the image"]) expect(screen.queryByText(t)).toBeNull();
    expect(screen.getByText("Copy text")).toBeTruthy();
  });
  it("removing asks once more, an error is shown, not set up is explained", async () => {
    serve({ "/concepts": concepts() }, () => json({ error: "Nope" }, 500));
    render(<CreativeStudio clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Remove"));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByText("Yes, remove"));
    expect((await screen.findByRole("alert")).textContent).toBe("Nope");
    cleanup(); serve({ "/concepts": concepts({ set_up: false }) });
    render(<CreativeStudio clientId="c1" canWrite />);
    await screen.findByText(/016_creative_images/);
  });
  it("an image idea opens Images with the description filled in", async () => {
    serve({ "/concepts": concepts(), "/images": images() });
    render(<CreativeStudio clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Make the image"));
    expect(((await screen.findByLabelText("Describe the scene")) as HTMLTextAreaElement).value).toBe("A clean shop at night");
  });
  it("the texts part, with ad fatigue, is still there", async () => {
    serve({ "/concepts": concepts(), "/creative": { assets: [], ai_available: false, policy_note: "x" }, "/fatigue": { ad_account: true, ads: [] } });
    render(<CreativeStudio clientId="c1" />);
    fireEvent.click(await screen.findByText("Texts and tired ads"));
    await screen.findByText("Ad fatigue");
  });
});

describe("results by concept", () => {
  const row = (o = {}) => ({ concept_id: "k1", ads: [{ ad_id: "11111", name: "Night" }], spend: 2000, results: 5, cost: 400, state: "on_target", ...o });
  it("shows cost against the target and offers more like a winner", async () => {
    const onLike = vi.fn();
    serve({ "/concepts": concepts(), "/results": results({ results: [row()] }) });
    render(<ConceptResultsView clientId="c1" canWrite onLike={onLike} />);
    await screen.findByText("₹400 per lead");
    expect(screen.getByText(/Within the target/)).toBeTruthy();
    fireEvent.click(screen.getByText("Make more like this"));
    expect(onLike).toHaveBeenCalledWith("k1");
  });
  it("does not offer it on too few results or over the target", async () => {
    serve({ "/concepts": concepts(), "/results": results({ results: [row({ results: 2 })] }) });
    render(<ConceptResultsView clientId="c1" canWrite onLike={vi.fn()} />);
    await screen.findByText(/Wait for 5 leads/);
    expect(screen.queryByText("Make more like this")).toBeNull();
  });
  it("links an ad to a concept", async () => {
    serve({ "/concepts": concepts(), "/results": results({ unlinked: [{ ad_id: "22222", name: "Day", spend: 90 }] }) });
    render(<ConceptResultsView clientId="c1" canWrite onLike={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Concept for Day"), { target: { value: "k1" } });
    await waitFor(() => expect(sent[0]?.body).toEqual({ ad_id: "22222", concept_id: "k1" }));
  });
});

describe("images", () => {
  it("off: explains it and keeps upload; used up: the button is disabled", async () => {
    serve({ "/images": images({ generation: { on: false, used: 0, cap: 30 } }) });
    render(<ImagesView clientId="c1" canWrite />);
    await screen.findByText(/switched off on this platform/);
    expect(screen.getByText("Upload a photo")).toBeTruthy();
    cleanup(); serve({ "/images": images({ generation: { on: true, used: 30, cap: 30 } }) });
    render(<ImagesView clientId="c1" canWrite idea="A clean terrace after rain" />);
    await screen.findByText(/has used its 30 AI images/);
    expect((screen.getByText("Make the picture") as HTMLButtonElement).disabled).toBe(true);
  });
  it("uploads the file itself, and refuses one over 5 MB before sending", async () => {
    serve({ "/images": images() });
    render(<ImagesView clientId="c1" canWrite />);
    const input = await screen.findByLabelText("Choose a photo");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "a.png", { type: "image/png" })] } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/at most 5 MB/);
    expect(sent).toEqual([]);
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await screen.findByText("Image saved.");
    expect(sent[0].body).toBeInstanceOf(Blob);
  });
  it("a link is made only on request, with the time limit next to it; only for the owner", async () => {
    serve({ "/images": images() }, () => json({ url: "https://files.example/x?token=1" }, 201));
    render(<ImagesView clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Make a link for Meta"));
    expect(((await screen.findByLabelText("Link for Meta")) as HTMLInputElement).value).toBe("https://files.example/x?token=1");
    expect(screen.getByText(/for 24 hours/)).toBeTruthy();
    cleanup(); serve({ "/images": images({ can_link: false }) });
    render(<ImagesView clientId="c1" canWrite />);
    await screen.findByText("Add words");
    expect(screen.queryByText("Make a link for Meta")).toBeNull();
  });
  it("the maker shows guides for 9:16 only", async () => {
    serve({ "/images": images() });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    render(<ImagesView clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Add words"));
    expect(screen.queryByTestId("guides")).toBeNull();
    fireEvent.change(within(screen.getByLabelText("Ad maker")).getByLabelText("Shape"), { target: { value: "story" } });
    expect(screen.getByTestId("guides")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Preview of the ad" }).getAttribute("height")).toBe("1920");
  });
});

describe("ImagePicker", () => {
  it("hands over a fresh link", async () => {
    const onPick = vi.fn();
    serve({ "/images": images() }, () => json({ url: "https://files.example/x" }, 201));
    render(<ImagePicker clientId="c1" onPick={onPick} />);
    fireEvent.click(await screen.findByRole("button", { name: /Uploaded/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith("https://files.example/x"));
    expect(sent[0].url).toBe("/api/clients/c1/creative/images/i1/link");
  });
  it("does not pick when the link failed; explains empty, not set up and other roles", async () => {
    const onPick = vi.fn();
    serve({ "/images": images() }, () => json({ error: "Could not make the link." }, 502));
    render(<ImagePicker clientId="c1" onPick={onPick} />);
    fireEvent.click(await screen.findByRole("button", { name: /Uploaded/ }));
    await screen.findByRole("alert");
    expect(onPick).not.toHaveBeenCalled();
    for (const [o, text] of [[{ images: [] }, /No pictures/], [{ set_up: false }, /not set up yet/], [{ can_link: false }, /Only the agency owner/]] as const) {
      cleanup(); serve({ "/images": images(o) });
      render(<ImagePicker clientId="c1" onPick={onPick} />);
      await screen.findByText(text);
    }
  });
});
