"""Exercises the fal app through fal's own FastAPI app. Requires the fal SDK (see README)."""

import os
import pickle
import unittest
from unittest import mock

import minds_preference
from minds_preference import MindsError

try:
    from fastapi.testclient import TestClient

    import app as fal_app
except ImportError:  # pragma: no cover - the CI job installs fal and sets MINDS_REQUIRE_SDK
    if os.environ.get("MINDS_REQUIRE_SDK"):
        raise
    fal_app = None

RESULT = {
    "requestId": "20000000-0000-4000-8000-000000000001",
    "studyId": "10000000-0000-4000-8000-0000000000b1",
    "reviewUrl": "https://getminds.ai/?studyId=10000000-0000-4000-8000-0000000000b1",
    "question": "Which one?",
    "labels": ["Option 1", "Option 2"],
    "audiences": [
        {
            "audienceId": "10000000-0000-4000-8000-0000000000a1",
            "audience": "Test Audience",
            "respondents": 5,
            "declined": 0,
            "ranking": [
                {"label": "Option 2", "index": 1, "votes": 3, "share": 0.6, "rank": 1},
                {"label": "Option 1", "index": 0, "votes": 2, "share": 0.4, "rank": 2},
            ],
            "winners": [1],
            "reasons": [{"choice": "Option 2", "text": "Clearer."}],
            "confidence": None,
        }
    ],
    "interpretation": "Estimated preference among these alternatives; not measured ad performance.",
}
BODY = {
    "alternatives": [{"url": "https://v3.fal.media/files/a.png"}, {"text": "Buy now", "label": "Copy"}],
    "question": "Which one?",
    "audience_ids": ["10000000-0000-4000-8000-0000000000a1"],
}


@unittest.skipIf(fal_app is None, "fal SDK not installed")
class FalAppTests(unittest.TestCase):
    def setUp(self):
        # Entering the client runs fal's lifespan, which sets up the per-request context.
        self.client = TestClient(fal_app.MindsAudiencePreference(_allow_init=True)._build_app())
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def test_app_is_a_small_cpu_forwarder_with_the_shared_core(self):
        cls = fal_app.MindsAudiencePreference
        self.assertEqual(cls.machine_type, "XS")
        self.assertEqual(cls.local_python_modules, ["minds_preference"])
        self.assertEqual(cls.requirements, ["requests>=2.32.5,<3"])

    def test_forwards_inputs_and_returns_the_preference_contract(self):
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            response = self.client.post("/", json=BODY)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), RESULT)
        args, kwargs = run.call_args
        self.assertEqual(
            args[0], [{"url": "https://v3.fal.media/files/a.png"}, {"text": "Buy now", "label": "Copy"}]
        )
        self.assertEqual(kwargs["source"], "fal")
        self.assertTrue(kwargs["reasons"])
        self.assertIsNone(kwargs["request_id"])

    def test_fal_request_id_seeds_the_retry_identity(self):
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            self.client.post("/", json=BODY, headers={"x-fal-request-id": "fal-req-123"})
        self.assertEqual(run.call_args.kwargs["host_seed"], "fal-req-123")

    def test_minds_errors_become_http_errors_with_the_retry_request_id(self):
        cases = (
            (MindsError("x", status=422, code="ATTACHMENT_PROCESSING_FAILED"), 400),
            (MindsError("x", status=401), 401),
            (MindsError("x", status=402), 402),
            (MindsError("x", status=503, retryable=True), 503),
        )
        for error, status in cases:
            error.request_id = RESULT["requestId"]
            with (
                self.subTest(status=status),
                mock.patch.object(minds_preference, "run_preference", side_effect=error),
            ):
                response = self.client.post("/", json=BODY)
            self.assertEqual(response.status_code, status)
            self.assertEqual(response.json()["detail"]["requestId"], RESULT["requestId"])

    def test_input_limits_are_enforced_before_calling_minds(self):
        with mock.patch.object(minds_preference, "run_preference") as run:
            for body in (
                {**BODY, "alternatives": BODY["alternatives"][:1]},
                {**BODY, "audience_ids": []},
                {**BODY, "timeout_seconds": 5},
            ):
                self.assertEqual(self.client.post("/", json=body).status_code, 422)
        run.assert_not_called()


