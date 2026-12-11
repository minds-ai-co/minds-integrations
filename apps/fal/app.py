"""Minds audience preference as a fal app: rank generated alternatives for your Minds Audiences.

Deploy it in your own fal account. It holds no model: every call goes to the Minds Study API at
https://getminds.ai/api/v1 with your own Minds API key, stored as the fal secret MINDS_API_KEY.
Usage counts against your Minds plan; fal bills only the small CPU machine that forwards the call.

    fal secrets set MINDS_API_KEY=<your Minds API key>
    PYTHONPATH=packages/minds-preference-python fal deploy apps/fal/app.py::MindsAudiencePreference

Public mode (one deployment that many callers use, e.g. a marketplace listing): deploy
MindsAudiencePreferencePublic instead. Every call must send the caller's own key in the
X-Minds-Api-Key header (never in the JSON body, which fal keeps in the owner's request history);
the deployer's secret is never used.
"""

import fal
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

SAMPLE = "https://raw.githubusercontent.com/minds-ai-co/minds-integrations/main/apps/comfyui/example_workflows/assets"


class Alternative(BaseModel):
    model_config = ConfigDict(extra="forbid")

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
    # Unknown fields are refused, so a Minds key put in the body fails instead of being ignored.
    model_config = ConfigDict(extra="forbid")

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
    from minds_preference.keys import error_detail, http_status

    return HTTPException(status_code=http_status(error), detail=error_detail(error))


def score(
    payload: PreferenceInput,
    *,
    headers: dict | None = None,
    public: bool = False,
    host_seed: str | None = None,
    run=None,
) -> PreferenceOutput:
    from minds_preference import MindsError, run_preference
    from minds_preference.keys import CALLER_KEY_HINT, caller_key, public_mode

    run = run or run_preference
    try:
        public = public_mode(public)
        key = caller_key(headers, public=public)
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
            key_hint=CALLER_KEY_HINT if key else None,
            # Public mode always passes the caller's key, so the deployer's secret is never read.
            api_key=key,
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

    public = False

    @fal.endpoint("/")
    def rank(self, payload: PreferenceInput) -> PreferenceOutput:
        # Without a caller request ID, the fal request ID keeps platform retries on the same Study.
        context = self.current_request
        return score(
            payload,
            headers=context.headers if context else {},
            public=self.public,
            host_seed=context.request_id if context else None,
        )


class MindsAudiencePreferencePublic(MindsAudiencePreference):
    """One shared deployment for many callers: every call must send its own X-Minds-Api-Key header.

    The deployer's MINDS_API_KEY secret is never read, even if it exists in the fal account.
    """

    # Its own name, so deploying the private class never replaces this endpoint; public by default
    # and no fal account secrets injected, so the deployer's MINDS_API_KEY is not even present.
    app_name = "minds-audience-preference-public"
    app_auth = "public"
    secrets = []
    public = True

    def _add_extra_routes(self, app):
        super()._add_extra_routes(app)
        from fastapi.exceptions import RequestValidationError
        from fastapi.responses import JSONResponse
        from minds_preference.keys import validation_errors

        async def without_input(request, exc: RequestValidationError):
            # fal's default handler echoes submitted values; a key pasted into the body would come back.
            return JSONResponse(
                {"detail": validation_errors(exc.errors())},
                422,
                headers={"x-fal-billable-units": "0"},
            )

        app.add_exception_handler(RequestValidationError, without_input)
