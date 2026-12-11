"""Minds audience preference as a Replicate (Cog) model: rank generated alternatives for your Audiences.

CPU only, no weights. Each prediction calls the existing Minds Study API at https://getminds.ai/api/v1
with the caller's own Minds API key, passed as the Secret input `minds_api_key`. Minds usage counts
against the caller's Minds plan.
"""

import json
import re

from cog import BasePredictor, Input, Secret
from minds_preference import MindsError, run_preference

URL_LIKE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://")


def parse_labels(text: str, count: int) -> list[str | None]:
    """Optional labels as a JSON array or one per line, in the order of the alternatives."""
    text = (text or "").strip()
    if not text:
        return [None] * count
    try:
        labels = json.loads(text) if text.startswith("[") else text.splitlines()
    except ValueError:
        raise MindsError("labels must be a JSON array or one label per line.") from None
    if not isinstance(labels, list) or len(labels) != count or any(not isinstance(x, str) for x in labels):
        raise MindsError("Give exactly one label per alternative, in the same order.")
    return [label.strip() or None for label in labels]


def to_alternatives(values: list[str], labels: list[str | None]) -> list[dict]:
    """Each value is an HTTPS image/video URL or a text; the core validates both."""
    return [
        {
            ("url" if URL_LIKE.match(value.strip()) else "text"): value.strip(),
            **({"label": label} if label else {}),
        }
        for value, label in zip(values, labels, strict=True)
    ]


class Predictor(BasePredictor):
    def predict(
        self,
        alternatives: list[str] = Input(
            description="2-20 generated alternatives: public HTTPS image or video URLs, or texts."
        ),
        audience_ids: list[str] = Input(description="IDs of ready Audiences in your Minds account."),
        minds_api_key: Secret = Input(description="Your Minds API key (Minds, Settings, API Keys)."),
        question: str = Input(
            description="The preference question, without restating the options.",
            default="Which one would make you stop scrolling?",
        ),
        labels: str = Input(
            description="Optional labels, as a JSON array or one per line. Default: Option 1, Option 2, ...",
            default="",
        ),
        context: str = Input(description="Optional brief shown before the alternatives.", default=""),
        request_id: str = Input(
            description=(
                "Recommended UUID: re-running with the same ID and inputs within 6 hours never runs twice."
            ),
            default="",
        ),
        include_reasons: bool = Input(description="Also return example reasons.", default=True),
        timeout_seconds: int = Input(
            description="Stop waiting after this long.", default=900, ge=60, le=1800
        ),
    ) -> dict:
        key = (minds_api_key.get_secret_value() if minds_api_key is not None else "") or ""
        if not key.strip():
            raise RuntimeError(
                "Set the minds_api_key input to your Minds API key (Minds, Settings, API Keys)."
            )
        # Pasted keys often carry a trailing newline; the key itself never contains whitespace.
        key = key.strip()
        try:
            return run_preference(
                to_alternatives(alternatives, parse_labels(labels, len(alternatives))),
                question,
                audience_ids,
                context=context,
                request_id=request_id or None,
                timeout_seconds=timeout_seconds,
                reasons=include_reasons,
                source="Replicate",
                api_key=key,
                key_hint="the minds_api_key input",
            )
        except MindsError as error:
            # Fail the prediction with the redacted Minds message (it names the request ID to retry
            # with); the key never appears in it.
            raise RuntimeError(str(error)) from None
