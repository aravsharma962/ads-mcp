import { isMissingTable } from "@/lib/reports/db";

type DbError = { code?: string; message?: string } | null | undefined;
export const NOT_SET_UP = "Alerts and the client overview need a database update first. Ask the platform admin to run migration 020_overview_alerts.sql.";

/** Thrown when migration 020 has not been run. Routes answer 503 with NOT_SET_UP. */
export class NotSetUpError extends Error { constructor() { super(NOT_SET_UP); this.name = "NotSetUpError"; } }

export function check(e: DbError, what: string): void {
  if (!e) return;
  if (isMissingTable(e)) throw new NotSetUpError();
  throw new Error(what);
}
export const dbFailure = (e: unknown, fallback: string): { status: number; error: string } =>
  e instanceof NotSetUpError ? { status: 503, error: NOT_SET_UP } : { status: 500, error: fallback };
