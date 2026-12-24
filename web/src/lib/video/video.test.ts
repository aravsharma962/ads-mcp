import { describe, expect, it } from "vitest";
import { videoIdInText, videoStatusInText } from "@/lib/launch/id-in-text";
import { videoAdvice, videoFacts } from "./advice";
import { sniffVideo } from "./bytes";

const box = (major: string, ...more: string[]) => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(16 + more.length * 4, 0); b.write("ftyp" + major, 4, "latin1"); more.forEach((m, i) => b.write(m, 16 + i * 4, "latin1"));
  return new Uint8Array(b);
};

describe("sniffVideo", () => {
  it("knows MP4 and MOV by the first box", () => {
    expect(sniffVideo(box("isom", "mp42"))).toBe("video/mp4");
    expect(sniffVideo(box("XAVC", "mp42"))).toBe("video/mp4");
    expect(sniffVideo(box("qt  "))).toBe("video/quicktime");
  });
  it("refuses photos, sound, other files and too few bytes", () => {
    for (const bad of [box("heic", "isom"), box("avif", "mp42"), box("M4A ", "isom"), box("zzzz"), new Uint8Array(64), box("isom").slice(0, 12), new Uint8Array(Buffer.from("<html>ftypisom</html>".padEnd(64)))]) expect(sniffVideo(bad)).toBeNull();
    const huge = box("isom"); huge[0] = 0xff;
    expect(sniffVideo(huge)).toBeNull();
  });
});

describe("advice", () => {
  const v = (width: number | null, height: number | null, duration: number | null = 20) => videoAdvice({ width, height, duration }).join(" ");
  it("goes by shape and length and never guesses", () => {
    expect(v(1080, 1920)).toMatch(/best shape for Reels/);
    expect(v(1080, 1350)).toMatch(/Good shape for Feed/);
    expect(v(1080, 1080)).toMatch(/Good shape for Feed/);
    expect(v(1920, 1080)).toMatch(/Wide video/);
    expect(v(360, 640)).toMatch(/Low resolution/);
    expect(v(1080, 1920, 75)).toMatch(/first 3 seconds/);
    expect(v(1080, 1920, 400)).toMatch(/Very long/);
    expect(v(null, null, null)).toBe("");
  });
  it("facts read like a person wrote them", () => {
    expect(videoFacts({ duration: 95.2, width: 1920, height: 1080 })).toBe("1 min 35 s, 1920 x 1080");
    expect(videoFacts({ duration: 22.4, width: null, height: null })).toBe("22 seconds");
  });
});

describe("answers of the builder", () => {
  it("the id is read from the second line only", () => {
    expect(videoIdInText('Video uploaded successfully!\nID: 700000000001\nName: x\nTitle: N/A\n\nUse this video_id "700000000001"')).toBe("700000000001");
    for (const bad of ["Upload failed\nID: 700000000001", "Video uploaded successfully!\nName: a\nID: 700000000001", "Video uploaded successfully!\nID: 12x", { id: "700000000001" }, null]) expect(videoIdInText(bad)).toBeNull();
  });
  it("the state is read only for the id that was asked", () => {
    const say = (o: unknown) => `Video: Untitled (7)\nStatus: ready\n${JSON.stringify(o, null, 2)}`;
    expect(videoStatusInText(say({ id: "700000000001", status: { video_status: "ready", processing_phase: { status: "complete" } } }), "700000000001")).toBe("ready");
    expect(videoStatusInText(say({ id: "700000000002", status: { video_status: "ready" } }), "700000000001")).toBeNull();
    for (const bad of [say({ id: "700000000001" }), "Status: ready", "{\nbroken", undefined]) expect(videoStatusInText(bad, "700000000001")).toBeNull();
  });
});
