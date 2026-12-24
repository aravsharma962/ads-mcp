/**
 * The builder answers in plain text: "Campaign created successfully!\nID: 123\nName: ...".
 * Only the "ID:" line straight after a success line counts, so a name that contains "ID: 999" can never be read as the id.
 */
export function idInText(text: string): string | null {
  const t = text.trim();
  if (/^\d{5,30}$/.test(t)) return t;
  return /^[^\n]*\bcreated\b[^\n]*\r?\nID: (\d{5,30})(?=\r?\n|$)/i.exec(t)?.[1] ?? null;
}
