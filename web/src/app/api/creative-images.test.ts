import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, files: new Map<string, Uint8Array>(), missing: false, uploadError: null as any, rpc: null as any }));
const missing = { message: "Could not find the table", code: "PGRST205" };
const chain = (r: unknown): any => new Proxy({}, { get: (_t, k) => (k === "then" ? (f: any) => Promise.resolve(r).then(f) : () => chain(r)) });
const from = (t: string) => (state.missing && /^creative_/.test(t) ? chain({ data: null, error: missing }) : state.db.from(t));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from, rpc: (...a: unknown[]) => state.rpc(...a),
    storage: {
      from: (bucket: string) => ({
        upload: async (p: string, b: Uint8Array) => { if (state.uploadError) return { error: state.uploadError }; state.files.set(`${bucket}:${p}`, b); return { error: null }; },
        remove: async (ps: string[]) => { ps.forEach((p) => state.files.delete(`${bucket}:${p}`)); return { error: null }; },
        download: async (p: string) => { const b = state.files.get(`${bucket}:${p}`); return b ? { data: new Blob([b as BlobPart]), error: null } : { data: null, error: { message: "not found" } }; },
        createSignedUrl: async (p: string, secs: number) => ({ data: { signedUrl: `https://files.example/sign/${bucket}/${p}?ttl=${secs}` }, error: null }),
      }),
    },
  }),
}));
const gen = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/creative/image-provider", async (orig) => ({ ...(await orig<typeof import("@/lib/creative/image-provider")>()), generateImage: gen.run }));

import { GET as listGet, POST as uploadPost } from "./clients/[clientId]/creative/images/route";
import { POST as genPost } from "./clients/[clientId]/creative/images/generate/route";
import { DELETE as del } from "./clients/[clientId]/creative/images/[imageId]/route";
import { GET as fileGet } from "./clients/[clientId]/creative/images/[imageId]/file/route";
import { POST as linkPost } from "./clients/[clientId]/creative/images/[imageId]/link/route";
import { ImageRefusedError } from "@/lib/creative/image-provider";
import { safeHttpsUrl } from "@/lib/launch/launch";

// A real 1 x 1 picture: a file with only a header is refused.
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
let db: FakeDb;
let clock = Date.parse("2026-12-12T10:00:00.000Z");
const list = (c = CA) => listGet(req("/x"), params({ clientId: c }));
const upload = (body: BodyInit, o: { c?: string; q?: string; origin?: string } = {}) =>
  uploadPost(new Request(`http://localhost/x${o.q ?? ""}`, { method: "POST", headers: { origin: o.origin ?? "http://localhost", "content-type": "image/png" }, body }), params({ clientId: o.c ?? CA }));
const make = (body: unknown = { prompt: "A bright shop front at dusk" }, c = CA) => genPost(req("/x", { method: "POST", body }), params({ clientId: c }));
const at = (id: string, c = CA) => params({ clientId: c, imageId: id });
const role = (r: string) => { db.rows("memberships").find((m) => m.user_id === UA_MEMBER)!.role = r; state.user = UA_MEMBER; };
async function saved(): Promise<string> { return (await (await upload(PNG)).json()).image.id; }

