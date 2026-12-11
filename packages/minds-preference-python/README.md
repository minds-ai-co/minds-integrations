# minds-preference (Python)

Shared core of the fal and Modal adapters: rank 2-20 generated alternatives (HTTPS image or video
URLs, or texts) for Minds Audiences through the existing Minds Study API. It implements the
ComfyUI "Minds · Audience Preferences" contract for hosted media:

- In: alternatives, question, optional context, Audience IDs, optional request ID.
- Out: per-Audience `ranking` (`share`, `votes`, `rank`), `winners` (ties share first place),
  example `reasons`, `confidence: null`, `studyId`, `reviewUrl`, `requestId`.

How it calls Minds:

1. `POST /api/v1/studies` (private Study, the Audiences attached) with an `Idempotency-Key`
   derived from the request ID (Minds replays it for 6 hours). The Study name carries a fingerprint
   of the inputs, so a reused request ID with other inputs is refused. Without a caller ID, adapters
   derive one from the host's call ID (fal request ID, Modal input ID) so host retries stay on it.
2. `POST /api/v1/studies/{id}/ask` with the alternatives as URL attachments, an authored
   categorical answer contract (the labels), `responseMode: stream`, and a `clientRequestId`
   derived from the request ID. Interrupted streams are retried with the same `clientRequestId`,
   which follows the same question and never asks twice. `timeout_seconds` also bounds a running
   stream. Partial response coverage selects no winner, as in the ComfyUI node.

Requests are pinned to `https://getminds.ai/api/v1`, never follow redirects, and read the key only
from `MINDS_API_KEY` (the host's secret store). Errors never echo upstream bodies or exception
text; only short Minds error codes such as `ATTACHMENT_PROCESSING_FAILED` are passed on.

```bash
PYTHONPATH=packages/minds-preference-python python -m unittest discover -s packages/minds-preference-python/tests
```
