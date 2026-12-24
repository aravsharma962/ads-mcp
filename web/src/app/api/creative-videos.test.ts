import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, params, req, seedDb, TA, TB, UA_MEMBER, UA_OWNER, UB_OWNER } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, files: new Map<string, Uint8Array>(), missing: false, linkError: false }));
const missing = { message: "Could not find the table", code: "PGRST205" };
const chain = (r: unknown): any => new Proxy({}, { get: (_t, k) => (k === "then" ? (f: any) => Promise.resolve(r).then(f) : () => chain(r)) });
const from = (t: string) => (state.missing && /^creative_video/.test(t) ? chain({ data: null, error: missing }) : state.db.from(t));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from,
    storage: {
      from: (bucket: string) => ({
        createSignedUploadUrl: async (p: string) => (state.linkError ? { data: null, error: { message: "secret detail" } } : { data: { signedUrl: `https://proj.supabase.co/up/${bucket}/${p}?token=UP`, token: "UP", path: p }, error: null }),
        createSignedUrl: async (p: string, secs: number) => (state.files.has(`${bucket}/${p}`) ? { data: { signedUrl: `https://proj.supabase.co/storage/v1/object/sign/${bucket}/${p}?ttl=${secs}` }, error: null } : { data: null, error: { message: "Object not found" } }),
        remove: async (ps: string[]) => { ps.forEach((p) => state.files.delete(`${bucket}/${p}`)); return { error: null }; },
      }),
    },
  }),
}));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ HubError: class extends Error {}, callTool: hub.callTool }));

import { GET as listGet, POST as startPost } from "./clients/[clientId]/creative/videos/route";
import { DELETE as removeDel, PATCH as coverPatch } from "./clients/[clientId]/creative/videos/[videoId]/route";
import { POST as finishPost } from "./clients/[clientId]/creative/videos/[videoId]/finish/route";
import { GET as fileGet } from "./clients/[clientId]/creative/videos/[videoId]/file/route";
import { POST as stepPost } from "./clients/[clientId]/launch/video/route";
import { POST as launchPost } from "./clients/[clientId]/launch/route";
import { GET as cronGet, POST as cronPost } from "./cron/videos/route";

const MP4 = (() => { const b = new Uint8Array(500); b.set([0, 0, 0, 24]); b.set(Buffer.from("ftypisom0000mp42isom", "latin1"), 4); return b; })();
const IMG = "dddddddd-0000-4000-8000-000000000001";
let db: FakeDb;
let clock = Date.parse("2026-12-20T10:00:00.000Z");
const fetchMock = vi.fn();
const START = { mime: "video/mp4", bytes: MP4.length, label: "Clinic tour", duration: 21.5, width: 1080, height: 1920 };
const start = (o: object = {}, c = CA) => startPost(req("/x", { method: "POST", body: { ...START, ...o } }), params({ clientId: c }));
const at = (id: string, c = CA) => params({ clientId: c, videoId: id });
const finish = (id: string, c = CA) => finishPost(req("/x", { method: "POST" }), at(id, c));
const remove = (id: string, c = CA) => removeDel(req("/x", { method: "DELETE" }), at(id, c));
const cover = (id: string, body: unknown = { cover_image_id: IMG }, c = CA) => coverPatch(req("/x", { method: "PATCH", body }), at(id, c));
const list = async (c = CA) => (await listGet(req("/x"), params({ clientId: c }))).json();
const step = (action: string, video: string, o: object = {}, c = CA) => stepPost(req("/x", { method: "POST", body: { action, account: "act_111", video, ...o } }), params({ clientId: c }));
const put = (id: string, b = MP4, t = TA, c = CA) => state.files.set(`creative-videos/${t}/${c}/${id}`, b);
const role = (r: string) => { db.rows("memberships").find((m) => m.user_id === UA_MEMBER)!.role = r; state.user = UA_MEMBER; };
async function ready(): Promise<string> { const { id } = await (await start()).json(); put(id); expect((await finish(id)).status).toBe(201); return id; }
const uploaded = { ok: true, data: 'Video uploaded successfully!\nID: 700000000001\nName: Clinic tour\nTitle: N/A\n\nUse this video_id "700000000001"' };
const says = (s: string, id = "700000000001") => ({ ok: true, data: `Video: Untitled (${id})\nStatus: ${s}\n${JSON.stringify({ id, status: { video_status: s } }, null, 2)}` });

