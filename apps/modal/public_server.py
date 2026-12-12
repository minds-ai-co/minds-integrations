# ---
# cmd: ["modal", "serve", "apps/modal/public_server.py"]
# ---

# # A public Minds audience-preference endpoint where every caller brings their own key

# `audience_preference.py` runs on the deployer's own Minds key. This app is for the other case:
# one deployment that many people call (for example a shared demo). It has **no Modal Secret at
# all**, so it cannot use the deployer's key. Every request must carry the caller's own Minds API
# key in the `X-Minds-Api-Key` header; without it the server answers 401 before calling Minds.

# It runs as a Modal Server, not a web function: Modal proxies Server requests straight to the
# container and does not store their payloads, while web-function inputs are kept for up to 7 days
# (https://modal.com/docs/guide/security). Our code never logs the key, the uvicorn access log is
# off, and the key never appears in a response.

# Cold start: a Modal Server does not queue requests while it has no running container. The
# request that wakes it is answered 503 (observed body: `{"error": "no upstreams available"}`) and
# starts a container (observed: about 3 to 4 s); later requests succeed. Callers retry a 503 with
# a short backoff, reusing the same `request_id`
# (https://modal.com/docs/guide/servers#zero-to-one-scaling).

# ```bash
# PYTHONPATH=packages/minds-preference-python modal deploy apps/modal/public_server.py
# curl -X POST "$URL" -H "X-Minds-Api-Key: $MINDS_API_KEY" -H "Content-Type: application/json" \
#   -d '{"alternatives": ["https://.../a.png", "https://.../b.png"], "question": "Which one?",
#        "audience_ids": ["<minds-audience-id>"]}'
# ```

import threading
import time
from typing import Annotated

import modal

PORT = 8000
# Modal fails a container that does not listen within its startup_timeout (30 s by default); our
# own wait stops earlier so the error names the cause.
STARTUP_WAIT_SECONDS = 25
FIELDS = {
    "alternatives",
    "question",
    "audience_ids",
    "context",
    "request_id",
    "include_reasons",
    "timeout_seconds",
}

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("requests>=2.32.5,<3", "fastapi>=0.115,<1", "uvicorn>=0.30,<1")
    .add_local_python_source("minds_preference")
)
app = modal.App("minds-audience-preference-public", image=image)


def create_api():
    """The HTTP API. Same input and output as the fal app; the key only in the header."""
    import minds_preference
    from fastapi import Body, FastAPI, Request
    from fastapi.exceptions import RequestValidationError
    from fastapi.responses import JSONResponse
    from minds_preference import MindsError
    from minds_preference.keys import (
        CALLER_KEY_HINT,
        caller_key,
        error_detail,
        http_status,
        validation_errors,
    )

    api = FastAPI(title="Minds audience preference", docs_url=None, redoc_url=None, openapi_url=None)

    @api.get("/health")
    def health():
        return {"ok": True}

    @api.exception_handler(RequestValidationError)
    async def without_input(request, exc: RequestValidationError):
        # FastAPI's default handler echoes the submitted body; a key sent there must not come back.
        return JSONResponse({"detail": validation_errors(exc.errors())}, status_code=422)

    @api.post("/")
    def rank(request: Request, payload: Annotated[dict, Body()]):
        try:
            key = caller_key(request.headers, public=True)
            unknown = set(payload) - FIELDS
            if unknown:
                # Also refuses a key put into the body instead of the header.
                raise MindsError(f"Unknown fields: {', '.join(sorted(unknown))[:200]}.")
            timeout = payload.get("timeout_seconds", 900)
            if type(timeout) is not int or not 60 <= timeout <= 1800:
                raise MindsError("timeout_seconds must be an integer from 60 to 1800.")
            return minds_preference.run_preference(
                payload.get("alternatives"),
                payload.get("question") or "",
                payload.get("audience_ids"),
                context=payload.get("context") or "",
                request_id=payload.get("request_id") or None,
                timeout_seconds=timeout,
                reasons=payload.get("include_reasons", True) is not False,
                source="Modal",
                api_key=key,
                key_hint=CALLER_KEY_HINT,
            )
        except MindsError as error:
            return JSONResponse({"detail": error_detail(error)}, status_code=http_status(error))

    return api


def serve_in_background(api, port: int, timeout: float = STARTUP_WAIT_SECONDS):
    """Start uvicorn in a daemon thread and return only once it accepts connections.

    Modal routes requests to a Server container only once its port listens, but before this wait
    `start()` returned immediately: a server that could not start (port taken, error in the app)
    then failed only through Modal's startup timeout, with no error naming the cause. Now the
    container fails at once with a clear error, and readiness coincides with `start()` returning.
    """
    import uvicorn

    config = uvicorn.Config(api, host="0.0.0.0", port=port, access_log=False, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True, name="uvicorn")
    thread.start()
    deadline = time.monotonic() + timeout
    while not server.started:
        if not thread.is_alive():
            raise RuntimeError(f"uvicorn stopped before listening on port {port}.")
        if time.monotonic() >= deadline:
            server.should_exit = True
            raise RuntimeError(f"uvicorn did not listen on port {port} within {timeout:g} s.")
        time.sleep(0.02)
    return server


# No `secrets=`: this app has no Minds key of its own.
@app.server(port=PORT, unauthenticated=True, max_concurrency=20, max_containers=10, scaledown_window=120)
class PublicPreferenceServer:
    @modal.enter()
    def start(self):
        self.server = serve_in_background(create_api(), PORT)
