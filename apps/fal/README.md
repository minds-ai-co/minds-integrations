# Mosaic by Minds for fal

Earlier names: `minds-audience-preference` / `minds-audience-preference-public`
(classes `MindsAudiencePreference` / `MindsAudiencePreferencePublic`). They were never deployed.

Rank the images, videos or texts you generate on fal for your own Minds Audiences with Mosaic,
the audience model by Minds. The app is the
step after generation: you send 2-20 alternatives, a question and Audience IDs, and get back a
ranking per Audience with shares, winners, example reasons, and a link to the saved Study in Minds.

The app is a small adapter that forwards each call to the existing Minds Study
API (`POST https://getminds.ai/api/v1/studies/{id}/ask`) with **your own Minds API key**, like the
[n8n node](https://getminds.ai/guide/integration-n8n) and the
[ComfyUI node](https://getminds.ai/guide/integration-comfyui). Minds usage counts against your Minds
plan; fal only bills the time of the forwarding machine.

## Deploy in your fal account

1. Create a Minds API key: Minds, Settings, API Keys.
2. Store it as a fal secret (never in code or request inputs):

   ```bash
   fal secrets set MINDS_API_KEY=<your Minds API key>
   ```

3. From the root of this repository:

   ```bash
   pip install fal
   PYTHONPATH=packages/minds-preference-python fal deploy apps/fal/app.py::MosaicOwnKey
   ```

   `local_python_modules` bundles the shared `minds_preference` package with the app.

## Public mode: one deployment for many callers

Use this when Minds (or anyone) deploys one app that other people call, for example a fal
marketplace listing. Every call must carry **the caller's own** Minds key in the
`X-Minds-Api-Key` request header; the deployer's `MINDS_API_KEY` secret is never read, even if it
exists in the fal account. A call without the header gets HTTP 401.

```bash
PYTHONPATH=packages/minds-preference-python fal deploy apps/fal/app.py::Mosaic --auth public
```

The public class is its own fal app (`mosaic`; the own-key class `MosaicOwnKey` deploys as `mosaic-own-key`), so deploying the private
class in the same fal account never replaces it. It is public by default (`app_auth = "public"`;
`--auth public` only makes that explicit) and asks fal to inject **no** account secrets
(`secrets = []`), so the deployer's `MINDS_API_KEY` is not even in its environment. Setting
`MINDS_REQUIRE_CALLER_KEY` to anything except empty, `0`, `false`, `no` or `off` turns the private
class into the same caller-key-only mode.

Why a header: fal keeps request **bodies** (JSON inputs and outputs) for 90 days in the app owner's
request history; its docs list no such storage for headers. Unknown body fields are refused and the
error does not echo submitted values; but a key a caller puts into the body anyway has already reached
fal's request history, so that caller should revoke it. Our code never logs or returns
the key. Callers can also send `X-Fal-Store-IO: 0` to keep their alternatives and results out of
that history. Without it, callers' questions, media URLs, Audience IDs and result links are kept
in the deployer's fal request history; say so in the listing.

## Call it



```python
import os

import fal_client

result = fal_client.subscribe(
    "<fal-username>/mosaic",  # or <fal-username>/mosaic-own-key for the own-key deployment
    arguments={
        "alternatives": [
            {"url": "https://v3.fal.media/files/.../a.png", "label": "Variant 1"},
            {"url": "https://v3.fal.media/files/.../b.png", "label": "Variant 2"},
        ],
        "question": "Which image would make you stop scrolling?",
        "audience_ids": ["<minds-audience-id>"],
    },
    # Required in public mode; in private mode it overrides the deployer's secret.
    headers={"X-Minds-Api-Key": os.environ["MINDS_API_KEY"]},
)
```

[`examples/rank_flux_outputs.py`](examples/rank_flux_outputs.py) generates four variants with
FLUX.1 [schnell] and ranks them for your Audience.

### Input

| Field | Meaning |
| --- | --- |
| `alternatives` | 2-20 items, each `{url}` (public HTTPS image or video), or `{text}`, with optional `label` and `mime_type` |
| `question` | The preference question, without restating the options |
| `audience_ids` | 1-100 ready Audiences in your Minds account |
| `context` | Optional brief shown before the alternatives |
| `request_id` | Optional UUID. Retrying with the same ID and inputs within 6 hours never creates a second Study or asks twice; the same ID with other inputs is refused. When empty it is derived from the fal request ID, so fal's own retries stay on the same Study. Returned in the result and in errors |
| `include_reasons` | Default `true`: also wait for the example replies with reasons (about 10-15 s more) |
| `timeout_seconds` | 60-1800, default 900 |

### Output

`requestId`, `studyId`, `reviewUrl`, `question`, `labels`, `interpretation`, and per Audience:
`audienceId`, `audience`, `respondents`, `declined`, `ranking` (`label`, `index`, `votes`, `share`,
`rank`), `winners` (input positions; ties share first place), `reasons` (`choice`, `text`) and
`confidence` (always `null`: no confidence is invented). Audiences are never pooled.

Results are synthetic and directional: an estimated preference among these alternatives, not
measured ad performance.

### Errors

| HTTP | When | What to do |
| --- | --- | --- |
| 400 | Invalid alternatives, unreadable attachment (`code`), Audience not found or unable to answer, incomplete answers | Fix the input or review the Audience in Minds |
| 401 | No valid Minds key: missing `X-Minds-Api-Key` header (public mode) or missing/invalid `MINDS_API_KEY` secret | Send your key in the header, or set the secret |
| 402 / 403 | Plan limits or no access to an Audience | Check the Minds account |
| 503 | Minds busy or the stream was interrupted | Retry with `detail.requestId` |

Error messages never contain the API key or upstream response bodies.

## Develop

```bash
pip install fal ruff
PYTHONPATH=packages/minds-preference-python:apps/fal python -m unittest discover -s apps/fal/tests
```
