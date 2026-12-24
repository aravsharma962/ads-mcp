/**
 * The builder answers in plain text: "Campaign created successfully!\nID: 123\nName: ...".
 * Only the "ID:" line straight after a success line counts, so a name that contains "ID: 999" can never be read as the id.
 */
export function idInText(text: string): string | null {
  const t = text.trim();
  if (/^\d{5,30}$/.test(t)) return t;
  return /^[^\n]*\bcreated\b[^\n]*\r?\nID: (\d{5,30})(?=\r?\n|$)/i.exec(t)?.[1] ?? null;
}

/** "Video uploaded successfully!\nID: 123\nName: ...": the id is always on the second line, before any text we sent. */
export function videoIdInText(data: unknown): string | null {
  return typeof data === "string" ? /^Video uploaded successfully!\r?\nID: (\d{5,30})(?=\r?\n|$)/.exec(data.trim())?.[1] ?? null : null;
}

/** The processing state from the video look-up: a short summary, then the same object as indented JSON. Only "id" and "status" are ever asked for. */
export function videoStatusInText(data: unknown, id: string): string | null {
  if (typeof data !== "string") return null;
  const lines = data.split(/\r?\n/), from = lines.lastIndexOf("{");
  if (from < 0) return null;
  try {
    const o = JSON.parse(lines.slice(from).join("\n")) as { id?: unknown; status?: { video_status?: unknown } };
    return String(o.id) === id && typeof o.status?.video_status === "string" ? o.status.video_status.toLowerCase() : null;
  } catch { return null; }
}

/**
 * Search and list tools answer with a readable summary and then the same rows as indented JSON:
 * "2 location(s) for "x":\n\n• ...\n[\n  {...}\n]", sometimes with a closing "--- End ..." line.
 * Rows are indented and names cannot hold a raw line break, so the last line that is only "[" always opens the real list.
 */
export function listInText(data: unknown): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (typeof data !== "string") return null;
  const lines = data.split(/\r?\n/);
  let from = lines.length - 1;
  while (from >= 0 && lines[from] !== "[" && lines[from] !== "[]") from--;
  if (from < 0) return null;
  if (lines[from] === "[]") return [];
  const to = lines.indexOf("]", from);
  if (to < 0) return null;
  try {
    const rows: unknown = JSON.parse(lines.slice(from, to + 1).join("\n"));
    return Array.isArray(rows) ? rows : null;
  } catch { return null; }
}
