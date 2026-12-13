"""Rank generated alternatives for Minds Audiences over the existing Study ask API.

One request ID is one Study and one question. Retrying the same request ID with the same inputs
within 6 hours never creates a second Study or asks twice: the Study is created with an
Idempotency-Key (replayed by Minds for 6 hours) and the ask carries a clientRequestId, both derived
from the request ID. Changed inputs under a reused request ID are refused in that window.
"""

import math
import time

from .client import ORIGIN, MindsClient, MindsError, http_error, safe_code
from .contract import alternatives as normalize_alternatives
from .contract import (
    attachments,
    audience_ids,
    digest,
    instrument,
    request_id,
    stage_key,
    uuid_text,
)

INTERPRETATION = "Estimated preference among these alternatives; not measured ad performance."
STUDY_PREFIX = "Mosaic"
# Studies created before the Mosaic rename (13 Dec 2026). A retry with the same request ID replays
# such a Study under its old name; it still belongs to the same inputs.
LEGACY_STUDY_PREFIXES = ("Audience preference",)
MAX_ATTEMPTS = 5


def study_name(source: str, fingerprint: str, prefix: str = STUDY_PREFIX) -> str:
    # The fingerprint in the name lets a replayed Study prove it belongs to the same inputs.
    return f"{prefix} ({source}) {fingerprint[:12]}"


def study_names(source: str, fingerprint: str) -> set[str]:
    """The current name and the pre-rename names a replayed Study for these inputs may carry."""
    return {study_name(source, fingerprint, prefix) for prefix in (STUDY_PREFIX, *LEGACY_STUDY_PREFIXES)}


def review_url(study_id: str) -> str:
    return f"{ORIGIN}/?studyId={study_id}"


def _choices(audience: dict) -> dict:
    """Each Mind's choice, from saved answers or from the forecast's per-Mind points."""
    choices = {}
    for key in ("answers", "forecastPoints"):
        for item in audience.get(key) or []:
            if isinstance(item, dict) and isinstance(item.get("mindId"), str):
                choices.setdefault(item["mindId"], item.get("value"))
    return choices


def rank(output: dict, labels: list[str], ids: list[str], replies: list[dict] | None = None) -> list[dict]:
    """Per-Audience ranking from the saved categorical result. No pooling, no invented confidence."""
    if not isinstance(output, dict) or output.get("type") != "categorical" or output.get("ranking"):
        raise MindsError("Minds returned an incompatible result for this preference question.")
    coverage = output.get("responseCoverage")
    if isinstance(coverage, dict) and coverage.get("status") not in (None, "complete"):
        raise MindsError(
            "Not every Mind answered"
            + (
                f" ({coverage['received']} of {coverage['expected']})"
                if "received" in coverage and "expected" in coverage
                else ""
            )
            + "; no winners were selected. Open the Study in Minds."
        )
    audiences = output.get("audiences")
    if not isinstance(audiences, list) or not audiences:
        raise MindsError("Minds returned no Audience results.")
    result = []
    for audience in audiences:
        audience_id = audience.get("audienceId") if isinstance(audience, dict) else None
        if audience_id not in ids or any(item["audienceId"] == audience_id for item in result):
            raise MindsError("Minds returned an unexpected or duplicate Audience.")
        counts = audience.get("distribution")
        answers = [item for item in audience.get("answers") or [] if isinstance(item, dict)]
        if not isinstance(counts, dict) or not counts:
            counts = {}
            for answer in answers:
                counts[answer.get("value")] = counts.get(answer.get("value"), 0) + 1
        if set(counts) - set(labels) or any(
            type(value) not in (int, float) or not math.isfinite(value) or value < 0
            for value in counts.values()
        ):
            raise MindsError("The Minds result does not match the requested alternatives.")
        total = sum(counts.values())
        if total <= 0:
            raise MindsError("An Audience returned no usable answers.")
        ranking = sorted(
            (
                {
                    "label": label,
                    "index": index,
                    "votes": counts.get(label, 0),
                    "share": counts.get(label, 0) / total,
                }
                for index, label in enumerate(labels)
            ),
            key=lambda item: -item["share"],
        )
        for item in ranking:
            item["rank"] = 1 + sum(other["share"] > item["share"] for other in ranking)
        choices = _choices(audience)
        reasons = [
            {"choice": item.get("value"), "text": item.get("renderedVerbatim") or item.get("message")}
            for item in answers
            if item.get("value") in labels and (item.get("renderedVerbatim") or item.get("message"))
        ]
        if not reasons:
            reasons = [
                {"choice": choices.get(reply["mindId"]), "text": reply["answer"]}
                for reply in replies or []
                if reply["audienceId"] == audience_id and choices.get(reply["mindId"]) in labels
            ]
        result.append(
            {
                "audienceId": audience_id,
                "audience": audience.get("audience") or audience.get("group") or audience_id,
                "respondents": total,
                "declined": len(audience.get("declinedAnswers") or []),
                "ranking": ranking,
                # Ties share first place; a winner is never chosen by input order.
                "winners": [item["index"] for item in ranking if item["rank"] == 1],
                "reasons": reasons,
                "confidence": None,
            }
        )
    if {item["audienceId"] for item in result} != set(ids):
        raise MindsError("At least one requested Audience has no preference result.")
    return result