beforeEach(() => {
  db = seedDb(); Object.assign(state, { db, user: UA_OWNER, files: new Map(), missing: false, uploadError: null });
  let used = 0;
  state.rpc = vi.fn(async (name: string, a: any) => {
    if (name === "release_creative_image") { used--; return { data: null, error: null }; }
    return used < a.p_cap ? (used++, { data: "2026-12-01", error: null }) : { data: null, error: null };
  });
  gen.run.mockReset().mockResolvedValue(PNG);
  vi.useFakeTimers({ toFake: ["Date"] }); clock += 600_000; vi.setSystemTime(clock);
  vi.stubEnv("IMAGE_GENERATION_ENABLED", "1"); vi.stubEnv("OPENAI_API_KEY", "k"); vi.stubEnv("AI_MONTHLY_IMAGE_CAP", "2");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("upload", () => {
  it("stores under tenant/client/id in the private bucket and lists it", async () => {
    const r = await upload(PNG);
    expect(r.status).toBe(201);
    const { image } = await r.json();
    expect([...state.files.keys()]).toEqual([`creative-images:${TA}/${CA}/${image.id}`]);
    expect(image).toMatchObject({ source: "uploaded", mime: "image/png", bytes: PNG.length, file_url: `/api/clients/${CA}/creative/images/${image.id}/file` });
    expect(image).not.toHaveProperty("storage_path");
    role("member");
    const l = await (await list()).json();
    expect(l.images.map((i: any) => i.id)).toEqual([image.id]);
    expect(l).toMatchObject({ set_up: true, can_link: false, generation: { on: true, cap: 2 } });
  });
  it("goes by the first bytes, not the header: scripts, SVG and GIF are refused", async () => {
    for (const bad of ["<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", "<html>hello hello hello</html>", "GIF89a.................", ""]) expect((await upload(bad)).status).toBe(415);
    expect(state.files.size).toBe(0);
  });
  it("refuses a picture that is only a header or was cut off, and says so", async () => {
    for (const bad of [new Uint8Array([...PNG.slice(0, 8), ...new Array(24).fill(1)]), PNG.slice(0, 33), PNG.slice(0, PNG.length - 12)]) {
      const r = await upload(bad);
      expect(r.status).toBe(415);
      expect((await r.json()).error).toMatch(/damaged/);
    }
    expect(state.files.size).toBe(0);
  });
  it("refuses more than 5 MB, also when no size is announced", async () => {
    const big = new Uint8Array(5 * 1024 * 1024 + 1); big.set(PNG);
    expect((await upload(big)).status).toBe(413);
    const stream = new ReadableStream({ start(c) { c.enqueue(big); c.close(); } });
    const r = await uploadPost(new Request("http://localhost/x", { method: "POST", headers: { origin: "http://localhost" }, body: stream, duplex: "half" } as RequestInit), params({ clientId: CA }));
    expect(r.status).toBe(413);
    expect(state.files.size).toBe(0);
  });
  it("roles, other agency, other site, unknown type", async () => {
    expect((await upload(PNG, { origin: "https://evil.example" })).status).toBe(403);
    expect((await upload(PNG, { c: CB })).status).toBe(404);
    expect((await upload(PNG, { q: "?source=generated" })).status).toBe(400);
    role("member"); expect((await upload(PNG)).status).toBe(403);
    role("analyst"); expect((await upload(PNG)).status).toBe(403);
    role("creative_editor"); expect((await upload(PNG, { q: "?source=composed" })).status).toBe(201);
    role("manager"); expect((await upload(PNG)).status).toBe(201);
  });
  it("a file whose record could not be saved is removed again", async () => {
    db.hooks.creative_images = () => ({ message: "secret detail" });
    const r = await upload(PNG);
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).not.toMatch(/secret/);
    expect(state.files.size).toBe(0);
  });
  it("before the migration: the list says not set up, saving explains it", async () => {
    state.missing = true;
    expect(await (await list()).json()).toMatchObject({ set_up: false, images: [] });
    const r = await upload(PNG);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/016_creative_images/);
    expect((await make()).status).toBe(409);
    expect(gen.run).not.toHaveBeenCalled();
  });
});

