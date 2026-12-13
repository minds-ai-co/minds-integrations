"""Generate ad variants with FLUX.1 [schnell] on fal, then rank them for your Minds Audience.

    pip install fal-client
    export FAL_KEY=...                        # your fal key
    export MINDS_FAL_APP=<fal-username>/mosaic   # the deployed app (own-key: .../mosaic-own-key)
    export MINDS_API_KEY=...                  # your own Minds key, sent as X-Minds-Api-Key
    python apps/fal/examples/rank_flux_outputs.py <minds-audience-id> [<audience-id> ...]

Minds usage counts against the Minds plan of the key you send (required by a public deployment).
"""

import os
import sys
import uuid

import fal_client

PROMPT = "Product photo of a reusable water bottle on a sunlit kitchen counter, clean ad layout"
QUESTION = "Which image would make you most likely to stop scrolling and look at this bottle?"


def main(audience_ids: list[str], app_id: str) -> dict:
    generated = fal_client.subscribe(
        "fal-ai/flux/schnell", arguments={"prompt": PROMPT, "num_images": 4, "seed": 7}
    )
    alternatives = [
        {"url": image["url"], "mime_type": image.get("content_type"), "label": f"Variant {index + 1}"}
        for index, image in enumerate(generated["images"])
    ]
    # Keep the request ID: calling again with the same ID and inputs never runs the Study twice.
    request_id = str(uuid.uuid4())
    result = fal_client.subscribe(
        app_id,
        arguments={
            "alternatives": alternatives,
            "question": QUESTION,
            "audience_ids": audience_ids,
            "context": "A new reusable bottle brand is choosing its first social ad.",
            "request_id": request_id,
        },
        headers={"X-Minds-Api-Key": os.environ["MINDS_API_KEY"]},
        with_logs=True,
    )
    for audience in result["audiences"]:
        best = [item["label"] for item in audience["ranking"] if item["rank"] == 1]
        print(f"{audience['audience']}: winner {', '.join(best)}")
        for item in audience["ranking"]:
            print(f"  {item['rank']}. {item['label']}  {item['share']:.0%}")
        for reason in audience["reasons"][:3]:
            print(f"  - {reason['choice']}: {reason['text'][:160]}")
    print("Open in Minds:", result["reviewUrl"])
    return result


if __name__ == "__main__":
    if len(sys.argv) < 2 or not os.environ.get("MINDS_FAL_APP"):
        sys.exit(__doc__)
    main(sys.argv[1:], os.environ["MINDS_FAL_APP"])
