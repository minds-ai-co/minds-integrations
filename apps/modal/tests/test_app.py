"""Checks the Modal app definition with the real Modal SDK, without contacting Modal."""

import os
import unittest
from unittest import mock

import minds_preference

try:
    import audience_preference as modal_app
except ImportError:  # pragma: no cover - the CI job installs modal and sets MINDS_REQUIRE_SDK
    if os.environ.get("MINDS_REQUIRE_SDK"):
        raise
    modal_app = None

RESULT = {
    "requestId": "r",
    "studyId": "s",
    "reviewUrl": "https://getminds.ai/?studyId=s",
    "question": "q",
    "labels": ["Calm", "Bold"],
    "audiences": [
        {
            "audienceId": "a",
            "audience": "Test Audience",
            "respondents": 5,
            "declined": 0,
            "ranking": [
                {"label": "Bold", "index": 1, "votes": 3, "share": 0.6, "rank": 1},
                {"label": "Calm", "index": 0, "votes": 2, "share": 0.4, "rank": 2},
            ],
            "winners": [1],
            "reasons": [{"choice": "Bold", "text": "Stands out."}],
            "confidence": None,
        }
    ],
    "interpretation": "Estimated preference among these alternatives; not measured ad performance.",
}


@unittest.skipIf(modal_app is None, "modal SDK not installed")
class ModalAppTests(unittest.TestCase):
    def test_function_uses_the_customer_secret_and_one_app(self):
        self.assertEqual(modal_app.app.name, "minds-audience-preference")
        secrets = modal_app.rank_alternatives._spec_.secrets
        self.assertEqual(len(secrets), 1)
        self.assertIn("minds-api-key", repr(secrets[0]))
        self.assertEqual(modal_app.rank_alternatives._spec_.gpus, None)

    def test_function_forwards_to_the_shared_core(self):
        with mock.patch.object(minds_preference, "run_preference", return_value=RESULT) as run:
            result = modal_app.rank_alternatives.local(
                ["https://x.example/a.png", "Buy now"], "Which one?", ["a"], request_id="r"
            )
        self.assertEqual(result, RESULT)
        args, kwargs = run.call_args
        self.assertEqual(args, (["https://x.example/a.png", "Buy now"], "Which one?", ["a"]))
        self.assertEqual(kwargs["source"], "Modal")
        self.assertEqual(kwargs["request_id"], "r")
        self.assertTrue(kwargs["reasons"])
        self.assertIn("host_seed", kwargs)

    def test_timeout_beyond_the_function_limit_is_refused(self):
        with mock.patch.object(minds_preference, "run_preference") as run:
            with self.assertRaises(minds_preference.MindsError):
                modal_app.rank_alternatives.local(["a", "b"], "q", ["a"], timeout_seconds=5000)
        run.assert_not_called()

    def test_local_entrypoint_prints_ranking_and_keeps_a_retry_id(self):
        calls = []

        def remote(*args, **kwargs):
            calls.append((args, kwargs))
            return RESULT

        with (
            mock.patch.object(modal_app.rank_alternatives, "remote", side_effect=remote),
            mock.patch("builtins.print") as printed,
        ):
            modal_app.main.info.raw_f(audience_ids="a, b")
        args, kwargs = calls[0]
        self.assertEqual(args[0], modal_app.DEFAULT_ALTERNATIVES)
        self.assertEqual(args[2], ["a", "b"])
        self.assertTrue(kwargs["request_id"])
        output = "\n".join(str(call.args[0]) for call in printed.call_args_list)
        self.assertIn("Bold", output)
        self.assertIn(RESULT["reviewUrl"], output)


if __name__ == "__main__":
    unittest.main()
