/** Shown in the setup panel and repeated in docs/entylo-webhook.md. A test checks that our own webhook accepts both. */
export const EXAMPLE_BODY = JSON.stringify({
  dedup_key: "evt_8f3a2c_qualified",
  lead_ref: "lead_8f3a2c",
  meta_lead_id: "1234567890123456",
  campaign_id: "120210000000000001",
  adset_id: "120210000000000002",
  ad_id: "120210000000000003",
  event_name: "qualified",
  event_time: "2026-12-20T10:30:00Z",
  consent: true,
}, null, 2);

export const SIGNING_CODE = `const { createHmac } = require("node:crypto");

async function sendEvent(url, clientId, secret, event) {
  const body = JSON.stringify(event);
  const time = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", secret).update(time + "." + body).digest("hex");
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-entylo-client": clientId,
      "x-entylo-timestamp": time,
      "x-entylo-signature": signature,
    },
    body,
  });
}`;
