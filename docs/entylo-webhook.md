# ENTYLO webhook

ENTYLO tells this app what happened to each lead. Set it up on the client's Revenue page, under Connect ENTYLO (owner only).

`POST https://<your app>/api/webhooks/entylo`

## Body
```json
{
  "dedup_key": "evt_8f3a2c_qualified",
  "lead_ref": "lead_8f3a2c",
  "meta_lead_id": "1234567890123456",
  "campaign_id": "120210000000000001",
  "adset_id": "120210000000000002",
  "ad_id": "120210000000000003",
  "event_name": "qualified",
  "event_time": "2026-12-20T10:30:00Z",
  "consent": true
}
```

| Field | Needed | Rule |
|---|---|---|
| `dedup_key` | yes | Your id for this one event. Same id on a retry. Letters, digits, `_ . : -`. Not a phone number or email |
| `lead_ref` | send it always | Your id for the person, the same on all their events. Without it a person cannot be followed from lead to sale |
| `meta_lead_id` | for instant form leads | Meta's `leadgen_id`: 15 to 17 digits, as text in quotes (as a number it loses digits). Send it on every event |
| `campaign_id`, `adset_id`, `ad_id` | send `ad_id` always | From Meta |
| `event_name` | yes | `lead`, `qualified`, `appointment` or `sale` |
| `event_time` | yes | When it happened, with a time zone (`Z` or `+05:30`) |
| `revenue`, `currency` | sale only | `4500` and `"INR"` |
| `consent` | yes | `true` only if the person agreed. If results are also sent to Meta, they must have agreed to that too |

Any other field is refused, so a name, phone number or email can never be stored by mistake.

## Signature
1. Turn the event into JSON text once and keep that exact text.
2. Take the current Unix time in seconds.
3. Join them: `<time>.<JSON text>`.
4. HMAC-SHA256 of that with the signing secret from the Revenue page, as lowercase hex.
5. Send the same text as the body with these headers:

```
content-type: application/json
x-entylo-client: <client id from the Revenue page>
x-entylo-timestamp: <time>
x-entylo-signature: sha256=<hex>
```

```js
const { createHmac } = require("node:crypto");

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
}
```

The time must be within 5 minutes of now. Sign again for every retry.

## Answers
| Code | Meaning | Retry? |
|---|---|---|
| 201 | Saved | no |
| 200 | Already had this event | no |
| 202 | No consent: not saved, and erased if we had it | no |
| 401 | Wrong signature, old time, unknown client or switched off | after fixing |
| 409 | Same event with different details. The first one is kept | no |
| 422 | A field is wrong. `fields` names it | after fixing |
| 429, 500 | Too many requests, or a problem on our side | yes, later |
| 503 | The platform has not set its signing key | later |

## When someone withdraws consent
Send the same event again with `"consent": false`. The stored event is erased. If it, or any other event with the same Meta lead id, was still waiting to go to Meta, it is cancelled for good. Send `false` for each event you had sent about that person to erase them all. What Meta already received cannot be taken back from here.

## Sending results to Meta
Off by default. It needs all of these:
1. Migration `014_lead_quality.sql`.
2. `META_WRITES_ENABLED=1` and `ENABLE_META_CAPI=1` in the web app; `ENABLE_META_WRITES=1` and `ENABLE_META_CAPI=1` in the hub.
3. The owner turns it on for the client on the Revenue page with the dataset id.

`META_WRITES_ENABLED` and `ENABLE_META_WRITES` also allow the app's other changes in Meta (after approval). There is no way to turn on lead results alone.

Meta gets the stage, its time, the Meta lead id and a fixed event id. Nothing else about the person.
Only events that arrive after the owner turned it on are queued. They go out when the owner presses Send now, or when a scheduler calls:

```
curl -fsS --max-time 120 -X POST -H "x-cron-secret: $CRON_SECRET" https://<your app>/api/cron/meta-feedback
```

Every 3 hours is enough. An event is never sent once it is 7 days old. With no clear answer from Meta it is tried up to 5 times with the same event id.
