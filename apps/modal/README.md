# Minds audience preference for Modal

A Modal app with one function, `rank_alternatives`, that ranks generated images, videos or texts
for your own Minds Audiences, plus a runnable example in the style of
[modal-examples](https://github.com/modal-labs/modal-examples). It holds no model: a small CPU
function forwards each call to the existing Minds Study API at `https://getminds.ai/api/v1` with
**your own Minds API key** from a `modal.Secret`, like the
[n8n node](https://getminds.ai/guide/integration-n8n) and the
[ComfyUI node](https://getminds.ai/guide/integration-comfyui). Minds usage counts against your Minds
plan.

Input and output are the same as the [fal app](../fal/README.md): 2-20 alternatives (public HTTPS
image or video URLs, or texts), a question and Audience IDs in; per-Audience `ranking`, `shares`,
`winners`, `reasons`, `confidence: null`, `studyId`, `reviewUrl` and `requestId` out.

## Run the example

```bash
pip install modal
modal secret create minds-api-key MINDS_API_KEY=<your Minds API key>
# from the root of this repository
PYTHONPATH=packages/minds-preference-python \
  modal run apps/modal/audience_preference.py --audience-ids <minds-audience-id>
```

Pass your own alternatives with
`--alternatives '[{"url": "https://.../a.png", "label": "A"}, {"text": "Buy now", "label": "B"}]'`.

## Call it from your own Modal app

```bash
PYTHONPATH=packages/minds-preference-python modal deploy apps/modal/audience_preference.py
```

```python
import modal

rank = modal.Function.from_name("minds-audience-preference", "rank_alternatives")
result = rank.remote(
    [{"url": image_url_a, "label": "A"}, {"url": image_url_b, "label": "B"}],
    "Which image would make you stop scrolling?",
    ["<minds-audience-id>"],
    request_id=my_request_uuid,  # recommended: retrying the same ID within 6 hours never runs twice
)
```

Errors raise `minds_preference.MindsError` with `status`, `code`, `retryable` and `request_id`,
and the message always ends with `Request ID: ...`. If your caller does not have
`minds_preference` installed, Modal cannot rebuild the error type, so pass your own `request_id`
(or read it from the message) and retry with it. Modal retries stay off, because the function
already retries transient Minds errors with the same request ID.

## Develop

```bash
pip install modal ruff
PYTHONPATH=packages/minds-preference-python:apps/modal python -m unittest discover -s apps/modal/tests
```
