/** Ad texts pasted from a spreadsheet. Safe to import in the browser. */
import { textProblem, type BulkText } from "./plan";

export const MAX_PASTE = 20_000;
export type SheetResult = { texts: BulkText[]; errors: string[] };

const COLUMN: Record<string, keyof BulkText> = {
  text: "message", "primary text": "message", "main text": "message", message: "message", headline: "headline", title: "headline", description: "description",
};
const HEADER_HELP = "The first row must name the columns: text, headline and, if you use it, description.";

/** Rows of cells. A cell in double quotes may hold the separator, line breaks and doubled quotes, as spreadsheets write them. */
export function splitCells(input: string, sep: "\t" | ","): string[][] {
  const s = input.replace(/\r\n?/g, "\n");
  const quoted = /"((?:[^"]|"")*)"[ ]*(?=[\t,\n]|$)/y;
  const rows: string[][] = [];
  let row: string[] = [], i = 0;
  for (;;) {
    let cell: string | null = null;
    if (s[i] === '"') {
      quoted.lastIndex = i;
      const m = quoted.exec(s);
      const next = m ? s[i + m[0].length] : undefined;
      if (m && (next === undefined || next === sep || next === "\n")) { cell = m[1].replace(/""/g, '"'); i += m[0].length; }
    }
    if (cell === null) {                                  // plain cell, or a quote that is just part of the text
      let j = i;
      while (j < s.length && s[j] !== sep && s[j] !== "\n") j++;
      cell = s.slice(i, j); i = j;
    }
    row.push(cell.trim());
    if (i >= s.length) { rows.push(row); return rows; }
    if (s[i] === "\n") { rows.push(row); row = []; }
    i++;
  }
}

/** Good rows come back as texts, every bad row with its own reason. `room` is how many more texts fit. */
export function readSheet(input: string, room: number): SheetResult {
  if (!input.trim()) return { texts: [], errors: ["Paste the rows first."] };
  if (input.length > MAX_PASTE) return { texts: [], errors: ["That is too much text at once. Paste only the rows you need."] };
  const body = input.replace(/^\uFEFF/, "").replace(/^\s*\n/, "");
  const sep = body.split("\n", 1)[0].includes("\t") ? "\t" : ",";
  const [head, ...rows] = splitCells(body, sep);
  const cols = head.map((h) => COLUMN[h.toLowerCase()] ?? null);
  const unknown = head.filter((h, i) => h && !cols[i]);
  if (!cols.includes("message") || !cols.includes("headline")) return { texts: [], errors: [HEADER_HELP] };
  if (unknown.length) return { texts: [], errors: [`The column "${unknown[0].slice(0, 40)}" is not known. ${HEADER_HELP}`] };
  if (new Set(cols.filter(Boolean)).size !== cols.filter(Boolean).length) return { texts: [], errors: [`A column is there twice. ${HEADER_HELP}`] };

  const texts: BulkText[] = [], errors: string[] = [];
  rows.forEach((cells, n) => {
    if (cells.every((c) => !c)) return;
    const at = `Row ${n + 2}`;
    if (cells.length > head.length && cells.slice(head.length).some(Boolean)) {
      errors.push(`${at} has ${cells.length} columns, the first row has ${head.length}.${sep === "," ? " Put a text that contains a comma in double quotes, or copy the cells straight from the spreadsheet." : ""}`);
      return;
    }
    const t: BulkText = { message: "", headline: "", description: "" };
    cols.forEach((c, i) => { if (c) t[c] = cells[i] ?? ""; });
    const p = textProblem(t);
    if (p) errors.push(`${at}: ${p}`);
    else if (texts.length >= room) errors.push(`${at} was left out: a run can have at most 5 texts.`);
    else texts.push(t);
  });
  if (!texts.length && !errors.length) errors.push("There are no rows under the column names.");
  return { texts, errors };
}
