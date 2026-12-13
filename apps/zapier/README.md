# Minds for Zapier

Use Minds Studies in automation workflows while keeping a human review step before any research runs.

The integration uses the canonical Minds Study API (`/api/v1/studies`). The legacy `/api/v1/panels` routes are deprecated aliases and are not used.

| Type | Key | What it does |
| --- | --- | --- |
| Trigger | `new_study` | Fires when a new Study appears in the Minds account. |
| Trigger (hidden) | `audience_list` | Feeds the Audience dropdown of Create Study. |
| Trigger (hidden) | `automation_list` | Feeds the Automation dropdowns with automations whose trigger is external. |
| Action | `create_study` | Creates a Study and optionally attaches existing Audiences. |
| Action | `run_automation` | Starts one run of a confirmed automation with an external trigger, on an optional item. |
| Action | `preview_research_plan` | Drafts a reviewable research plan. Nothing runs until someone confirms it in Minds. |
| Search | `find_study` | Finds a Study by ID or exact name. Also offered as Find or Create Study. |
| Search | `get_research_results` | Returns only the exact saved draft’s completed durable run, artifacts and calculations; unfinished or partial runs find nothing. |
| Search | `find_automation_run` | Finds an automation run by ID in its run history (status, skip reason, errors). |
| Search | `get_study_summary` | Returns the saved aggregate summary; finds nothing until one exists. |

Preview Research Plan returns both the saved draft ID and its review URL. Map the same Study and draft IDs into Get Completed Research Results after a person opens that URL and explicitly confirms the reviewed revision in Minds. The aggregate-summary search is a separate operation and does not establish completion of the imported source event.

Private version 1.3.0 requires a stable Preview Request Identifier mapped from the source event. Pending plan preparation reuses that identifier and accepted operation, with bounded observation and safe Zapier retries. A new intended plan needs a new identifier.

Version 1.3.0 is uploaded privately to the existing app 246865. Native cloud checks passed saved-plan replay, pending deferral and exclusion of unconfirmed results. Full Zap editor acceptance still needs the provider's human sign-in check. Marketplace publication requires three genuine users with live Zaps and provider review; see [the current receipts](../creative-marketplaces/LAUNCH.md).

The integration deliberately does not expose Study deletion or ad-hoc study execution. A user reviews and confirms consequential research work in Minds. Run Automation only fires an automation a person has already confirmed in Minds, within the daily run and monthly response limits confirmed there.

## Run Automation

An automation whose trigger is **External** gets a signing secret, shown once in Minds when it is activated or the secret is rotated. Run Automation sends `POST https://getminds.ai/api/webhooks/automations/{automationId}` with:

- `Idempotency-Key`: the mapped source-event ID (hashed to `zapier-<sha256>` when it is not printable ASCII or longer than 200 characters). The same key returns the same run, so Zapier retries and replays never start a second run. Without a mapped key every execution starts its own run (`zapier-<random UUID>`): Zapier gives an action no stable event ID, and a key derived from the item would return the first run forever.
- `X-Minds-Timestamp`: Unix seconds. Minds refuses signatures more than 5 minutes off.
- `X-Minds-Signature`: `v1=` + hex HMAC-SHA256 of `"<timestamp>.<Idempotency-Key>.<raw body>"` with the signing secret.
- Body `{}` or `{ "item": { "kind": "url" | "text" | "file", ... } }`.

The API key is not sent to the trigger, and the secret never leaves Zapier. The action returns the run (`id`, `status`, `skipped`, `skipReason`, ...). A run skipped for the daily or monthly limit is returned with `skipped: true`, not as an error. Errors: 401 the signature was refused (wrong secret, automation not external or deleted, clock skew); 409 the automation is paused or not confirmed; 400 the item does not fit the automation.

The signing test uses the same vector as the webapp's `tests/unit/server/domain/automations/external-trigger.test.ts`.

## Authentication

Create an API key in Minds and enter it as a password-protected Zapier connection field. Requests are sent only to `https://getminds.ai/api/v1` with Bearer authentication. The connection test calls `GET /auth/me`.

## Development

Use Node.js 22 or newer (Zapier runs the integration on Node.js 22), then run:

```bash
npm install
npm test --workspace minds-zapier-integration
npm run validate --workspace minds-zapier-integration
```

Live smoke test against production (read-only unless `--write`, which creates a throwaway Study, previews a plan on it and deletes it; use a test account's key):

```bash
cd apps/zapier
MINDS_API_KEY=... npm run smoke -- --write
```

Registering, pushing and publishing are described in [RELEASE.md](RELEASE.md).

Product documentation: [Minds API documentation](https://getminds.ai/docs/api)

Support: [Minds contact](https://getminds.ai/contact)
