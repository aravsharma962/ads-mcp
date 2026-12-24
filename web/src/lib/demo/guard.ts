/**
 * Demo client safety. A demo client can never reach the hub or Meta:
 *  1. the database refuses an ad account on it (migration 017), so there is nothing to call Meta with,
 *  2. code that talks to the hub for a client calls assertNotDemo(client) or handles the demo first,
 *  3. the hub client itself (lib/hub.ts) refuses any call that names a demo client, account or object.
 * demo ids are not numbers, so the hub would refuse them as Meta ids as well.
 */
export const DEMO_ACCOUNT = "act_0";
const DEMO_ID = /^demo-(campaign|adset|ad)-\d+$/;
export const NOTHING_SENT = "Demo: nothing was sent to Meta.";
export const DEMO_BLOCKED = `${NOTHING_SENT} This works on a real client with a connected ad account.`;

export class DemoBlockedError extends Error {
  constructor() {
    super(DEMO_BLOCKED);
    this.name = "DemoBlockedError";
  }
}

const known = new Set<string>();
/** Called by getOwnedClient, so the hub client can recognise demo clients by id. */
export function rememberDemo(client: { id: string; is_demo?: boolean }): void {
  if (client.is_demo === true) known.add(client.id);
}

export const isDemo = (client: { is_demo?: boolean }): boolean => client.is_demo === true;

export function assertNotDemo(client: { is_demo?: boolean }): void {
  if (isDemo(client)) throw new DemoBlockedError();
}

/** True when any value, at any depth, names a demo client, the demo account or a demo ad object. */
export function namesDemo(value: unknown): boolean {
  if (typeof value === "string") return value === DEMO_ACCOUNT || DEMO_ID.test(value) || known.has(value);
  if (Array.isArray(value)) return value.some(namesDemo);
  if (value && typeof value === "object") return Object.values(value).some(namesDemo);
  return false;
}