class Preference:
    def __init__(self, client: MindsClient, *, source: str, sleep=time.sleep, clock=time.monotonic):
        self.client, self.source = client, source
        self.sleep, self.clock = sleep, clock

    def run(self, *args, request: str | None = None, host_seed: str | None = None, **kwargs) -> dict:
        """Run one preference request. Errors carry the request ID to retry with, also in the text."""
        request = request_id(request, host_seed)
        try:
            return self._run(*args, request=request, **kwargs)
        except MindsError as error:
            error.request_id = request
            error.args = (f"{error.args[0]} Request ID: {request}.",)
            raise

    def _run(
        self,
        alternatives,
        question: str,
        audiences,
        *,
        context: str = "",
        request: str,
        timeout_seconds: int = 900,
        reasons: bool = True,
    ) -> dict:
        items = normalize_alternatives(alternatives)
        ids = audience_ids(audiences)
        text = instrument(question, context, items)
        labels = [item["label"] for item in items]
        files = attachments(items)
        fingerprint = digest({"alternatives": items, "audiences": ids, "question": text})
        deadline = self.clock() + timeout_seconds

        name = study_name(self.source, fingerprint)
        study = self._retry(
            deadline,
            lambda: self.client.data(
                "POST",
                "/api/v1/studies",
                key=stage_key(request, "study"),
                body={"name": name, "audienceIds": ids, "isLinkSharingEnabled": False},
            ),
        )
        study_id = uuid_text(study.get("id"), "Study ID")
        if study.get("name") is not None and study.get("name") not in study_names(self.source, fingerprint):
            raise MindsError("This request ID was used for different inputs. Use a new request ID.")

        body = {
            "question": text,
            "audienceIds": ids,
            "attachments": files,
            "response": {"type": "categorical", "categoricalOptions": labels},
            "responseMode": "stream",
            "clientRequestId": stage_key(request, "ask"),
        }
        output, replies = self._retry(deadline, lambda: self._ask(study_id, body, reasons, deadline))
        return {
            "requestId": request,
            "studyId": study_id,
            "reviewUrl": review_url(study_id),
            "question": question.strip(),
            "labels": labels,
            "audiences": rank(output, labels, ids, replies),
            "interpretation": INTERPRETATION,
        }

    def _ask(self, study_id: str, body: dict, reasons: bool, deadline: float) -> tuple[dict, list[dict]]:
        """Follow the ask stream to the saved result, then optionally to its example replies."""
        output, replies = None, []
        try:
            for event in self.client.events(f"/api/v1/studies/{study_id}/ask", body=body):
                kind = event.get("type")
                if self.clock() >= deadline:
                    if output is not None:
                        break  # Keep the saved result; skip the remaining replies.
                    raise MindsError(
                        "Minds is still answering. Retry the same request ID to collect the result.",
                        retryable=True,
                    )
                if kind == "result":
                    output = event.get("outputData")
                    if not reasons:
                        break
                elif kind == "answer" and isinstance(event.get("answer"), str):
                    if event.get("responseStatus") != "declined":
                        replies.append({key: event.get(key) for key in ("mindId", "audienceId", "answer")})
                elif kind == "done":
                    if output is None and event.get("cancelled"):
                        raise MindsError("The question was cancelled in Minds. Use a new request ID.")
                    break
                elif kind == "error":
                    if output is not None:
                        break  # The result is saved; only later replies or the summary failed.
                    data = event.get("data") if isinstance(event.get("data"), dict) else {}
                    status = event.get("statusCode") if isinstance(event.get("statusCode"), int) else 500
                    error = http_error(status, safe_code(data))
                    error.retryable = error.retryable or data.get("retryable") is True
                    raise error
                elif kind == "receipt":
                    raise MindsError(
                        "Minds queued the question instead of answering now. Retry the same request ID.",
                        retryable=True,
                    )
        except MindsError:
            if output is None:
                raise
        if output is None:
            raise MindsError(
                "The Minds stream ended before the result. Retry the same request ID.", retryable=True
            )
        return output, replies

    def _retry(self, deadline: float, call):
        for attempt in range(MAX_ATTEMPTS):
            try:
                return call()
            except MindsError as error:
                wait = min(2**attempt * 2, 30)
                if not error.retryable or attempt == MAX_ATTEMPTS - 1 or self.clock() + wait >= deadline:
                    raise
                self.sleep(wait)
        raise AssertionError("unreachable")


def run_preference(
    alternatives,
    question: str,
    audience_ids,
    *,
    context: str = "",
    request_id: str | None = None,
    timeout_seconds: int = 900,
    reasons: bool = True,
    source: str = "API",
    api_key: str | None = None,
    host_seed: str | None = None,
    key_hint: str | None = None,
) -> dict:
    """Convenience entry point used by the fal, Modal and Replicate adapters."""
    client = MindsClient(api_key, key_hint=key_hint)
    return Preference(client, source=source).run(
        alternatives,
        question,
        audience_ids,
        context=context,
        request=request_id,
        host_seed=host_seed,
        timeout_seconds=timeout_seconds,
        reasons=reasons,
    )
