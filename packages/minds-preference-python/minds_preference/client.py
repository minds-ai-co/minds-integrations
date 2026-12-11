"""Fixed-origin transport. Credentials never enter inputs, outputs or error messages."""

import json
import os
import re
from collections.abc import Iterator
from urllib.parse import urlsplit

import requests

ORIGIN = "https://getminds.ai"
USER_AGENT = "minds-preference-python/0.1.0"
# Read timeout between bytes. The ask stream sends a heartbeat comment every 15 seconds.
TIMEOUT = (15, 120)
RETRYABLE_STATUS = {429, 502, 503, 504}
_CODE = re.compile(r"^[A-Z][A-Z0-9_]{1,63}$")

GUIDANCE = {
    400: "Minds rejected the request. Check the alternatives, question and Audience IDs.",
    401: "Check the MINDS_API_KEY secret (Minds Settings, API Keys).",
    402: "Review this account's plan and allowances in Minds.",
    403: "Check access to the Audiences and the account's plan allowances in Minds.",
    404: "The Study or an Audience was not found for this API key.",
    409: "Minds could not run this question as asked (for example no Mind can answer, or it was "
    "cancelled). Open the Study in Minds before retrying.",
    413: "An attachment exceeds the Minds size limit.",
    422: "Minds could not read an attachment. Use a public HTTPS image or video URL.",
    429: "Minds is busy. Retry the same request ID later.",
}


class MindsError(RuntimeError):
    def __init__(self, message: str, *, status: int = 0, code: str = "", retryable: bool = False):
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable
        self.request_id = ""

    def __reduce__(self):
        # Keep status, code and retry identity when the error crosses a process boundary (Modal).
        return (_restore, (str(self), self.status, self.code, self.retryable, self.request_id))


def _restore(message, status, code, retryable, request_id):
    error = MindsError(message, status=status, code=code, retryable=retryable)
    error.request_id = request_id
    return error


def safe_code(data) -> str:
    """Only a short upper-case error code from Minds is surfaced, never free text."""
    if not isinstance(data, dict):
        return ""
    for key in ("code", "errorCode"):
        value = data.get(key)
        if isinstance(value, str) and _CODE.match(value):
            return value
    return ""


def http_error(status: int, code: str = "", *, key_hint: str | None = None) -> MindsError:
    guidance = GUIDANCE.get(status, "Open the saved Study in Minds, then retry the same request ID.")
    if status == 401 and key_hint:
        guidance = f"Check the Minds API key in {key_hint} (Minds, Settings, API Keys)."
    suffix = f" ({code})" if code else ""
    return MindsError(
        f"Minds returned HTTP {status}{suffix}. {guidance}",
        status=status,
        code=code,
        retryable=status in RETRYABLE_STATUS or status >= 500,
    )


class MindsClient:
    """Bearer-authenticated client pinned to https://getminds.ai/api/v1.

    ``origin`` exists only for Minds' own staging measurements; host adapters never pass it.
    """

    def __init__(
        self, api_key: str | None = None, *, session=None, origin: str = ORIGIN, key_hint: str | None = None
    ):
        key = api_key if api_key is not None else os.environ.get("MINDS_API_KEY", "")
        if not key or key != key.strip() or any(ch in key for ch in "\r\n"):
            raise MindsError("Set the MINDS_API_KEY secret to a Minds API key before calling Minds.")
        self._key = key
        self._origin = origin
        self._key_hint = key_hint
        self._session = session or requests.Session()

    def _url(self, path: str) -> str:
        parsed = urlsplit(path)
        if parsed.scheme or parsed.netloc or parsed.fragment or not parsed.path.startswith("/api/v1/"):
            raise MindsError("Minds requests must use an authenticated Minds API v1 path.")
        return self._origin + path

    def _send(self, method: str, path: str, *, body, key, accept: str, stream: bool):
        headers = {
            "Authorization": f"Bearer {self._key}",
            "Accept": accept,
            "User-Agent": USER_AGENT,
        }
        if key:
            headers["Idempotency-Key"] = key
        try:
            return self._session.request(
                method,
                self._url(path),
                headers=headers,
                json=body,
                timeout=TIMEOUT,
                allow_redirects=False,
                stream=stream,
            )
        except requests.RequestException:
            # Never echo exception strings: they can contain URLs and headers.
            raise MindsError(
                "Minds could not be reached. Retry the same request ID to resume safely.",
                retryable=True,
            ) from None

    def _error(self, response) -> MindsError:
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        data = payload.get("data") if isinstance(payload, dict) else None
        return http_error(
            response.status_code, safe_code(data) or safe_code(payload), key_hint=self._key_hint
        )

    def data(self, method: str, path: str, *, body=None, key: str | None = None) -> dict:
        response = self._send(method, path, body=body, key=key, accept="application/json", stream=False)
        if not 200 <= response.status_code < 300:
            raise self._error(response)
        try:
            value = response.json()
        except ValueError:
            raise MindsError("Minds returned an unreadable response.", retryable=True) from None
        if not isinstance(value, dict):
            raise MindsError("Minds returned an unexpected API receipt.")
        return value["data"] if isinstance(value.get("data"), dict) else value

    def events(self, path: str, *, body: dict) -> Iterator[dict]:
        """POST and yield the JSON payload of each Server-Sent Event."""
        response = self._send("POST", path, body=body, key=None, accept="text/event-stream", stream=True)
        try:
            if not 200 <= response.status_code < 300:
                raise self._error(response)
            if "text/event-stream" not in response.headers.get("content-type", ""):
                # A durable JSON receipt (202 queued) instead of a stream.
                try:
                    payload = response.json()
                except ValueError:
                    payload = None
                yield {"type": "receipt", "status": response.status_code, "receipt": payload}
                return
            data: list[str] = []
            buffer = b""
            try:
                # Split on \n only: answer text may contain U+2028 and similar characters that
                # str.splitlines() would treat as line breaks inside one JSON event.
                for chunk in response.iter_content(chunk_size=None):
                    buffer += chunk
                    *lines, buffer = buffer.split(b"\n")
                    for raw in lines:
                        line = raw.rstrip(b"\r").decode("utf-8", errors="replace")
                        if line.startswith(":"):
                            yield {"type": "heartbeat"}
                        elif line == "":
                            if data:
                                yield _decode("\n".join(data))
                                data = []
                        elif line.startswith("data:"):
                            data.append(line[5:].lstrip(" "))
                if buffer.startswith(b"data:"):
                    data.append(buffer[5:].decode("utf-8", errors="replace").strip())
                if data:
                    yield _decode("\n".join(data))
            except requests.RequestException:
                raise MindsError(
                    "The Minds stream was interrupted. Retry the same request ID to keep following it.",
                    retryable=True,
                ) from None
        finally:
            response.close()


def _decode(text: str) -> dict:
    try:
        value = json.loads(text)
    except ValueError:
        raise MindsError("Minds sent an unreadable stream event.", retryable=True) from None
    if not isinstance(value, dict):
        raise MindsError("Minds sent an unexpected stream event.", retryable=True)
    return value
