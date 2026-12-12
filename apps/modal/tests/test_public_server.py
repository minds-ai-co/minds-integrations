"""The public Modal server: caller key only, never the deployer's. Never contacts Modal."""

import http.client
import os
import socket
import time
import unittest
from unittest import mock

import minds_preference

try:
    from fastapi.testclient import TestClient

    import public_server
except ImportError:  # pragma: no cover - the CI job installs modal and fastapi
    if os.environ.get("MINDS_REQUIRE_SDK"):
        raise
    public_server = None

KEY = "caller-key-not-a-secret"
BODY = {
    "alternatives": ["https://x.example/a.png", "Buy now"],
    "question": "Which one?",
    "audience_ids": ["10000000-0000-4000-8000-0000000000a1"],
}
RESULT = {"requestId": "r", "studyId": "s", "audiences": []}


@unittest.skipIf(public_server is None, "modal or fastapi not installed")
class PublicServerTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(public_server.create_api())
        # Any real network call is a test bug.
        guard = mock.patch.object(
            minds_preference.client.requests.Session, "request", side_effect=AssertionError("network")
        )
        guard.start()
        self.addCleanup(guard.stop)

    def test_server_has_no_secret_attached(self):
        function = public_server.PublicPreferenceServer._get_service_function()
        self.assertEqual(function._spec_.secrets, [])

    def test_calls_without_the_header_are_refused_even_with_a_deployer_key_present(self):
        with (
            mock.patch.dict(os.environ, {"MINDS_API_KEY": "deployer-key-not-a-secret"}),
            mock.patch.object(minds_preference, "run_preference") as run,
        ):
            response = self.client.post("/", json=BODY)
        self.assertEqual(response.status_code, 401)
        self.assertIn("X-Minds-Api-Key", response.json()["detail"]["message"])
        run.assert_not_called()

    def test_header_key_is_used_and_never_echoed(self):
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            response = self.client.post("/", json=BODY, headers={"X-Minds-Api-Key": KEY})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), RESULT)
        self.assertEqual(run.call_args.kwargs["api_key"], KEY)
        self.assertEqual(run.call_args.kwargs["source"], "Modal")
        self.assertIn("X-Minds-Api-Key", run.call_args.kwargs["key_hint"])
        self.assertNotIn(KEY, response.text)

    def test_body_key_and_bad_timeouts_are_refused(self):
        with mock.patch.object(minds_preference, "run_preference") as run:
            for body in ({**BODY, "minds_api_key": KEY}, {**BODY, "timeout_seconds": 5000}):
                response = self.client.post("/", json=body, headers={"X-Minds-Api-Key": KEY})
                self.assertEqual(response.status_code, 400)
                self.assertNotIn(KEY, response.text)
        run.assert_not_called()

    def test_a_body_that_is_not_an_object_is_refused_without_echoing_it(self):
        for body in (KEY, [KEY]):
            response = self.client.post("/", json=body, headers={"X-Minds-Api-Key": KEY})
            self.assertEqual(response.status_code, 422)
            self.assertNotIn(KEY, response.text)

    def test_minds_errors_map_to_http_with_the_request_id(self):
        error = minds_preference.MindsError("busy. Request ID: rid.", status=429, retryable=True)
        error.request_id = "rid"
        with mock.patch.object(minds_preference, "run_preference", side_effect=error):
            response = self.client.post("/", json=BODY, headers={"X-Minds-Api-Key": KEY})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["requestId"], "rid")


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@unittest.skipIf(public_server is None, "modal or fastapi not installed")
class StartupTests(unittest.TestCase):
    """`start()` returns only when the server listens, so Modal never routes to a deaf container."""

    def test_returns_only_once_the_port_accepts_requests(self):
        port = free_port()
        server = public_server.serve_in_background(public_server.create_api(), port)
        self.addCleanup(setattr, server, "should_exit", True)
        # No retry and no sleep: the very first request right after start() must succeed.
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("GET", "/health")
        response = connection.getresponse()
        self.assertEqual((response.status, response.read()), (200, b'{"ok":true}'))
        connection.close()

    def test_fails_fast_when_the_server_cannot_bind(self):
        with socket.socket() as taken:
            taken.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            taken.bind(("0.0.0.0", 0))
            taken.listen()
            began = time.monotonic()
            with self.assertRaisesRegex(RuntimeError, "stopped before listening"):
                public_server.serve_in_background(
                    public_server.create_api(), taken.getsockname()[1], timeout=10
                )
        self.assertLess(time.monotonic() - began, 5)

    def test_gives_up_with_a_clear_error_when_the_server_never_listens(self):
        import uvicorn

        with mock.patch.object(uvicorn.Server, "run", lambda self: time.sleep(5)):
            with self.assertRaisesRegex(RuntimeError, "did not listen on port 1 within 0.2 s"):
                public_server.serve_in_background(public_server.create_api(), 1, timeout=0.2)


if __name__ == "__main__":
    unittest.main()
