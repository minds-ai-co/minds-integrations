"""The ComfyUI 'Minds · Audience Preferences' contract for URL and text alternatives."""

import hashlib
import json
import re
import uuid
from urllib.parse import urlsplit

from .client import MindsError

MIN_ALTERNATIVES = 2
MAX_ALTERNATIVES = 20
MAX_AUDIENCES = 100
MAX_TEXT = 20000
MAX_INSTRUMENT = 2000
MEDIA_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
}
EXTENSIONS = {mime: suffix[1:] for suffix, mime in reversed(MEDIA_TYPES.items())}


def digest(value) -> str:
    text = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(text.encode()).hexdigest()


def uuid_text(value, what: str = "ID") -> str:
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        raise MindsError(f"Use a valid UUID for each {what}.") from None


def request_id(value: str | None, host_seed: str | None = None) -> str:
    """The caller's ID, else one derived from the host's own call ID (stable across host retries)."""
    if value:
        return uuid_text(value, "request ID")
    if host_seed:
        return str(uuid.uuid5(uuid.NAMESPACE_URL, f"minds-preference:{host_seed}"))
    return str(uuid.uuid4())


def stage_key(request: str, stage: str) -> str:
    """Stable per-request identity for each server-side step, so a retry never repeats work."""
    return str(uuid.uuid5(uuid.UUID(request), stage))


def audience_ids(values) -> list[str]:
    if isinstance(values, str):
        values = values.split(",")
    ids = [uuid_text(item.strip(), "Audience ID") for item in values or [] if str(item).strip()]
    if not 1 <= len(ids) <= MAX_AUDIENCES or len(ids) != len(set(ids)):
        raise MindsError(f"Choose 1-{MAX_AUDIENCES} distinct Audience IDs.")
    return ids


def media_type(url: str, declared: str | None) -> str:
    if declared:
        if not isinstance(declared, str) or not declared.startswith(("image/", "video/")):
            raise MindsError("mime_type must be an image/* or video/* type.")
        return declared
    path = urlsplit(url).path.lower()
    for suffix, mime in MEDIA_TYPES.items():
        if path.endswith(suffix):
            return mime
    raise MindsError("Set mime_type for media URLs without a known image or video file extension.")


def alternatives(values) -> list[dict]:
    """Normalize generated alternatives: each is a public HTTPS image/video URL or a text."""
    if not isinstance(values, list) or not MIN_ALTERNATIVES <= len(values) <= MAX_ALTERNATIVES:
        raise MindsError(f"Supply {MIN_ALTERNATIVES}-{MAX_ALTERNATIVES} alternatives.")
    result = []
    for index, value in enumerate(values):
        if isinstance(value, str):
            # Anything that looks like a link is a URL (and must be HTTPS), never silently text.
            value = (
                {"url": value} if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", value.strip()) else {"text": value}
            )
        if not isinstance(value, dict):
            raise MindsError("Each alternative is a URL, a text, or an object with url or text.")
        value = {key: item for key, item in value.items() if item not in (None, "")}
        label = value.get("label") or f"Option {index + 1}"
        if not isinstance(label, str) or not label.strip() or len(label) > 200:
            raise MindsError("Each alternative label must be 1-200 characters.")
        label = label.strip()
        extra = set(value) - {"label", "url", "mime_type", "mimeType", "text"}
        if extra or ("url" in value) == ("text" in value):
            raise MindsError("Each alternative needs exactly one of url or text (plus optional label).")
        if "text" in value:
            text = value["text"]
            if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
                raise MindsError(f"Each text alternative must contain 1-{MAX_TEXT} characters.")
            result.append({"label": label, "kind": "text", "text": text})
            continue
        url = value["url"]
        parsed = urlsplit(url) if isinstance(url, str) else None
        if (
            parsed is None
            or len(url) > 4096
            or parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.fragment
        ):
            raise MindsError("Use public HTTPS media URLs without embedded login details.")
        mime = media_type(url, value.get("mime_type") or value.get("mimeType"))
        result.append({"label": label, "kind": "url", "url": url, "mimeType": mime})
    labels = [item["label"].casefold() for item in result]
    if len(set(labels)) != len(labels):
        raise MindsError("Give every alternative a distinct label.")
    return result


def instrument(question: str, context: str, items: list[dict]) -> str:
    """Same authored text as the ComfyUI node: context, one reference per alternative, question."""
    if not isinstance(question, str) or not question.strip():
        raise MindsError("Supply one preference question.")
    references = [
        f"{item['label']}: {item['text']}"
        if item["kind"] == "text"
        else f"{item['label']}: attached creative {index + 1}"
        for index, item in enumerate(items)
    ]
    text = "\n\n".join(
        part for part in ((context or "").strip(), "\n".join(references), question.strip()) if part
    )
    if len(text) > MAX_INSTRUMENT:
        raise MindsError(
            f"The question, context, labels and text alternatives must fit {MAX_INSTRUMENT} characters."
        )
    return text


def attachments(items: list[dict]) -> list[dict]:
    result = []
    for index, item in enumerate(items):
        if item["kind"] == "url":
            extension = EXTENSIONS.get(item["mimeType"], item["mimeType"].split("/")[0])
            result.append(
                {"url": item["url"], "name": f"creative-{index + 1}.{extension}", "type": item["mimeType"]}
            )
    return result
