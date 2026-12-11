"""Whose Minds key a call uses, and how errors look over HTTP. The key is never logged or returned.

Private mode (the default): the deployer's MINDS_API_KEY secret, unless the caller sends their own
key in the X-Minds-Api-Key header.

Public mode (one shared deployment for many callers, or MINDS_REQUIRE_CALLER_KEY=1): every call must
carry the caller's own key in the X-Minds-Api-Key header. The deployer's secret is never read.
The key travels in a header, never in the JSON body, because hosts keep request bodies in the
deployer's request history.
"""

import os

from .client import MindsError

CALLER_KEY_HEADER = "X-Minds-Api-Key"
MAX_KEY_LENGTH = 512


def public_mode(force: bool = False) -> bool:
    """Fails closed: any value except empty, 0, false, no or off turns public mode on."""
    value = os.environ.get("MINDS_REQUIRE_CALLER_KEY", "").strip().lower()
    return force or value not in ("", "0", "false", "no", "off")


def caller_key(headers, *, public: bool) -> str | None:
    """The key for this call: the caller's header, else None (deployer secret) in private mode only."""
    value = None
    for name, item in (headers or {}).items():
        if name.lower() == CALLER_KEY_HEADER.lower():
            value = item
            break
    if value is not None:
        value = value.strip()
        if not value or len(value) > MAX_KEY_LENGTH or any(ch.isspace() for ch in value):
            raise MindsError(f"The {CALLER_KEY_HEADER} header must hold one Minds API key.", status=401)
        return value
    if public:
        raise MindsError(
            f"Send your own Minds API key in the {CALLER_KEY_HEADER} header "
            "(Minds, Settings, API Keys). This app never uses a shared key.",
            status=401,
        )
    return None


CALLER_KEY_HINT = f"the {CALLER_KEY_HEADER} header"


def validation_errors(errors) -> list[dict]:
    """Request validation errors without the submitted values, so a key in a body is never echoed."""
    return [
        {
            "loc": [str(part) for part in error.get("loc", ())],
            "msg": error.get("msg"),
            "type": error.get("type"),
        }
        for error in errors
    ]


def http_status(error: MindsError) -> int:
    """Transient errors are 503 (retry with the request ID); the rest are for the caller to fix."""
    if error.retryable:
        return 503
    if error.status in (401, 402, 403):
        return error.status
    return 400


def error_detail(error: MindsError) -> dict:
    return {
        "message": str(error),
        "mindsStatus": error.status or None,
        "code": error.code or None,
        "retryable": error.retryable,
        "requestId": error.request_id or None,
    }
