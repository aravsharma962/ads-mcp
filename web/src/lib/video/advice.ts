/** Plain advice from numbers the browser read. Never blocks anything. */
export type VideoFacts = { duration: number | null; width: number | null; height: number | null };

export function videoAdvice(v: VideoFacts): string[] {
  const out: string[] = [];
  if (v.width && v.height) {
    const r = v.width / v.height;
    if (r >= 0.52 && r <= 0.6) out.push("Tall 9:16 video. The best shape for Reels and Stories.");
    else if (r >= 0.76 && r <= 1.05) out.push("Good shape for Feed. For Reels and Stories a tall 9:16 video is better, because it fills the screen.");
    else if (r > 1.05) out.push("Wide video. It looks small on a phone. Use 9:16 for Reels and Stories, 4:5 or square for Feed.");
    else out.push("Unusual shape, so Meta may cut the edges or add bars. Use 9:16 for Reels and Stories, 4:5 or square for Feed.");
    if (Math.min(v.width, v.height) < 500) out.push("Low resolution. It may look blurred on newer phones.");
  }
  if (v.duration) {
    if (v.duration < 3) out.push("Very short. Meta may not accept it in every place.");
    else if (v.duration > 180) out.push("Very long for an ad. Cut a version of 15 to 30 seconds and test that first.");
    else if (v.duration > 60) out.push("Long for an ad. Many people stop watching early, so say the offer in the first 3 seconds.");
  }
  return out;
}

export function videoFacts(v: VideoFacts): string {
  const s = v.duration ? Math.max(1, Math.round(v.duration)) : 0;
  return [s ? (s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${s % 60} s`) : "", v.width && v.height ? `${v.width} x ${v.height}` : ""].filter(Boolean).join(", ");
}
