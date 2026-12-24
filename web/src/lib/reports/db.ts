type DbError = { code?: string; message?: string } | null | undefined;

export const NOT_SET_UP = "Reports are not set up in the database yet. Ask the platform admin to run migration 015_reports.sql.";

/** True when the table is not there yet (Postgres 42P01, PostgREST PGRST205). */
export const isMissingTable = (e: DbError): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");
export const isUnique = (e: DbError): boolean => !!e && (e.code === "23505" || /duplicate key/i.test(e.message ?? ""));

/** Thrown when migration 015 has not been run. Routes answer 503 with NOT_SET_UP. */
export class NotSetUpError extends Error { constructor() { super(NOT_SET_UP); this.name = "NotSetUpError"; } }

export function check(e: DbError, what: string): void {
  if (!e) return;
  if (isMissingTable(e)) throw new NotSetUpError();
  throw new Error(what);
}

/** Error to answer: 503 for a missing migration, otherwise a plain 500 with the given text. */
export const dbFailure = (e: unknown, fallback: string): { status: number; error: string } =>
  e instanceof NotSetUpError ? { status: 503, error: NOT_SET_UP } : { status: 500, error: fallback };
