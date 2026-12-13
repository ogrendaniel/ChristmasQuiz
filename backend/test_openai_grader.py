from http.client import HTTPException as HTTPClientError
import json
import os
import unittest
from unittest.mock import patch

from openai_grader import GRADING_TIMEOUT_SECONDS, OpenAIGradingError, grade_openai_answer


def response_body(verdict, status="completed", content_type="output_text"):
    return json.dumps({
        "status": status,
        "output": [{
            "type": "message",
            "role": "assistant",
            "content": [{"type": content_type, "text": json.dumps({"verdict": verdict})}],
        }],
    }).encode()


class OpenAIGraderTests(unittest.TestCase):
    @patch.dict(os.environ, {"OPENAI_API_KEY": "test-key"})
    @patch("openai_grader.HTTPSConnection")
    def test_sends_separate_quiz_fields_and_requires_structured_verdict(self, create_connection):
        connection = create_connection.return_value
        response = connection.getresponse.return_value
        response.status = 200
        response.read.return_value = response_body("equivalent")
        self.assertEqual(grade_openai_answer("Father Christmas", "Santa Claus", "Who brings presents?"), "equivalent")
        create_connection.assert_called_once_with("api.openai.com", timeout=GRADING_TIMEOUT_SECONDS)
        method, path, body, headers = connection.request.call_args.args
        self.assertEqual((method, path), ("POST", "/v1/responses"))
        self.assertEqual(headers["Authorization"], "Bearer test-key")
        payload = json.loads(body)
        self.assertEqual(payload["model"], "gpt-6-luna")
        self.assertFalse(payload["store"])
        self.assertTrue(payload["text"]["format"]["strict"])
        self.assertNotIn("Father Christmas", payload["instructions"])
        self.assertEqual(json.loads(payload["input"]), {
            "question": "Who brings presents?",
            "official_answer": "Santa Claus",
            "submitted_answer": "Father Christmas",
        })
        connection.close.assert_called_once()

    @patch.dict(os.environ, {"OPENAI_API_KEY": "test-key"})
    @patch("openai_grader.HTTPSConnection")
    def test_does_not_accept_uncertainty_or_incomplete_responses(self, create_connection):
        response = create_connection.return_value.getresponse.return_value
        response.status = 200
        for body, expected in (
            (response_body("different"), "different"),
            (response_body("uncertain"), "uncertain"),
            (response_body("equivalent", status="incomplete"), "uncertain"),
            (response_body("equivalent", content_type="refusal"), "uncertain"),
            (response_body("yes"), "uncertain"),
        ):
            with self.subTest(expected=expected, body=body):
                response.read.return_value = body
                self.assertEqual(grade_openai_answer("London", "Lund", "Which city?"), expected)
        response.status = 429
        with self.assertRaises(OpenAIGradingError):
            grade_openai_answer("London", "Lund", "Which city?")
        create_connection.return_value.request.side_effect = HTTPClientError
        with self.assertRaises(HTTPClientError):
            grade_openai_answer("London", "Lund", "Which city?")

    @patch("openai_grader.HTTPSConnection")
    def test_skips_empty_and_oversized_submissions(self, create_connection):
        self.assertEqual(grade_openai_answer(" ", "Santa Claus", "Who brings presents?"), "uncertain")
        self.assertEqual(grade_openai_answer("x" * 4000, "Santa Claus", "Who brings presents?"), "uncertain")
        create_connection.assert_not_called()