@unittest.skipIf(fal_app is None, "fal SDK not installed")
class PublicModeTests(unittest.TestCase):
    KEY = "caller-key-not-a-secret"

    def client(self, cls):
        client = TestClient(cls(_allow_init=True)._build_app())
        client.__enter__()
        self.addCleanup(client.__exit__, None, None, None)
        return client

    def test_public_app_refuses_calls_without_the_caller_key_and_never_uses_the_secret(self):
        client = self.client(fal_app.MindsAudiencePreferencePublic)
        with (
            mock.patch.dict(os.environ, {"MINDS_API_KEY": "deployer-key-not-a-secret"}),
            mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run,
        ):
            response = client.post("/", json=BODY)
        self.assertEqual(response.status_code, 401)
        self.assertIn("X-Minds-Api-Key", response.json()["detail"]["message"])
        run.assert_not_called()

    def test_public_app_uses_only_the_header_key(self):
        client = self.client(fal_app.MindsAudiencePreferencePublic)
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            response = client.post("/", json=BODY, headers={"X-Minds-Api-Key": self.KEY})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(run.call_args.kwargs["api_key"], self.KEY)
        self.assertNotIn(self.KEY, response.text)

    def test_a_key_in_the_json_body_is_rejected(self):
        client = self.client(fal_app.MindsAudiencePreferencePublic)
        with mock.patch.object(minds_preference, "run_preference") as run:
            response = client.post(
                "/", json={**BODY, "minds_api_key": self.KEY}, headers={"X-Minds-Api-Key": self.KEY}
            )
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(self.KEY, response.text)
        run.assert_not_called()

    def test_public_class_has_its_own_name_public_auth_and_no_secrets(self):
        cls = fal_app.MindsAudiencePreferencePublic
        self.assertNotEqual(cls.app_name, fal_app.MindsAudiencePreference.app_name)
        self.assertEqual(cls.app_auth, "public")
        self.assertEqual(cls.secrets, [])
        self.assertEqual(cls.host_kwargs.get("secrets"), [])

    def test_private_app_uses_the_secret_unless_the_caller_sends_a_key(self):
        client = self.client(fal_app.MindsAudiencePreference)
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            client.post("/", json=BODY)
            self.assertIsNone(run.call_args.kwargs["api_key"])
            client.post("/", json=BODY, headers={"X-Minds-Api-Key": self.KEY})
            self.assertEqual(run.call_args.kwargs["api_key"], self.KEY)

    def test_environment_flag_makes_the_private_app_public(self):
        client = self.client(fal_app.MindsAudiencePreference)
        with (
            mock.patch.dict(os.environ, {"MINDS_REQUIRE_CALLER_KEY": "1"}),
            mock.patch.object(minds_preference, "run_preference") as run,
        ):
            self.assertEqual(client.post("/", json=BODY).status_code, 401)
        with (
            mock.patch.dict(os.environ, {"MINDS_REQUIRE_CALLER_KEY": "true"}),
            mock.patch.object(minds_preference, "run_preference") as run,
        ):
            self.assertEqual(client.post("/", json=BODY).status_code, 401)
        run.assert_not_called()


class ErrorTransportTests(unittest.TestCase):
    def test_errors_keep_status_and_request_id_across_processes(self):
        error = MindsError("m", status=429, code="BUSY", retryable=True)
        error.request_id = "rid"
        copy = pickle.loads(pickle.dumps(error))
        self.assertEqual(
            (str(copy), copy.status, copy.code, copy.retryable, copy.request_id),
            ("m", 429, "BUSY", True, "rid"),
        )


if __name__ == "__main__":
    unittest.main()
