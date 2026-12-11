import unittest
import uuid

import requests
from fakes import AUDIENCE, AUDIENCE_2, MIND, STUDY, Response, Session, forecast_events, study

from minds_preference.client import MindsClient, MindsError
from minds_preference.contract import alternatives, audience_ids, instrument
from minds_preference.preference import Preference, rank, study_name

REQUEST = "20000000-0000-4000-8000-000000000001"
IMAGES = ["https://v3.fal.media/files/a.png", "https://v3.fal.media/files/b.jpg"]
KEY = "test-key-not-a-secret"


def engine(session):
    clock = iter(range(0, 10_000, 1))
    return Preference(
        MindsClient(KEY, session=session), source="test", sleep=lambda _: None, clock=lambda: next(clock)
    )


class ContractTests(unittest.TestCase):
    def test_alternatives_accept_urls_texts_and_objects_with_default_labels(self):
        items = alternatives(
            [
                IMAGES[0],
                {"url": "https://x.example/clip", "mime_type": "video/mp4", "label": "Clip"},
                "Buy now",
            ]
        )
        self.assertEqual([item["label"] for item in items], ["Option 1", "Clip", "Option 3"])
        self.assertEqual(items[0]["mimeType"], "image/png")
        self.assertEqual(items[1]["mimeType"], "video/mp4")
        self.assertEqual(items[2], {"label": "Option 3", "kind": "text", "text": "Buy now"})

    def test_alternatives_reject_unsafe_or_ambiguous_input(self):
        for values in (
            [IMAGES[0]],
            [IMAGES[0]] * 21,
            ["http://insecure.example/a.png", IMAGES[1]],
            ["https://user:pw@x.example/a.png", IMAGES[1]],
            ["https://x.example/no-extension", IMAGES[1]],
            [{"url": IMAGES[0], "text": "both"}, IMAGES[1]],
            [{"url": IMAGES[0], "label": "Same"}, {"url": IMAGES[1], "label": "Same"}],
            [{"url": IMAGES[0], "mime_type": "text/html"}, IMAGES[1]],
            [{"url": IMAGES[0], "extra": 1}, IMAGES[1]],
        ):
            with self.subTest(values=values), self.assertRaises(MindsError):
                alternatives(values)

    def test_audience_ids_are_distinct_uuids(self):
        self.assertEqual(audience_ids(f"{AUDIENCE}, {AUDIENCE_2}"), [AUDIENCE, AUDIENCE_2])
        for value in ("", "not-a-uuid", [AUDIENCE, AUDIENCE]):
            with self.subTest(value=value), self.assertRaises(MindsError):
                audience_ids(value)

    def test_instrument_matches_comfyui_text_and_length_limit(self):
        items = alternatives([IMAGES[0], "Short headline"])
        self.assertEqual(
            instrument("Which one?", "Spring sale", items),
            "Spring sale\n\nOption 1: attached creative 1\nOption 2: Short headline\n\nWhich one?",
        )
        with self.assertRaises(MindsError):
            instrument("Which one?", "x" * 2001, items)