beforeEach(() => {
  db = seedDb(); Object.assign(state, { db, user: UA_OWNER, files: new Map(), missing: false, linkError: false });
  db.rows("creative_images").push({ id: IMG, tenant_id: TA, client_id: CA, source: "uploaded", storage_path: `${TA}/${CA}/${IMG}`, mime: "image/jpeg", bytes: 9, created_at: "2026-12-01T00:00:00Z", deleted_at: null });
  state.files.set(`creative-images/${TA}/${CA}/${IMG}`, new Uint8Array(9));
  // Storage as it answers a request for a part of a file.
  fetchMock.mockReset().mockImplementation(async (url: string, init: RequestInit) => {
    const f = state.files.get(new URL(url).pathname.replace("/storage/v1/object/sign/", ""));
    expect(new Headers(init.headers).get("range")).toBe("bytes=0-63");
    return f ? new Response(f.slice(0, 64), { status: 206, headers: { "content-range": `bytes 0-63/${f.length}` } }) : new Response("{}", { status: 400 });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] }); clock += 86_400_000; vi.setSystemTime(clock);
  vi.stubEnv("META_WRITES_ENABLED", "1"); vi.stubEnv("CRON_SECRET", "cron-secret");
  hub.callTool.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("upload", () => {
  it("the server picks the path; the video is listed only after the stored file was checked", async () => {
    const r = await start();
    expect(r.status).toBe(201);
    const s = await r.json();
    expect(s.upload_url).toBe(`https://proj.supabase.co/up/creative-videos/${TA}/${CA}/${s.id}?token=UP`);
    expect(await list()).toMatchObject({ set_up: true, videos: [], used_bytes: MP4.length });
    expect((await finish(s.id)).status).toBe(409);          // nothing arrived yet
    put(s.id);
    const f = await finish(s.id);
    expect(f.status).toBe(201);
    expect((await f.json()).video).toMatchObject({ id: s.id, label: "Clinic tour", duration: 21.5, width: 1080, cover_url: null, file_url: `/api/clients/${CA}/creative/videos/${s.id}/file` });
    expect((await finish(s.id)).status).toBe(201);          // a second click changes nothing
    const l = await list();
    expect(l.videos).toHaveLength(1);
    expect(l.videos[0]).not.toHaveProperty("storage_path");
    expect(l.can_send).toBe(true);
  });
  it("a MOV sent as MP4 is recorded as what it is", async () => {
    const { id } = await (await start()).json();
    const mov = MP4.slice(); mov.set(Buffer.from("qt  "), 8); put(id, mov);
    expect((await (await finish(id)).json()).video.mime).toBe("video/quicktime");
  });
  it("a wrong or cut-off file is removed and never listed", async () => {
    for (const [file, status, text] of [[new Uint8Array(MP4.length).fill(60), 415, /not an MP4/], [MP4.slice(0, 200), 422, /completely/], [new Uint8Array(900).fill(0).map((_, i) => MP4[i] ?? 0), 422, /completely/]] as const) {
      const { id } = await (await start()).json();
      put(id, file);
      const r = await finish(id);
      expect(r.status).toBe(status);
      expect((await r.json()).error).toMatch(text);
      expect(state.files.has(`creative-videos/${TA}/${CA}/${id}`)).toBe(false);
      expect((await finish(id)).status).toBe(404);
    }
    expect((await list()).videos).toEqual([]);
  });
  it("storage not answering keeps the upload for a second try", async () => {
    const { id } = await (await start()).json(); put(id);
    fetchMock.mockRejectedValueOnce(new Error("token=UP"));
    const r = await finish(id);
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toMatch(/token/);
    expect((await finish(id)).status).toBe(201);
  });
  it("type, size and unknown fields are checked before anything is stored", async () => {
    expect((await start({ mime: "video/webm" })).status).toBe(400);
    expect((await start({ bytes: 0 })).status).toBe(400);
    expect((await start({ path: "x/y" })).status).toBe(400);
    expect((await start({ bytes: 50 * 1024 * 1024 + 1 })).status).toBe(413);
    expect(db.rows("creative_videos")).toEqual([]);
  });
  it("20 videos or 300 MB per client, unfinished ones count, other clients do not", async () => {
    const row = (n: number, bytes: number, o = {}) => ({ id: `eeeeeeee-0000-4000-8000-0000000000${10 + n}`, tenant_id: TA, client_id: CA, status: "uploading", storage_path: `p${n}`, bytes, created_at: new Date(clock).toISOString(), ...o });
    db.tables.creative_videos = Array.from({ length: 20 }, (_, n) => row(n, 1));
    expect((await start()).status).toBe(409);
    db.tables.creative_videos = Array.from({ length: 6 }, (_, n) => row(n, 50 * 1024 * 1024));
    const r = await start();
    expect([r.status, (await r.json()).error]).toEqual([409, expect.stringMatching(/20 videos and 300 MB/)]);
    db.tables.creative_videos = Array.from({ length: 20 }, (_, n) => row(n, 50 * 1024 * 1024, n % 2 ? { status: "removed" } : { client_id: CB, tenant_id: TB }));
    expect((await start()).status).toBe(201);
    db.hooks.creative_videos = () => ({ message: "video limit reached", code: "P0001" });       // the database had the last word
    expect((await start()).status).toBe(409);
  });
  it("roles, other agency, other site", async () => {
    expect((await start({}, CB)).status).toBe(404);
    const evil = new Request("http://localhost/x", { method: "POST", headers: { origin: "https://evil.example" }, body: JSON.stringify(START) });
    expect((await startPost(evil, params({ clientId: CA }))).status).toBe(403);
    const id = await ready();
    for (const r of ["member", "analyst"]) {
      role(r);
      expect((await start()).status).toBe(403);
      expect((await finish(id)).status).toBe(403);
      expect((await cover(id)).status).toBe(403);
      expect((await remove(id)).status).toBe(403);
      expect((await list()).videos).toHaveLength(1);
    }
    role("creative_editor"); expect((await start()).status).toBe(201);
    expect((await list()).can_send).toBe(false);
    state.user = UB_OWNER;
    for (const c of [CA, CB]) for (const f of [finish, remove]) expect((await f(id, c)).status).toBe(404);
    expect((await cover(id, undefined, CB)).status).toBe(404);
    expect((await fileGet(req("/x"), at(id, CB))).status).toBe(404);
    expect((await list(CB)).videos).toEqual([]);
    state.user = null; expect((await start()).status).toBe(401);
  });
  it("no upload link: the reserved place is given back, no detail leaks", async () => {
    state.linkError = true;
    const r = await start();
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toMatch(/secret/);
    expect(db.rows("creative_videos")).toEqual([]);
  });
  it("before the migration: says so, nothing crashes", async () => {
    state.missing = true;
    expect(await list()).toMatchObject({ set_up: false, videos: [] });
    const r = await start();
    expect([r.status, (await r.json()).error]).toEqual([409, expect.stringMatching(/019_creative_videos/)]);
    expect((await step("send", IMG)).status).toBe(409);
  });
});

describe("one video", () => {
  it("plays through a short storage link, for members only", async () => {
    const id = await ready();
    role("member");
    const r = await fileGet(req("/x"), at(id));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`https://proj.supabase.co/storage/v1/object/sign/creative-videos/${TA}/${CA}/${id}?ttl=3600`);
    expect(r.headers.get("cache-control")).toMatch(/no-store/);
    state.user = null; expect((await fileGet(req("/x"), at(id))).status).toBe(401);
  });
  it("cover: only this client's own picture; a removed picture is no cover any more", async () => {
    const id = await ready();
    expect((await (await cover(id)).json()).video.cover_url).toBe(`/api/clients/${CA}/creative/images/${IMG}/file`);
    expect((await cover(id, { cover_image_id: "x" })).status).toBe(400);
    db.rows("creative_images").push({ id: "dddddddd-0000-4000-8000-000000000002", tenant_id: TB, client_id: CB, deleted_at: null });
    expect((await cover(id, { cover_image_id: "dddddddd-0000-4000-8000-000000000002" })).status).toBe(404);
    expect((await list()).videos[0].cover_url).toMatch(IMG);
    db.rows("creative_images")[0].deleted_at = "2026-12-20";
    expect((await list()).videos[0].cover_url).toBeNull();
  });
  it("removing deletes the file and hides the video", async () => {
    const id = await ready();
    expect((await remove(id)).status).toBe(200);
    expect([...state.files.keys()].some((k) => k.includes(id))).toBe(false);
    expect((await list()).videos).toEqual([]);
    expect((await fileGet(req("/x"), at(id))).status).toBe(404);
  });
});

