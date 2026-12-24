// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LaunchView from "@/components/launch/LaunchView";
import CreativeStudio from "@/components/creative/CreativeStudio";
import CoverPicker from "./CoverPicker";
import VideoPicker from "./VideoPicker";
import VideosView from "./VideosView";
import { MAX_VIDEO_BYTES } from "@/lib/video/types";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const video = (o = {}) => ({ id: "v1", label: "Clinic tour", mime: "video/mp4", bytes: 9_000_000, duration: 22, width: 1080, height: 1920, created_at: "2026-12-02T00:00:00Z", file_url: "/file/v1", cover_url: null, ...o });
const library = (o = {}) => ({ set_up: true, videos: [video()], used_bytes: 9_000_000, can_send: true, ...o });
let sent: { url: string; method: string; body: any }[];
const fetchMock = vi.fn();
function serve(get: unknown, write: (url: string, body: any) => Response = () => json({ ok: true })) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") return json(url.endsWith("/accounts") ? { accounts: [{ platform: "meta", external_id: "act_111" }], currency: "INR" } : get);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    sent.push({ url, method: init.method, body });
    return write(url, body);
  });
}
/** Storage: keeps what was put, answers with `status`. */
const puts: { url: string; headers: Record<string, string>; file: unknown }[] = [];
let putStatus = 200;
class FakeXhr {
  status = 0; upload: { onprogress?: (e: object) => void } = {}; headers: Record<string, string> = {}; url = "";
  onload?: () => void; onerror?: () => void; onabort?: () => void;
  open(_m: string, url: string) { this.url = url; }
  setRequestHeader(k: string, v: string) { this.headers[k] = v; }
  abort() { this.onabort?.(); }
  send(file: unknown) {
    puts.push({ url: this.url, headers: this.headers, file });
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
    if (putStatus) setTimeout(() => { this.status = putStatus; this.onload?.(); }, 0);
  }
}
const START = { id: "v9", upload_url: "https://proj.supabase.co/up?token=T", mime: "video/mp4" };
const choose = async (f: File) => fireEvent.change(await screen.findByLabelText("Choose a video"), { target: { files: [f] } });
const mp4 = (size = 20) => new File([new Uint8Array(size)], "tour.mp4", { type: "video/mp4" });