class PreferenceTests(unittest.TestCase):
    def test_creates_one_private_study_and_asks_once_with_stable_identities(self):
        session = Session(study(), Response(events=forecast_events()))
        result = engine(session).run(IMAGES, "Which ad would you click?", [AUDIENCE], request=REQUEST)

        create, ask = session.calls
        self.assertEqual(create["url"], "https://getminds.ai/api/v1/studies")
        self.assertEqual(create["headers"]["Idempotency-Key"], str(uuid.uuid5(uuid.UUID(REQUEST), "study")))
        self.assertEqual(create["json"]["audienceIds"], [AUDIENCE])
        self.assertFalse(create["json"]["isLinkSharingEnabled"])
        self.assertFalse(create["allow_redirects"])
        self.assertEqual(ask["url"], f"https://getminds.ai/api/v1/studies/{STUDY}/ask")
        body = ask["json"]
        self.assertEqual(body["clientRequestId"], str(uuid.uuid5(uuid.UUID(REQUEST), "ask")))
        self.assertEqual(body["responseMode"], "stream")
        self.assertEqual(
            body["response"], {"type": "categorical", "categoricalOptions": ["Option 1", "Option 2"]}
        )
        self.assertEqual(
            body["attachments"],
            [
                {"url": IMAGES[0], "name": "creative-1.png", "type": "image/png"},
                {"url": IMAGES[1], "name": "creative-2.jpg", "type": "image/jpeg"},
            ],
        )

        self.assertEqual(result["studyId"], STUDY)
        self.assertEqual(result["requestId"], REQUEST)
        self.assertEqual(result["reviewUrl"], f"https://getminds.ai/?studyId={STUDY}")
        audience = result["audiences"][0]
        self.assertEqual(audience["respondents"], 5)
        self.assertEqual(audience["winners"], [0])
        self.assertEqual([round(item["share"], 2) for item in audience["ranking"]], [0.6, 0.4])
        self.assertIsNone(audience["confidence"])
        self.assertEqual(audience["reasons"], [{"choice": "Option 1", "text": "Cleaner layout."}])
        self.assertNotIn("respondentDemographics", str(result))

    def test_without_reasons_returns_at_the_saved_result(self):
        session = Session(study(), Response(events=forecast_events()))
        result = engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST, reasons=False)
        self.assertEqual(result["audiences"][0]["reasons"], [])

    def test_retry_after_interrupted_stream_reuses_the_same_question(self):
        session = Session(
            study(),
            Response(events=forecast_events(), broken_after=2),
            requests.ConnectionError("boom"),
            Response(events=forecast_events()),
        )
        result = engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        asks = [call for call in session.calls if call["url"].endswith("/ask")]
        self.assertEqual(len(asks), 3)
        self.assertEqual(len({call["json"]["clientRequestId"] for call in asks}), 1)
        self.assertEqual(result["audiences"][0]["winners"], [0])

    def test_stream_interrupted_error_event_is_retried(self):
        interrupted = [
            {"type": "start"},
            {
                "type": "error",
                "statusCode": 503,
                "statusMessage": "x",
                "data": {"code": "STREAM_INTERRUPTED"},
            },
        ]
        session = Session(study(), Response(events=interrupted), Response(events=forecast_events()))
        engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertEqual(len(session.calls), 3)

    def test_failure_after_saved_result_keeps_the_result(self):
        session = Session(study(), Response(events=forecast_events(), broken_after=4))
        result = engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertEqual(len(session.calls), 2)
        self.assertEqual(result["audiences"][0]["reasons"], [])

    def test_reused_request_id_with_other_inputs_is_refused(self):
        session = Session(study(name=study_name("test", "0" * 64)))
        with self.assertRaisesRegex(MindsError, "different inputs"):
            engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertEqual(len(session.calls), 1)

    def test_attachment_error_is_not_retried_and_never_echoes_upstream_text(self):
        failed = [
            {
                "type": "error",
                "statusCode": 422,
                "statusMessage": "could not read https://signed.example/?sig=secret",
                "data": {"errorCode": "ATTACHMENT_PROCESSING_FAILED", "fileNames": ["creative-1.png"]},
            }
        ]
        session = Session(study(), Response(events=failed))
        with self.assertRaises(MindsError) as caught:
            engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertEqual(caught.exception.status, 422)
        self.assertIn("ATTACHMENT_PROCESSING_FAILED", str(caught.exception))
        self.assertNotIn("secret", str(caught.exception))
        self.assertEqual(len(session.calls), 2)

    def test_http_errors_hide_bodies_and_credentials(self):
        session = Session(Response(401, {"statusMessage": f"bad key {KEY}"}))
        with self.assertRaises(MindsError) as caught:
            engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertNotIn(KEY, str(caught.exception))
        self.assertIn("MINDS_API_KEY", str(caught.exception))

    def test_connection_errors_never_echo_exception_text(self):
        session = Session(*(requests.ConnectionError(f"https://getminds.ai {KEY}") for _ in range(5)))
        with self.assertRaises(MindsError) as caught:
            engine(session).run(IMAGES, "q", [AUDIENCE], request=REQUEST)
        self.assertNotIn(KEY, str(caught.exception))
        self.assertEqual(len(session.calls), 5)

    def test_missing_or_malformed_api_key_is_refused_before_any_request(self):
        for key in ("", " padded ", "line\nbreak"):
            with self.subTest(key=repr(key)), self.assertRaises(MindsError):
                MindsClient(key, session=Session())

    def test_only_minds_api_paths_are_sent(self):
        client = MindsClient(KEY, session=Session())
        for path in ("https://evil.example/api/v1/x", "//evil.example/api/v1/x", "/elsewhere", "/api/v1/x#f"):
            with self.subTest(path=path), self.assertRaises(MindsError):
                client.data("GET", path)


class RankTests(unittest.TestCase):
    LABELS = ["A", "B", "C"]

    def output(self, *audiences):
        return {"type": "categorical", "audiences": list(audiences)}

    def test_ties_share_first_place_and_audiences_are_never_pooled(self):
        result = rank(
            self.output(
                {"audienceId": AUDIENCE, "distribution": {"A": 2, "B": 2}},
                {"audienceId": AUDIENCE_2, "distribution": {"C": 4}},
            ),
            self.LABELS,
            [AUDIENCE, AUDIENCE_2],
        )
        self.assertEqual(result[0]["winners"], [0, 1])
        self.assertEqual([item["rank"] for item in result[0]["ranking"]], [1, 1, 3])
        self.assertEqual(result[1]["winners"], [2])

    def test_saved_answers_are_counted_when_no_distribution_is_present(self):
        answers = [{"value": "B", "message": "why", "mindId": MIND}, {"value": "B", "message": "w2"}]
        result = rank(self.output({"audienceId": AUDIENCE, "answers": answers}), self.LABELS, [AUDIENCE])
        self.assertEqual(result[0]["winners"], [1])
        self.assertEqual(len(result[0]["reasons"]), 2)

    def test_incompatible_results_are_refused(self):
        for output, ids in (
            ({"type": "scale", "audiences": []}, [AUDIENCE]),
            (self.output({"audienceId": AUDIENCE, "distribution": {"Z": 1}}), [AUDIENCE]),
            (self.output({"audienceId": AUDIENCE, "distribution": {"A": 0}}), [AUDIENCE]),
            (self.output({"audienceId": AUDIENCE, "distribution": {"A": 1}}), [AUDIENCE, AUDIENCE_2]),
            (self.output({"audienceId": AUDIENCE_2, "distribution": {"A": 1}}), [AUDIENCE]),
        ):
            with self.subTest(output=output), self.assertRaises(MindsError):
                rank(output, self.LABELS, ids)


if __name__ == "__main__":
    unittest.main()
