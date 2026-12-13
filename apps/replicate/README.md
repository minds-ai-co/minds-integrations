# Mosaic by Minds

Earlier name: `mindsai/minds-audience-preference`. That model stays online and points here.

Rank generated images, videos or texts for your own Minds Audiences with Mosaic, the audience
model by Minds. Each prediction calls the existing Minds Study API at
`https://getminds.ai/api/v1` with the caller's own Minds API key, passed as the Secret input
`minds_api_key`. Minds usage counts against the caller's Minds plan, like the [n8n node](https://getminds.ai/guide/integration-n8n)
and the [ComfyUI node](https://getminds.ai/guide/integration-comfyui).

Output is the same as the [fal app](../fal/README.md): `requestId`, `studyId`, `reviewUrl`,
`labels`, `interpretation`, and per Audience `ranking` (`label`, `index`, `votes`, `share`,
`rank`), `winners` (ties share first place), `reasons` and `confidence` (always `null`).

## Public by design: the caller's key only

One public model serves every caller, and it never has a key of its own: there is no deployer
secret and no environment fallback, so a prediction without `minds_api_key` fails before Minds is
called. The key is a Cog `Secret` input, which fits the public case:

- Replicate redacts Secret values "in logs and prediction metadata after being sent to the model",
  and "API responses never include the secret values"
  ([Replicate secrets](https://replicate.com/docs/topics/predictions/secrets)).
- Predictions created through the API, inputs included, are removed after an hour by default; web
  predictions are kept, with the secret redacted
  ([data retention](https://replicate.com/docs/topics/predictions/data-retention)).
- The model code receives the plain key in memory to call Minds. Our code never logs or returns it.

## Push to Replicate

Prerequisites: the [Cog CLI](https://github.com/replicate/cog), Docker, `cog login`, and a model
created on replicate.com (hardware: CPU, as the adapter only forwards calls). From the root of this repository:

```bash
apps/replicate/push.sh r8.im/<replicate-owner>/mosaic
```

`push.sh` copies the shared `packages/minds-preference-python/minds_preference` package into the
build context (it is git-ignored there) and runs `cog push`.

## Try it locally

```bash
apps/replicate/push.sh --prepare-only
cd apps/replicate
cog predict \
  -i alternatives=https://raw.githubusercontent.com/minds-ai-co/minds-integrations/main/apps/comfyui/example_workflows/assets/minds-sample-a.png \
  -i alternatives=https://raw.githubusercontent.com/minds-ai-co/minds-integrations/main/apps/comfyui/example_workflows/assets/minds-sample-b.png \
  -i audience_ids=<minds-audience-id> \
  -i minds_api_key="$MINDS_API_KEY" \
  -i question="Which creative would make you stop scrolling?"
```

List inputs take one `-i` per item. This local test puts the key in the process arguments; use it on
your own machine only.

## Inputs

| Input | Meaning |
| --- | --- |
| `alternatives` | 2-20 items: public HTTPS image or video URLs (e.g. `replicate.delivery` outputs), or texts |
| `audience_ids` | 1-100 ready Audiences in the caller's Minds account |
| `minds_api_key` | Secret. The caller's Minds API key (Minds, Settings, API Keys) |
| `question` | The preference question, without restating the options |
| `labels` | Optional: JSON array or one label per line, in order. Default `Option 1`, `Option 2`, ... |
| `context` | Optional brief shown before the alternatives |
| `request_id` | Recommended UUID. Re-running with the same ID and inputs within 6 hours never creates a second Study or asks twice. Without it, re-running a failed prediction starts a new Study (use the request ID named in the error) |
| `include_reasons` | Default `true`: also wait for example reasons (about 10-15 s more) |
| `timeout_seconds` | 60-1800, default 900. Video alternatives take several minutes |

A failed prediction carries the Minds error message with the request ID to retry with; it never
contains the API key or upstream response bodies. Results are synthetic and directional: an
estimated preference among these alternatives, not measured ad performance.

## Develop

```bash
pip install cog ruff
PYTHONPATH=packages/minds-preference-python:apps/replicate python -m unittest discover -s apps/replicate/tests
```