beforeEach(() => {
  sent = []; puts.length = 0; putStatus = 200; fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock); vi.stubGlobal("XMLHttpRequest", FakeXhr);
  URL.createObjectURL = vi.fn(() => "blob:1"); URL.revokeObjectURL = vi.fn();
  // jsdom opens no videos: say at once that the numbers cannot be read.
  Object.defineProperty(HTMLMediaElement.prototype, "src", { configurable: true, get() { return this.getAttribute("src") ?? ""; }, set(v: string) { this.setAttribute("src", v); setTimeout(() => this.onerror?.(new Event("error")), 0); } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("video library", () => {
  it("uploads straight to storage, checks, then offers a cover", async () => {
    serve(library({ videos: [] }), (u) => (u.endsWith("/finish") ? json({ video: video({ id: "v9" }) }, 201) : json(START, 201)));
    render(<VideosView clientId="c1" canWrite />);
    fireEvent.change(await screen.findByLabelText("Name (optional)"), { target: { value: "Clinic tour" } });
    await choose(mp4());
    await screen.findByText(/Now choose its cover picture/);
    expect(sent[0]).toMatchObject({ url: "/api/clients/c1/creative/videos", body: { mime: "video/mp4", bytes: 20, label: "Clinic tour", duration: null, width: null, height: null } });
    expect(puts[0].url).toBe(START.upload_url);
    expect(puts[0].file).toBeInstanceOf(File);
    expect(puts[0].headers["content-type"]).toBe("video/mp4");
    expect(sent[1].url).toMatch(/v9\/finish$/);
    expect(sent.some((s) => s.body instanceof Blob)).toBe(false);          // the file never goes through our server
    expect(screen.getByLabelText("Cover picture")).toBeTruthy();
  });
  it("too big or another type is refused before anything is sent", async () => {
    serve(library());
    render(<VideosView clientId="c1" canWrite />);
    const big = mp4(); Object.defineProperty(big, "size", { value: MAX_VIDEO_BYTES + 1 });
    await choose(big);
    expect((await screen.findByRole("alert")).textContent).toMatch(/at most 50 MB/);
    await choose(new File(["x"], "a.webm", { type: "video/webm" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/MP4 or MOV/));
    expect(sent).toEqual([]);
  });
  it("a broken upload gives the place back and says what to do", async () => {
    serve(library(), () => json(START, 201)); putStatus = 500;
    render(<VideosView clientId="c1" canWrite />);
    await choose(mp4());
    expect((await screen.findByRole("alert")).textContent).toMatch(/stopped before it was finished/);
    expect(sent.at(-1)).toMatchObject({ method: "DELETE", url: "/api/clients/c1/creative/videos/v9" });
  });
  it("can be cancelled half way, with the progress shown", async () => {
    serve(library(), () => json(START, 201)); putStatus = 0;
    render(<VideosView clientId="c1" canWrite />);
    await choose(mp4());
    await screen.findByText(/50% uploaded/);
    fireEvent.click(screen.getByText("Cancel"));
    expect((await screen.findByRole("alert")).textContent).toBe("Upload cancelled.");
    expect(sent.at(-1)?.method).toBe("DELETE");
  });
  it("a refused file shows the server's reason, also after the second check", async () => {
    let n = 0;
    serve(library(), (u) => (u.endsWith("/finish") ? json({ error: n++ ? "Not found." : "This file is not an MP4 or MOV video." }, n > 1 ? 404 : 415) : json(START, 201)));
    render(<VideosView clientId="c1" canWrite />);
    await choose(mp4());
    expect((await screen.findByRole("alert")).textContent).toMatch(/not an MP4 or MOV/);
  });
  it("gives advice; readers get no buttons; removing asks once more", async () => {
    serve(library());
    render(<VideosView clientId="c1" canWrite={false} />);
    await screen.findByText(/best shape for Reels/);
    for (const t of ["Upload a video", "Choose a cover", "Remove"]) expect(screen.queryByText(t)).toBeNull();
    cleanup();
    render(<VideosView clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Remove"));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByText("Yes, remove"));
    await screen.findByText("Video removed.");
  });
  it("demo examples are marked and have no actions; not set up is explained; there is a tab for it", async () => {
    serve(library({ videos: [video({ id: "example-1", example: true, file_url: null })] }));
    render(<VideosView clientId="c1" canWrite />);
    await screen.findByText(/made-up examples/);
    expect(screen.queryByText("Remove")).toBeNull();
    cleanup(); serve({ ...library({ set_up: false }), concepts: [] });
    render(<CreativeStudio clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Videos"));
    await screen.findByText(/019_creative_videos/);
  });
});

describe("cover", () => {
  it("saves the frame as a picture and links it to the video", async () => {
    const onSaved = vi.fn(), drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["j"], { type: "image/jpeg" })));
    serve({}, (u) => (u.endsWith("/images") ? json({ image: { id: "i7" } }, 201) : json({ video: video() })));
    render(<CoverPicker clientId="c1" video={video() as never} src="blob:1" onSaved={onSaved} onClose={vi.fn()} />);
    const v = screen.getByLabelText("Video") as HTMLVideoElement;
    for (const [k, x] of [["duration", 20], ["videoWidth", 2160], ["videoHeight", 3840], ["readyState", 4]] as const) Object.defineProperty(v, k, { value: x });
    fireEvent.loadedMetadata(v);
    fireEvent.change(screen.getByLabelText("Move to the picture you want"), { target: { value: "7.5" } });
    fireEvent.click(screen.getByText("Use this picture"));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(drawImage).toHaveBeenCalledWith(v, 0, 0, 1080, 1920);
    expect(sent.map((s) => [s.method, s.url])).toEqual([["POST", "/api/clients/c1/creative/images"], ["PATCH", "/api/clients/c1/creative/videos/v1"]]);
    expect(sent[1].body).toEqual({ cover_image_id: "i7" });
    vi.restoreAllMocks();
  });
  it("a video this browser cannot show is explained", () => {
    render(<CoverPicker clientId="c1" video={video() as never} src="/file/v1" onSaved={vi.fn()} onClose={vi.fn()} />);
    fireEvent.error(screen.getByLabelText("Video"));
    expect(screen.getByRole("alert").textContent).toMatch(/cannot show the video/);
    expect(screen.queryByText("Use this picture")).toBeNull();
  });
});

describe("video in an ad", () => {
  const setup = async (answers: object[]) => {
    const onReady = vi.fn();
    serve(library(), () => json(answers.length > 1 ? answers.shift() : answers[0]));
    render(<VideoPicker clientId="c1" account="act_111" locked={false} onReady={onReady} />);
    const pick = await screen.findByRole("button", { name: /Clinic tour/ });
    vi.useFakeTimers();
    const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    fireEvent.click(pick); await tick();
    return { onReady, tick };
  };
  it("sends on request, asks every few seconds, stops when ready", async () => {
    const { onReady, tick } = await setup([{ state: "none" }, { state: "processing" }, { state: "processing" }, { state: "ready" }]);
    expect(sent.map((s) => s.body.action)).toEqual(["status"]);
    fireEvent.click(screen.getByText("Send this video to Meta")); await tick();
    expect(screen.getByText(/Meta is preparing the video/)).toBeTruthy();
    expect(onReady).toHaveBeenLastCalledWith(null);
    await tick(5000); await tick(5000);
    expect(onReady).toHaveBeenLastCalledWith("v1");
    expect(sent.map((s) => s.body)).toEqual(["status", "send", "status", "status"].map((action) => ({ action, account: "act_111", video: "v1" })));
    await tick(60_000);
    expect(sent).toHaveLength(4);
  });
  it("gives up asking after five minutes and offers to check again", async () => {
    const { tick } = await setup([{ state: "processing" }]);
    await tick(400_000);
    expect(sent.length).toBeLessThanOrEqual(62);
    expect(screen.getByText("Check again")).toBeTruthy();
  });
  it("a video Meta could not use can be sent again", async () => {
    const { onReady } = await setup([{ state: "failed", message: "Meta could not use this video." }]);
    expect(screen.getByRole("alert").textContent).toMatch(/could not use/);
    expect(screen.getByText("Send it to Meta again")).toBeTruthy();
    expect(onReady).not.toHaveBeenCalledWith("v1");
  });
  it("New campaign: the ad waits for the video and is made with it instead of a picture", async () => {
    let n = 0;
    serve(library(), (u) => (u.endsWith("/launch/video") ? json({ state: "ready" }) : json({ ok: true, id: `12020000000${++n}`, step: "x" }, 201)));
    render(<LaunchView clientId="c1" isOwner />);
    const type = (l: string, value: string) => fireEvent.change(screen.getByLabelText(l), { target: { value } });
    await screen.findByLabelText("Campaign name");
    type("Campaign name", "T"); type("Daily budget", "500");
    fireEvent.click(screen.getByRole("button", { name: /create paused campaign/i }));
    await screen.findByLabelText("Ad set name"); type("Ad set name", "IN");
    fireEvent.click(screen.getByRole("button", { name: /create paused ad set/i }));
    await screen.findByLabelText("Ad name");
    type("Ad name", "Tour"); type("Page ID", "1000000000001"); type("Website URL", "https://example.com"); type("Primary text", "Come"); type("Headline", "Care");
    fireEvent.click(screen.getByLabelText("Video"));
    expect(screen.queryByLabelText("Image URL")).toBeNull();
    const make = screen.getByRole("button", { name: /create paused ad$/i }) as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: /Clinic tour/ }));
    await waitFor(() => expect(make.disabled).toBe(false));
    fireEvent.click(make);
    await screen.findByText(/Ad created \(paused\)/);
    expect(sent.at(-1)!.body).toMatchObject({ step: "ad", video: "v1" });
    expect(sent.at(-1)!.body).not.toHaveProperty("image_url");
  });
});
