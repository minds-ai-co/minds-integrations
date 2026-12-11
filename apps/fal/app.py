"""Minds audience preference as a fal app: rank generated alternatives for your Minds Audiences.

Deploy it in your own fal account. It holds no model: every call goes to the Minds Study API at
https://getminds.ai/api/v1 with your own Minds API key, stored as the fal secret MINDS_API_KEY.
Usage counts against your Minds plan; fal bills only the small CPU machine that forwards the call.

    fal secrets set MINDS_API_KEY=<your Minds API key>
    PYTHONPATH=packages/minds-preference-python fal deploy apps/fal/app.py::MindsAudiencePreference
"""

import fal
from fastapi import HTTPException
from pydantic import BaseModel, Field

SAMPLE = "https://raw.githubusercontent.com/minds-ai-co/minds-integrations/main/apps/comfyui/example_workflows/assets"


class Alternative(BaseModel):
    url: str | None = Field(
        default=None,
        description="Public HTTPS image or video URL, for example an output of another fal model.",
        examples=[f"{SAMPLE}/minds-sample-a.png"],
    )
    text: str | None = Field(
        default=None, description="A text alternative instead of a URL (ad copy, a name)."
    )
    label: str | None = Field(
        default=None, description="Distinct label. Defaults to 'Option 1', 'Option 2', ..."
    )
    mime_type: str | None = Field(
        default=None, description="image/* or video/* type, when the URL has no file extension."
    )


class PreferenceInput(BaseModel):
    alternatives: list[Alternative] = Field(
        min_length=2,
        max_length=20,
        description="2-20 generated alternatives to compare.",
        examples=[[{"url": f"{SAMPLE}/minds-sample-a.png"}, {"url": f"{SAMPLE}/minds-sample-b.png"}]],
    )
    question: str = Field(
        min_length=1,
        description="The preference question, without restating the options.",
        examples=["Which creative would make you stop scrolling?"],
    )
    audience_ids: list[str] = Field(
        min_length=1,
        max_length=100,
        description="IDs of ready Audiences in your Minds account (GET /api/v1/audiences).",
    )
    context: str = Field(default="", description="Optional brief shown before the alternatives.")
    request_id: str | None = Field(
        default=None,
        description=(
            "UUID for safe retries: the same ID and inputs within 6 hours never run twice. "
            "Derived from the fal request ID if empty."
        ),
    )
    include_reasons: bool = Field(
        default=True,
        description="Also wait for example replies with reasons (about 10-15 s after the ranking).",
    )
    timeout_seconds: int = Field(default=900, ge=60, le=1800)


class Choice(BaseModel):
    label: str
    index: int = Field(description="Position of the alternative in the input.")
    votes: float
    share: float
    rank: int


class Reason(BaseModel):
    choice: str | None
    text: str


class AudienceResult(BaseModel):
    audienceId: str
    audience: str
    respondents: float
    declined: int
    ranking: list[Choice]
    winners: list[int] = Field(
        description="Input positions of the first-ranked alternatives (ties included)."
    )
    reasons: list[Reason]
    confidence: float | None = Field(default=None, description="Always null: no confidence is invented.")


class PreferenceOutput(BaseModel):
    requestId: str
    studyId: str
    reviewUrl: str = Field(description="Open the saved Study in Minds.")
    question: str
    labels: list[str]
    audiences: list[AudienceResult]
    interpretation: str


def to_http(error) -> HTTPException:
    """Transient Minds errors are 503 with the request ID to retry; the rest are for the caller to fix."""
    if error.retryable:
        status = 503
    elif error.status in (401, 402, 403):
        status = error.status
    else:
        status = 400
    return HTTPException(
        status_code=status,
        detail={
            "message": str(error),
            "mindsStatus": error.status or None,
            "code": error.code or None,
            "retryable": error.retryable,
            "requestId": error.request_id or None,
        },
    )


def score(payload: PreferenceInput, *, host_seed: str | None = None, run=None) -> PreferenceOutput:
    from minds_preference import MindsError, run_preference

    run = run or run_preference
    try:
        result = run(
            [item.model_dump(exclude_none=True) for item in payload.alternatives],
            payload.question,
            payload.audience_ids,
            context=payload.context,
            request_id=payload.request_id,
            timeout_seconds=payload.timeout_seconds,
            reasons=payload.include_reasons,
            source="fal",
            host_seed=host_seed,
        )
    except MindsError as error:
        raise to_http(error) from None
    return PreferenceOutput.model_validate(result)


class MindsAudiencePreference(fal.App):
    app_name = "minds-audience-preference"
    machine_type = "XS"
    requirements = ["requests>=2.32.5,<3"]
    local_python_modules = ["minds_preference"]
    min_concurrency = 0
    keep_alive = 60
    request_timeout = 1900

    @fal.endpoint("/")
    def rank(self, payload: PreferenceInput) -> PreferenceOutput:
        # Without a caller request ID, the fal request ID keeps platform retries on the same Study.
        context = self.current_request
        return score(payload, host_seed=context.request_id if context else None)
