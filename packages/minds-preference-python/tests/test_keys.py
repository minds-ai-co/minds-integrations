import unittest
from unittest import mock

from minds_preference.client import MindsError
from minds_preference.keys import caller_key, error_detail, http_status, public_mode

KEY = "caller-key-not-a-secret"


class CallerKeyTests(unittest.TestCase):
    def test_header_is_read_case_insensitively_and_trimmed(self):
        for name in ("X-Minds-Api-Key", "x-minds-api-key"):
            self.assertEqual(caller_key({name: f" {KEY}\n"}, public=True), KEY)

    def test_public_mode_requires_the_header_and_never_falls_back(self):
        with self.assertRaises(MindsError) as caught:
            caller_key({"authorization": "Key fal-key"}, public=True)
        self.assertEqual(caught.exception.status, 401)
        self.assertEqual(http_status(caught.exception), 401)

    def test_private_mode_without_header_uses_the_deployer_secret(self):
        self.assertIsNone(caller_key({}, public=False))

    def test_malformed_header_is_refused_without_echoing_it(self):
        for value in ("", "two words", "x" * 600):
            with self.subTest(value=value[:10]), self.assertRaises(MindsError) as caught:
                caller_key({"X-Minds-Api-Key": value}, public=False)
            self.assertNotIn("two words", str(caught.exception))

    def test_environment_flag_turns_on_public_mode(self):
        with mock.patch.dict("os.environ", {"MINDS_REQUIRE_CALLER_KEY": "1"}):
            self.assertTrue(public_mode())
        with mock.patch.dict("os.environ", {"MINDS_REQUIRE_CALLER_KEY": ""}):
            self.assertFalse(public_mode())
            self.assertTrue(public_mode(True))

    def test_error_detail_carries_no_key(self):
        error = MindsError("Minds returned HTTP 401.", status=401)
        error.request_id = "rid"
        self.assertEqual(error_detail(error)["requestId"], "rid")
        self.assertNotIn(KEY, str(error_detail(error)))


if __name__ == "__main__":
    unittest.main()
