/** What the Accounts page says after a visit to Google. The address holds only one of these codes, never text. */
export const NOTICES = {
  connected: "Google Ads is connected. Now choose this client's account.",
  cancelled: "Nothing was connected, because the request was cancelled on Google's page.",
  no_permission: "Google Ads permission was not given. Connect again and leave the Google Ads box ticked.",
  expired: "The sign-in took too long. Connect again.",
  address: "Google does not know this app's return address yet. The platform admin has to add it in Google Cloud.",
  keys: "Google did not accept this platform's client ID or secret. The platform admin has to check them.",
  blocked: "Your Google Workspace admin does not allow this connection. Ask them to allow it, or use another login.",
  not_owner: "Only the agency owner can connect Google Ads.",
  failed: "Google Ads could not be connected. Try again in a few minutes.",
} as const;
export type NoticeCode = keyof typeof NOTICES;
export const isNotice = (v: unknown): v is NoticeCode => typeof v === "string" && Object.hasOwn(NOTICES, v);

export function noticeFor(message: string): NoticeCode {
  if (/permission was not given/i.test(message)) return "no_permission";
  if (/has expired/i.test(message)) return "expired";
  if (/return address/i.test(message)) return "address";
  if (/client ID or secret/i.test(message)) return "keys";
  if (/admin does not allow/i.test(message)) return "blocked";
  return "failed";
}
