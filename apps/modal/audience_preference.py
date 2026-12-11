# ---
# cmd: ["modal", "run", "apps/modal/audience_preference.py", "--audience-ids", "<minds-audience-id>"]
# ---

# # Rank generated creative with a simulated audience

# You generated a few ad images, thumbnails or headlines on Modal. Which one will land with the
# people it is for? This example sends the alternatives to [Minds](https://getminds.ai), which
# shows them to a simulated Audience and returns a ranking per Audience with shares, winners and
# example reasons, plus a link to the saved Study.

# Nothing runs on a GPU here: the function is a small CPU forwarder to the Minds Study API at
# `https://getminds.ai/api/v1`, using your own Minds API key. Minds usage counts against your
# Minds plan.

# ## Set up

# Create a Minds API key (Minds, Settings, API Keys) and store it as a Modal Secret:

# ```bash
# modal secret create minds-api-key MINDS_API_KEY=<your Minds API key>
# ```

# You also need the ID of a ready Audience in your Minds account.

import json
import uuid

import modal

# The shared `minds_preference` package (in `packages/minds-preference-python` of the
# minds-integrations repository) holds the request, retry and ranking logic. We add it to a slim
# image that only needs `requests`.

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("requests>=2.32.5,<3")
    .add_local_python_source("minds_preference")
)
app = modal.App("minds-audience-preference", image=image)
minds_secret = modal.Secret.from_name("minds-api-key", required_keys=["MINDS_API_KEY"])

# ## Rank the alternatives

# Each alternative is a public HTTPS image or video URL (for example an output you uploaded to a
# bucket), or a text. The question should not restate the options: Minds answers it as a choice
# between the labels.

# A request ID makes retries safe. The same ID with the same inputs within 6 hours never creates a
# second Study or asks twice; the same ID with other inputs is refused. If you leave it out, one is
# derived from the Modal input ID and returned in the result; error messages name it too
# ("Request ID: ..."), so you can retry even if the error type cannot be unpickled on your side.

# Modal retries are left off on purpose: the function already retries transient Minds errors
# with the same request ID, and a blind platform retry with a new ID would ask again.


@app.function(secrets=[minds_secret], timeout=1900, retries=0, max_containers=10)
def rank_alternatives(
    alternatives: list,
    question: str,
    audience_ids: list[str],
    context: str = "",
    request_id: str | None = None,
    include_reasons: bool = True,
    timeout_seconds: int = 900,
) -> dict:
    from minds_preference import MindsError, run_preference

    if not 60 <= timeout_seconds <= 1800:
        raise MindsError("timeout_seconds must be 60-1800 (the function itself stops at 1900 s).")
    # Without a caller request ID, the Modal input ID keeps a rescheduled input on the same Study.
    return run_preference(
        alternatives,
        question,
        audience_ids,
        context=context,
        request_id=request_id,
        timeout_seconds=timeout_seconds,
        reasons=include_reasons,
        source="Modal",
        host_seed=modal.current_input_id(),
    )


# ## Run it

# `modal run` calls the function with two sample creatives. Pass your own with
# `--alternatives '[{"url": "https://...png", "label": "A"}, {"text": "Buy now", "label": "B"}]'`.

SAMPLE = "https://raw.githubusercontent.com/minds-ai-co/minds-integrations/main/apps/comfyui/example_workflows/assets"
DEFAULT_ALTERNATIVES = [
    {"url": f"{SAMPLE}/minds-sample-a.png", "label": "Calm"},
    {"url": f"{SAMPLE}/minds-sample-b.png", "label": "Bold"},
]


@app.local_entrypoint()
def main(
    audience_ids: str,
    question: str = "Which creative would make you stop scrolling?",
    alternatives: str = "",
    request_id: str = "",
):
    items = json.loads(alternatives) if alternatives else DEFAULT_ALTERNATIVES
    request_id = request_id or str(uuid.uuid4())
    print(f"Request ID (reuse it to retry safely): {request_id}")
    result = rank_alternatives.remote(
        items, question, [item.strip() for item in audience_ids.split(",")], request_id=request_id
    )
    for audience in result["audiences"]:
        winners = [item["label"] for item in audience["ranking"] if item["rank"] == 1]
        print(f"\n{audience['audience']} ({audience['respondents']:g} respondents): {', '.join(winners)}")
        for item in audience["ranking"]:
            print(f"  {item['rank']}. {item['label']:<20} {item['share']:.0%}")
        for reason in audience["reasons"][:3]:
            print(f"  - {reason['choice']}: {reason['text'][:160]}")
    print(f"\nOpen the Study in Minds: {result['reviewUrl']}")
    print(result["interpretation"])


# Results are synthetic and directional: an estimated preference among these alternatives, not
# measured ad performance. `confidence` is always `null` because none is invented.