describe("generate", () => {
  it("saves a picture and passes tenant and cap to the database", async () => {
    const r = await make();
    expect(r.status).toBe(201);
    expect((await r.json()).image).toMatchObject({ source: "generated", prompt: "A bright shop front at dusk" });
    expect(state.rpc).toHaveBeenCalledWith("reserve_creative_image", { p_tenant: TA, p_cap: 2 });
    expect(gen.run.mock.calls[0][0]).toMatch(/No text, letters/);
  });
  it("stops at the monthly cap without calling the paid service", async () => {
    await make(); await make();
    const r = await make();
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatch(/2 AI images/);
    expect(gen.run).toHaveBeenCalledTimes(2);
  });
  it("off without the switch, and nothing is counted", async () => {
    vi.stubEnv("IMAGE_GENERATION_ENABLED", "");
    const r = await make();
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/switched off/);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("a forbidden description is explained and never sent or counted", async () => {
    const r = await make({ prompt: "A famous actor next to a doctor, before and after" });
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatch(/before and after.*medical person.*famous person/);
    expect(gen.run).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("gives the allowance back when the service refused, keeps it counted when the outcome is unknown", async () => {
    gen.run.mockRejectedValueOnce(new ImageRefusedError("Refused, change it."));
    const r = await make();
    expect([r.status, (await r.json()).error]).toEqual([502, "Refused, change it."]);
    expect(state.rpc).toHaveBeenLastCalledWith("release_creative_image", { p_tenant: TA, p_month: "2026-12-01" });
    gen.run.mockRejectedValueOnce(new Error("socket sk-secret"));
    const u = await make();
    expect(JSON.stringify(await u.json())).not.toMatch(/sk-secret/);
    expect(state.rpc.mock.calls.filter((c: any) => c[0] === "release_creative_image")).toHaveLength(1);
  });
  it("roles, other agency, bad input, and a non-picture answer", async () => {
    expect((await make(undefined, CB)).status).toBe(404);
    expect((await make({ prompt: "short" })).status).toBe(400);
    gen.run.mockResolvedValueOnce(new TextEncoder().encode("<html>error page error page</html>"));
    expect((await make()).status).toBe(502);
    expect(state.files.size).toBe(0);
    role("member"); expect((await make()).status).toBe(403);
    role("creative_editor"); expect((await make()).status).toBe(201);
  });
});

describe("one image", () => {
  it("is served to the agency only, with safe headers", async () => {
    const id = await saved();
    role("member");
    const r = await fileGet(req("/x"), at(id));
    expect(r.status).toBe(200);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toMatch(/private/);
    state.user = UB_OWNER;
    expect((await fileGet(req("/x"), at(id))).status).toBe(404);
    expect((await fileGet(req("/x"), at(id, CB))).status).toBe(404);
    state.user = null;
    expect((await fileGet(req("/x"), at(id))).status).toBe(401);
  });
  it("link for Meta: owner only, one day, usable in New campaign", async () => {
    const id = await saved();
    const r = await linkPost(req("/x", { method: "POST" }), at(id));
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.url).toBe(`https://files.example/sign/creative-images/${TA}/${CA}/${id}?ttl=86400`);
    expect(safeHttpsUrl(b.url)).toBe(true);
    expect(Date.parse(b.expires_at) - clock).toBe(86_400_000);
    for (const x of ["manager", "creative_editor", "member"]) { role(x); expect((await linkPost(req("/x", { method: "POST" }), at(id))).status).toBe(403); }
    state.user = UB_OWNER;
    expect((await linkPost(req("/x", { method: "POST" }), at(id))).status).toBe(404);
    expect((await linkPost(req("/x", { method: "POST" }), at(id, CB))).status).toBe(404);
  });
  it("removing deletes the file and hides the image; others cannot", async () => {
    const id = await saved();
    const rm = (c = CA) => del(req("/x", { method: "DELETE" }), at(id, c));
    role("member"); expect((await rm()).status).toBe(403);
    state.user = UB_OWNER; expect((await rm(CB)).status).toBe(404);
    state.user = UA_OWNER; expect((await rm()).status).toBe(200);
    expect(state.files.size).toBe(0);
    expect((await fileGet(req("/x"), at(id))).status).toBe(404);
    expect((await rm()).status).toBe(404);
    expect((await (await list()).json()).images).toEqual([]);
  });
  it("another agency's row never shows up", async () => {
    db.rows("creative_images").push({ id: "11111111-aaaa-4aaa-8aaa-111111111111", tenant_id: TB, client_id: CB, storage_path: "x", created_at: "2026-12-01", deleted_at: null });
    expect((await (await list()).json()).images).toEqual([]);
  });
});
