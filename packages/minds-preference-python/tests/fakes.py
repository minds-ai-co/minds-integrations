"""Scripted HTTP session for tests. No network."""

import json

import requests

AUDIENCE = "10000000-0000-4000-8000-0000000000a1"
AUDIENCE_2 = "10000000-0000-4000-8000-0000000000a2"
STUDY = "10000000-0000-4000-8000-0000000000b1"
MIND = "10000000-0000-4000-8000-0000000000c1"
MIND_2 = "10000000-0000-4000-8000-0000000000c2"


class Response:
    def __init__(self, status=200, body=None, events=None, content_type=None, broken_after=None):
        self.status_code = status
        self._body = body
        self._events = events
        self._broken_after = broken_after
        self.headers = {
            "content-type": content_type
            or ("text/event-stream" if events is not None else "application/json")
        }
        self.closed = False

    def json(self):
        if self._body is None:
            raise ValueError("no body")
        return self._body

    def iter_content(self, chunk_size=None):
        yield b": heartbeat\n\n"
        for index, event in enumerate(self._events or []):
            if self._broken_after is not None and index >= self._broken_after:
                raise requests.ConnectionError("https://getminds.ai/?token=secret reset")
            frame = ("data: " + json.dumps(event, ensure_ascii=False) + "\n\n").encode()
            # Split frames across chunks to exercise buffering.
            yield frame[:7]
            yield frame[7:]

    def close(self):
        self.closed = True


class Session:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, method, url, **kwargs):
        self.calls.append({"method": method, "url": url, **kwargs})
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def study(name=None):
    return Response(201, {"data": {"id": STUDY, **({"name": name} if name else {})}})


def forecast_events(distribution=None, audience=AUDIENCE, labels=("Option 1", "Option 2")):
    distribution = distribution or {labels[0]: 3, labels[1]: 2}
    return [
        {"type": "start"},
        {"type": "accepted", "messageId": "m1"},
        {"type": "aggregating"},
        {
            "type": "result",
            "outputType": "bar",
            "outputData": {
                "type": "categorical",
                "title": "q",
                "audiences": [
                    {
                        "audienceId": audience,
                        "audience": "Test Audience",
                        "value": labels[0],
                        "distribution": distribution,
                        "answers": [],
                        "forecastPoints": [
                            {"mindId": MIND, "value": labels[0], "persona": "A"},
                            {"mindId": MIND_2, "value": labels[1], "persona": "B"},
                        ],
                    }
                ],
            },
        },
        {
            "type": "answer",
            "mindId": MIND,
            "audienceId": audience,
            "answer": "Cleaner layout.",
            "respondentDemographics": {"x": {"ageYears": 30}},
        },
        {"type": "summary_delta", "messageId": "m1", "summary": "s"},
        {"type": "done"},
    ]
