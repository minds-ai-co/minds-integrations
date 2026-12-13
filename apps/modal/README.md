# Mosaic by Minds for Modal

Earlier names: the public endpoint was the app `minds-audience-preference-public` and the own-key
example was `minds-audience-preference` (`audience_preference.py`). The old public app stays
deployed until every guide links to `mosaic`; then it can be stopped.

A Modal app with one function, `rank_alternatives`, that ranks generated images, videos or texts
for your own Minds Audiences, plus a runnable example in the style of
[modal-examples](https://github.com/modal-labs/modal-examples). A small function forwards each call to the existing Minds Study API at `https://getminds.ai/api/v1` with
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
  modal run apps/modal/mosaic_own_key.py --audience-ids <minds-audience-id>
```

Pass your own alternatives with
`--alternatives '[{"url": "https://.../a.png", "label": "A"}, {"text": "Buy now", "label": "B"}]'`.

## Call it from your own Modal app

```bash
PYTHONPATH=packages/minds-preference-python modal deploy apps/modal/mosaic_own_key.py
```

```python
import modal

rank = modal.Function.from_name("mosaic-own-key", "rank_alternatives")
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

## Public mode: one deployment for many callers

`mosaic_own_key.py` uses the deployer's own key (from the `minds-api-key` Secret), so deploy it
only for your own use. For one deployment that other people call, deploy
[`public_server.py`](public_server.py) instead:

```bash
PYTHONPATH=packages/minds-preference-python modal deploy apps/modal/public_server.py
```

- It has **no Modal Secret**, so it cannot use the deployer's Minds key. Every request must send the
  caller's own key in the `X-Minds-Api-Key` header; without it the answer is 401 and Minds is
  never called. A key in the JSON body is refused (400) and validation errors never echo the body.
- It runs as a Modal Server with a public URL (`unauthenticated=True`). Modal proxies Server
  requests directly to the container and does not store their payloads; web-function inputs are
  kept up to 7 days, which is why this is not a `fastapi_endpoint`
  ([Modal security](https://modal.com/docs/guide/security)). The uvicorn access log is off and our
  code never logs or returns the key.
- Same JSON input and output as the fal app; pass a `request_id` to retry safely.
- Cold start: Modal Servers do not queue requests while no container runs. After about two idle
  minutes the next request gets a 503 (observed body: `{"error": "no upstreams available"}`) and
  wakes a container, which took about 3 to 4 s in our tests; then requests succeed. Retry a 503 with a short backoff (for example
  1, 2, 4, 8 s) and the same `request_id`
  ([Modal: zero-to-one scaling](https://modal.com/docs/guide/servers#zero-to-one-scaling)).

```bash
curl -X POST "$URL" \
  -H "X-Minds-Api-Key: $MINDS_API_KEY" -H "Content-Type: application/json" \
  -d '{"alternatives": ["https://.../a.png", "https://.../b.png"],
       "question": "Which one would make you stop scrolling?",
       "audience_ids": ["<minds-audience-id>"], "request_id": "<uuid>"}'
```

`$URL` is the server URL that `modal deploy` prints.



```bash
pip install modal fastapi uvicorn httpx ruff
PYTHONPATH=packages/minds-preference-python:apps/modal python -m unittest discover -s apps/modal/tests
```
