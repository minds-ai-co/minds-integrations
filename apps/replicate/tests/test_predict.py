"""Checks the Cog predictor with the real cog package, without building or pushing an image."""

import os
import unittest
from unittest import mock

import minds_preference
from minds_preference import MindsError

try:
    from cog import Secret
    from cog._inspector import create_predictor

    import predict
except ImportError:  # pragma: no cover - the CI job installs cog and sets MINDS_REQUIRE_SDK
    if os.environ.get("MINDS_REQUIRE_SDK"):
        raise
    predict = None

KEY = "test-key-not-a-secret"
RESULT = {"requestId": "r", "studyId": "s", "audiences": []}


def call(**overrides):
    values = {
        "alternatives": ["https://replicate.delivery/a.png", "Buy now"],
        "audience_ids": ["10000000-0000-4000-8000-0000000000a1"],
        "minds_api_key": Secret(KEY),
        "question": "Which one?",
        "labels": "",
        "context": "",
        "request_id": "",
        "include_reasons": True,
        "timeout_seconds": 900,
        **overrides,
    }
    return predict.Predictor().predict(**values)


@unittest.skipIf(predict is None, "cog not installed")
class PredictorTests(unittest.TestCase):
    def test_schema_takes_the_key_as_a_secret_and_returns_json(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with mock.patch("sys.path", [here, *__import__("sys").path]):
            info = create_predictor("predict", "Predictor")
        self.assertEqual(info.inputs["minds_api_key"].type.primitive.name, "SECRET")
        self.assertEqual(info.inputs["alternatives"].type.repetition.name, "REPEATED")
        self.assertEqual(info.output.type.name, "ANY")

    def test_forwards_urls_texts_labels_and_the_secret_key(self):
        with mock.patch.object(predict, "run_preference", return_value=RESULT) as run:
            self.assertEqual(call(labels='["Image", "Copy"]', request_id="rid"), RESULT)
        args, kwargs = run.call_args
        self.assertEqual(
            args[0],
            [
                {"url": "https://replicate.delivery/a.png", "label": "Image"},
                {"text": "Buy now", "label": "Copy"},
            ],
        )
        self.assertEqual(kwargs["api_key"], KEY)
        self.assertEqual(kwargs["source"], "Replicate")
        self.assertEqual(kwargs["request_id"], "rid")

    def test_labels_one_per_line_and_defaults(self):
        self.assertEqual(predict.parse_labels("A\nB", 2), ["A", "B"])
        self.assertEqual(predict.parse_labels("", 2), [None, None])
        for text in ("A", '["A"]', "[broken"):
            with self.subTest(text=text), self.assertRaises(MindsError):
                predict.parse_labels(text, 2)

    def test_http_strings_are_urls_so_the_core_refuses_them(self):
        self.assertEqual(predict.to_alternatives(["http://x/a.png"], [None]), [{"url": "http://x/a.png"}])

    def test_errors_fail_the_prediction_without_the_key(self):
        error = MindsError("Minds returned HTTP 401. Request ID: rid.", status=401)
        with mock.patch.object(predict, "run_preference", side_effect=error):
            with self.assertRaises(RuntimeError) as caught:
                call()
        self.assertNotIn(KEY, str(caught.exception))
        self.assertIn("Request ID: rid", str(caught.exception))

    def test_invalid_input_fails_in_the_real_core_before_any_request(self):
        with mock.patch.object(minds_preference.client.requests, "Session") as session:
            session.return_value.request.side_effect = AssertionError("must not be reached")
            with self.assertRaisesRegex(RuntimeError, "2-20 alternatives"):
                call(alternatives=["https://x/a.png"])

    def test_missing_key_names_the_replicate_input_and_pasted_newlines_are_trimmed(self):
        with self.assertRaisesRegex(RuntimeError, "minds_api_key"):
            call(minds_api_key=Secret(""))
        with mock.patch.object(predict, "run_preference", return_value=RESULT) as run:
            call(minds_api_key=Secret(KEY + "\n"))
        self.assertEqual(run.call_args.kwargs["api_key"], KEY)

    def test_never_falls_back_to_a_deployer_key_in_the_environment(self):
        with (
            mock.patch.dict(os.environ, {"MINDS_API_KEY": "deployer-key-not-a-secret"}),
            mock.patch.object(predict, "run_preference") as run,
        ):
            with self.assertRaisesRegex(RuntimeError, "minds_api_key"):
                call(minds_api_key=None)
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