describe("clean-up", () => {
  const run = (secret?: string) => cronPost(new Request("http://localhost/x", { method: "POST", headers: secret ? { "x-cron-secret": secret } : {} }));
  it("deletes unfinished and removed uploads after three hours, never a finished one", async () => {
    const keep = await ready();
    const { id: open } = await (await start()).json(); put(open);
    const gone = await ready(); await remove(gone); put(gone);          // the upload link was used once more
    expect(await (await run("cron-secret")).json()).toEqual({ removed: 0 });
    vi.setSystemTime(clock + 3 * 3_600_000 + 1);
    const { id: fresh } = await (await start()).json();                 // starting an upload cleans this client too
    expect(db.rows("creative_videos").map((v) => v.id).sort()).toEqual([keep, fresh].sort());
    expect([...state.files.keys()].filter((k) => k.startsWith("creative-videos"))).toEqual([`creative-videos/${TA}/${CA}/${keep}`]);
    vi.setSystemTime(clock + 7 * 3_600_000);
    expect(await (await run("cron-secret")).json()).toEqual({ removed: 1 });
    expect(db.rows("cron_heartbeats")[0].name).toBe("videos");
  });
  it("needs the secret", async () => {
    expect((await run()).status).toBe(401);
    expect((await run("wrong")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", ""); expect((await run("")).status).toBe(404);
    expect((await cronGet()).status).toBe(405);
  });
  it("before the migration there is nothing to do", async () => { state.missing = true; expect(await (await run("cron-secret")).json()).toEqual({ removed: 0 }); });
});

describe("send to Meta", () => {
  it("sends a day-long link of our own file without waiting, then asks only for the state", async () => {
    const id = await ready();
    expect(await (await step("status", id)).json()).toEqual({ state: "none" });
    expect(hub.callTool).not.toHaveBeenCalled();
    hub.callTool.mockResolvedValueOnce(uploaded);
    expect(await (await step("send", id)).json()).toEqual({ state: "processing" });
    const [tenant, tool, args, timeout] = hub.callTool.mock.calls[0];
    expect([tenant, tool]).toEqual([TA, "meta_build"]);
    expect(args).toEqual({ external_id: "act_111", tool: "ads_upload_ad_video", arguments: { file_url: `https://proj.supabase.co/storage/v1/object/sign/creative-videos/${TA}/${CA}/${id}?ttl=86400`, name: "Clinic tour", wait_ready: false } });
    expect(timeout).toBeLessThan(60_000);
    hub.callTool.mockResolvedValueOnce(says("processing")).mockResolvedValueOnce(says("ready"));
    expect(await (await step("status", id)).json()).toEqual({ state: "processing" });
    expect(hub.callTool.mock.calls[1][2]).toEqual({ external_id: "act_111", tool: "ads_get_video_details", arguments: { video_id: "700000000001", fields: ["id", "status"] } });
    expect(await (await step("send", id)).json()).toEqual({ state: "ready" });      // sending again only asks, it does not send twice
    expect(hub.callTool.mock.calls.filter((c) => c[2].tool === "ads_upload_ad_video")).toHaveLength(1);
  });
  it("two clicks at once send it once", async () => {
    const id = await ready();
    let sent = 0;
    db.hooks.creative_video_sends = (row, rows) => (rows.some((r) => r.video_id === row.video_id && r.account === row.account) ? { message: "dup", code: "23505" } : null);
    hub.callTool.mockImplementation(async () => { sent++; return uploaded; });
    const r = await Promise.all([step("send", id), step("send", id)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(sent).toBe(1);
  });
  it("no answer: says it is not known, and a later try is allowed", async () => {
    const id = await ready();
    for (const m of ["The data service is unavailable. Try again later.", "Request timeout after 30000ms"]) {
      hub.callTool.mockRejectedValueOnce(new Error(m));
      const r = await step("send", id);
      expect([r.status, (await r.json()).error]).toEqual([503, expect.stringMatching(/may or may not have arrived/)]);
      expect(db.rows("creative_video_sends")[0].status).toBe("unknown");
    }
    hub.callTool.mockResolvedValueOnce({ data: "hm" });
    expect((await step("send", id)).status).toBe(502);
    hub.callTool.mockResolvedValueOnce(uploaded);
    expect((await step("send", id)).status).toBe(200);
    expect(db.rows("creative_video_sends")).toHaveLength(1);
  });
  it("a send cut off half way can be repeated after a while", async () => {
    const id = await ready();
    db.rows("creative_video_sends").push({ id: "s1", tenant_id: TA, client_id: CA, video_id: id, account: "act_111", meta_video_id: null, status: "sending", updated_at: new Date(clock).toISOString() });
    expect((await step("send", id)).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
    vi.setSystemTime(clock + 91_000);
    hub.callTool.mockResolvedValueOnce(uploaded);
    expect((await step("send", id)).status).toBe(200);
  });
  it("refused, failed in processing, or gone from Meta: said plainly, and it can be sent again", async () => {
    const id = await ready();
    hub.callTool.mockRejectedValueOnce(new Error("(#100) bad file EAAsecretsecret"));
    const r = await step("send", id);
    expect([r.status, (await r.json()).error]).toEqual([502, expect.stringMatching(/did not accept this video/)]);
    hub.callTool.mockResolvedValueOnce(uploaded).mockResolvedValueOnce(says("error"));
    await step("send", id);
    expect(await (await step("status", id)).json()).toMatchObject({ state: "failed", message: expect.stringMatching(/MP4/) });
    hub.callTool.mockResolvedValueOnce(uploaded).mockRejectedValueOnce(new Error("Unsupported get request. Object with ID does not exist"));
    await step("send", id);
    expect(await (await step("status", id)).json()).toMatchObject({ state: "failed", message: expect.stringMatching(/no longer has/) });
    hub.callTool.mockResolvedValueOnce(uploaded).mockResolvedValueOnce(says("ready", "700000000009"));
    await step("send", id);
    expect((await step("status", id)).status).toBe(502);          // an answer about another video is not believed
  });
  it("owner only, own client, account and video only, off without the switch, never for a demo", async () => {
    const id = await ready();
    for (const r of ["manager", "creative_editor", "member"]) { role(r); expect((await step("send", id)).status).toBe(403); }
    state.user = UB_OWNER;
    expect((await step("send", id)).status).toBe(404);
    expect((await step("send", id, { account: "act_999777" }, CB)).status).toBe(404);
    state.user = UA_OWNER;
    expect((await step("send", id, { account: "act_999777" })).status).toBe(404);
    expect((await step("send", IMG)).status).toBe(404);
    expect((await step("send", id, { file_url: "https://x.in/a.mp4" })).status).toBe(400);
    vi.stubEnv("META_WRITES_ENABLED", ""); expect((await step("send", id)).status).toBe(409); vi.stubEnv("META_WRITES_ENABLED", "1");
    db.rows("clients").find((c) => c.id === CA)!.is_demo = true;
    const r = await step("send", id);
    expect([r.status, (await r.json()).error]).toEqual([409, expect.stringMatching(/^Demo: nothing was sent/)]);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("video ad", () => {
  const AD = { step: "ad", account: "act_111", ad_set_id: "120200000002", name: "Tour", page_id: "1000000000001", message: "Come and see", headline: "Dental care" };
  const WEB = { link_url: "https://example.com", call_to_action_type: "LEARN_MORE" };
  const launch = (o: object) => launchPost(req("/x", { method: "POST", body: { ...AD, ...o } }), params({ clientId: CA }));
  const sent = async (id: string) => { hub.callTool.mockResolvedValueOnce(uploaded).mockResolvedValueOnce(says("ready")); await step("send", id); await step("status", id); hub.callTool.mockClear(); };
  const made = () => hub.callTool.mockResolvedValueOnce({ data: "Creative created successfully!\nID: 555000111\nName: Tour" }).mockResolvedValueOnce({ data: "Ad created successfully!\nID: 777000222\nName: Tour" });
  it("uses Meta's id from our records and the chosen cover, for every destination, paused", async () => {
    const id = await ready(); await cover(id); await sent(id);
    const base = { name: "Tour", page_id: AD.page_id, message: AD.message, headline: AD.headline, video_id: "700000000001", image_url: `https://proj.supabase.co/storage/v1/object/sign/creative-images/${TA}/${CA}/${IMG}?ttl=86400` };
    for (const [o, want] of [
      [WEB, WEB],
      [{ destination: "form", lead_form_id: "998877665544", call_to_action_type: "SIGN_UP" }, { destination: { type: "lead_form", lead_form_id: "998877665544" }, call_to_action_type: "SIGN_UP" }],
      [{ destination: "whatsapp" }, { destination: { type: "whatsapp" }, call_to_action_type: "WHATSAPP_MESSAGE" }],
    ] as const) {
      hub.callTool.mockClear(); made();
      expect((await launch({ video: id, ...o })).status).toBe(201);
      expect(hub.callTool.mock.calls[0][2].arguments).toEqual({ ...base, ...want });
      expect(hub.callTool.mock.calls[1][2]).toMatchObject({ tool: "ads_create_ad", arguments: { status: "PAUSED", creative_id: "555000111" } });
    }
  });
  it("without a cover Meta picks the frame", async () => {
    const id = await ready(); await sent(id); made();
    expect((await launch({ video: id, ...WEB })).status).toBe(201);
    expect(hub.callTool.mock.calls[0][2].arguments).not.toHaveProperty("image_url");
  });
  it("not before Meta is ready, not with a picture as well, not a stranger's or removed video", async () => {
    const id = await ready();
    expect((await launch({ video: id, ...WEB })).status).toBe(409);
    hub.callTool.mockResolvedValueOnce(uploaded); await step("send", id); hub.callTool.mockClear();
    expect((await launch({ video: id, ...WEB })).status).toBe(409);
    expect((await launch({ video: id, image_url: "https://x.in/a.jpg", ...WEB })).status).toBe(400);
    expect((await launch({ ...WEB })).status).toBe(400);
    expect((await launch({ video: "700000000001", ...WEB })).status).toBe(400);
    db.rows("creative_videos")[0].tenant_id = TB;
    expect((await launch({ video: id, ...WEB })).status).toBe(404);
    db.rows("creative_videos")[0].tenant_id = TA; db.rows("creative_video_sends")[0].status = "ready";
    await remove(id);
    expect((await launch({ video: id, ...WEB })).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("demo client", () => {
  it("shows made-up examples until there is a real video; uploading works, sending is not offered", async () => {
    db.rows("clients").find((c) => c.id === CA)!.is_demo = true;
    const l = await list();
    expect(l.can_send).toBe(false);
    expect(l.videos.length).toBeGreaterThan(0);
    expect(l.videos.every((v: any) => v.example && v.file_url === null)).toBe(true);
    const id = await ready();
    expect((await list()).videos.map((v: any) => v.id)).toEqual([id]);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});
