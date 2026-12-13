# Minds for Make

Source of truth for the Minds custom app in Make. Every JSON file maps to a
section of a Make app component, and `scripts/deploy.mjs` pushes them through
the Make SDK Apps API.

The app uses the canonical Minds Study API (`https://getminds.ai/api/v1/studies`,
`/audiences`, `/auth/me`). The deprecated `/api/v1/panels` aliases are not used.

| Module | Type | API |
| --- | --- | --- |
| Watch new studies (`watchNewStudies`) | Polling trigger | `GET /studies` |
| Create a study (`createStudy`) | Action | `POST /studies` |
| Get a study (`getStudy`) | Action | `GET /studies/{studyId}` |
| List studies (`listStudies`) | Search | `GET /studies`, newest update first |
| Get a study summary (`getStudySummary`) | Action | `GET /studies/{studyId}/summary` |
| Preview a research plan (`previewResearchPlan`) | Action | `POST /studies/{studyId}/research-plans/preview` |
| Run an automation (`runAutomation`) | Action | `POST https://getminds.ai/api/webhooks/automations/{automationId}` (signed) |
| List automation runs (`listAutomationRuns`) | Search | `GET /automations/{automationId}/runs` |
| Make an API call (`makeApiCall`) | Universal | any path under `https://getminds.ai/api` |

RPCs `listAudiences`, `listStudies` and `listAutomations` feed the Audience, Study and Automation dropdowns. `listAutomations` lists only automations whose trigger is external.

The app deliberately has no deletion or confirmation module and no ad-hoc
execution. Preview a research plan saves a draft and returns its review URL; a
person confirms the exact draft in Minds before research runs. Run an automation
only fires an automation a person already confirmed in Minds, within its
confirmed limits.

Run an automation signs the request with the automation's signing secret (a
password parameter that is never sent): `X-Minds-Signature: v1=<hex
HMAC-SHA256(secret, "<timestamp>.<Idempotency-Key>.<raw body>")>`, with
`X-Minds-Timestamp` (Unix seconds, 5-minute tolerance) and `Idempotency-Key`
(`make-<sha256(mapped ID)>`, header-safe and stable across retries; without a
mapped ID `make-<sha256(automation ID . execution ms . body)>`, so every
execution is its own run). Item fields are trimmed, and empty or other-kind
fields resolve to `temp.none` (never set) so `createJSON` leaves them out of the
strict body. The API key is sent only to `/api/v1` calls:
`base.json` has no `Authorization` header (the base applies to every request),
each API module and RPC sets it, and the trigger request carries none. The
signing secret is trimmed before signing. Make an API call sends the key to
whatever path under `https://getminds.ai/api/` the user enters (a user-supplied
`Authorization` header replaces it); use Run an automation, not Make an API
call, for the trigger. Request-less steps
build the timestamp, the exact body (`createJSON`) and the key in `temp` so the
signature covers the bytes sent. The contract test checks it against the shared
vector of the webapp's external-trigger test. Before deploying, confirm in Make's
editor that `formatDate(now, 'X')`, `createJSON`, `sha256(text, 'hex', key)` and
`formatDate(now, 'x')` and request-less `temp` steps behave as
`scripts/runner.mjs` emulates them, and that unfilled, empty or other-kind item
fields are left out of the body.

`GET /studies` is ordered by last update, so Watch new studies is an
`unordered` date trigger keyed on `createdAt`: Make reads every page (100 per
request) and emits only Studies created after the last run.

## Status

- Make account `developers@getminds.ai` (user "Minds Developers"), organization
  "Minds" (9162494), team 3017211, EU hosting (`eu1.make.com`), Free plan.
  Credentials: pass `agents/make/getminds/` (`developers-account-password`,
  `api-token`, `app-invite-token`).
- App `minds-0q4qep` v1.0.0, published 2026-10-01 and submitted to Make's public
  app review the same day (status "pending approval"). Make's automated
  pre-review (ticket #2323174) found no functional blockers; its questions were
  answered and its fixes deployed the same evening.
- Review scenarios: 7724018 (create, get, preview, summary, API call, list),
  7724399 (Preview with no material, text and URL material, with and without an
  identifier, plus Make an API call), 7724023 (watch new studies), 7724024
  (unknown Study ID, expected 404). They
  run on demand against the mcp-review@getminds.ai test account; rerun them
  before each review round, because Free-plan logs are kept for 7 days.
- After approval, changes to a published app go through Make's update review,
  and published modules can't be deleted, only deprecated.

## Layout

- `app.json`: app name, label, description and theme.
- `base.json`: base URL, error handling, log sanitization. Bearer authorization is set per API module and RPC, never on the automation trigger.
- `connection/`: API-key connection, verified against `GET /auth/me`.
- `rpcs/`: dynamic dropdown sources.
- `modules/manifest.json`: module names, types, labels and descriptions;
  `modules/<name>/` holds the `api`, `parameters`, `expect`, `interface`,
  `samples` (and `epoch`) sections.
- `docs.md`: the user documentation shown in Make.
- `assets/logo-512.png`: black mark on transparency; Make renders it white on the `#000000` theme.

## Development

```bash
node --test apps/make/contract.test.mjs
MINDS_API_KEY=... node apps/make/scripts/live-smoke.mjs --write
MAKE_API_TOKEN=... MAKE_ZONE=eu1.make.com node apps/make/scripts/deploy.mjs
```

The contract tests execute every communication section with a small IML
evaluator (`scripts/runner.mjs`) against a fake Minds API, and check Make's
review rules (labels, limits, pagination, universal module, logo). The live
smoke test runs the same sections against production; `--write` creates a
throwaway Study, previews a plan on it and deletes the Study. Use a test
account's key. Make remains the authority on IML; test changed modules in a
real scenario after deploying.
