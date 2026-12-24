import type { ItemRow } from "./store";

type Node = Pick<ItemRow, "id" | "kind" | "picture_no" | "text_no" | "status" | "meta_id">;

/** What has to exist in Meta before this step can be sent. */
export function needs<T extends Node>(items: T[], i: T): (T | undefined)[] {
  const one = (kind: Node["kind"], p?: number | null, t?: number | null) => items.find((x) => x.kind === kind && (p === undefined || x.picture_no === p) && (t === undefined || x.text_no === t));
  if (i.kind === "campaign") return [items.find((x) => x.kind === "image" && x.status === "done")];   // no picture, no campaign
  if (i.kind === "adset") return [one("campaign")];
  if (i.kind === "creative") return [one("adset"), one("image", i.picture_no)];
  if (i.kind === "ad") return [one("adset"), one("creative", i.picture_no, i.text_no)];
  return [];
}

/** The next step that can be sent, in order, or null. `items` must be sorted by position. */
export function nextItem<T extends Node>(items: T[]): T | null {
  return items.find((i) => i.status === "pending" && needs(items, i).every((n) => n?.status === "done")) ?? null;
}
