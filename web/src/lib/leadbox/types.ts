/** Lead inbox: shared types and words. Safe to import in the browser. */
export const INBOX_STATUSES = ["new", "called", "interested", "visit_booked", "won", "not_useful"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];
export const STATUS_LABEL: Record<InboxStatus, string> = {
  new: "New", called: "Called", interested: "Interested", visit_booked: "Visit booked", won: "Won", not_useful: "Not useful",
};
export const KEEP_DAYS = { min: 30, max: 365, default: 180 } as const;
export const NOTE_MAX = 500;
export const CSV_MAX_ROWS = 5000;

export type Answer = { question: string; answer: string };
export type Contact = { name: string | null; phone: string | null; email: string | null; answers: Answer[] };

export type InboxRow = {
  id: string; created_time: string; form: string; ad: string | null; status: InboxStatus; sale_amount: number | null;
  /** How many other leads of this client have the same phone number. */
  same_number: number;
  has_note: boolean;
  /** The viewer's role may not see contact details; they are not in this answer at all. */
  hidden: boolean;
  /** Saved with another key, so it cannot be opened. */
  unreadable: boolean;
  contact: (Contact & { /** Digits with country code for call and WhatsApp links, or null. */ dial: string | null }) | null;
  note: string | null;
};

/** Why a form could not be read last time. Fixed words only: nothing Meta says is stored. */
export const FORM_PROBLEMS = ["permission", "forbidden", "not_found", "busy", "off", "no_account", "failed"] as const;
export type FormProblem = (typeof FORM_PROBLEMS)[number];
export type FollowedForm = {
  id: string; form_id: string; form_name: string; page_id: string; page_name: string | null; external_id: string;
  last_sync_at: string | null; problem: FormProblem | null;
};

/** Can marks be added to the cost numbers? "entylo_no_id": ENTYLO reports without Meta's lead id, so people could be counted twice. */
export type ResultsMode = "on" | "entylo_no_id" | "off";
export type InboxState = "ready" | "no_table" | "no_key" | "bad_key";
export type InboxResponse = {
  state: InboxState; demo: boolean; can_edit: boolean; is_owner: boolean;
  currency: string; timezone: string;
  accounts: string[]; forms: FollowedForm[];
  settings: { keep_days: number; share_with_meta: boolean };
  results: ResultsMode;
  counts: Record<InboxStatus, number>;
  rows: InboxRow[]; /** Where the next page starts, or null at the end. */ next: number | null;
  /** A followed form has not been read for a while. */
  due: boolean;
};
export type SaveResponse = {
  status: InboxStatus; sale_amount: number | null;
  /** Did the cost numbers follow? later: the job will finish it. no: see ResultsMode. */
  counted: "yes" | "later" | "no";
  /** Meta had already been told about a result that is now taken back. */
  told_meta: boolean;
  demo?: boolean;
};
export type SyncResponse = { added: number; more: boolean };
export type PageItem = { id: string; name: string };
export type FormItem = { id: string; name: string; active: boolean; leads: number | null };
