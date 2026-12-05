import asyncio
import importlib
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import httpx

from team_draw import balanced_sizes


class TeamDrawTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.scratch.cleanup)
        working_directory = os.getcwd()
        try:
            os.chdir(cls.scratch.name)
            with patch.dict(os.environ, {"USE_OLLAMA": "false", "SECRET_KEY": "team-draw-test-key"}):
                cls.main = importlib.import_module("main")
        finally:
            os.chdir(working_directory)

    async def asyncSetUp(self):
        db_path = str(Path(self.scratch.name) / (self._testMethodName + ".db"))
        patcher = patch.object(self.main, "DB_PATH", db_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.main.init_db()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.main.app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.host = {"Authorization": "Bearer " + self.main.create_access_token("organizer", "Host")}
        self.other = {"Authorization": "Bearer " + self.main.create_access_token("someone-else", "Other")}

    async def create_quiz(self):
        result = await self.client.post("/api/quiz/create", json={}, headers=self.host)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_sizes_are_balanced(self):
        for count, target, expected in ((8, 2, [2] * 4), (9, 3, [3] * 3), (5, 2, [2, 3]), (8, 3, [2, 3, 3])):
            self.assertEqual(balanced_sizes(count, target), expected)

    def test_scoring_falls_back_when_ollama_is_unavailable(self):
        with patch.object(self.main, "USE_OLLAMA", True), patch.object(
            self.main.ollama, "chat", side_effect=ConnectionError,
        ) as chat:
            result = self.main.check_answer_with_ai("Santa", "Father Christmas")
        chat.assert_called_once()
        self.assertFalse(result["is_match"])
        self.assertEqual(result["method"], "exact_fallback")

    async def test_solo_can_still_join_rejoin_and_start(self):
        quiz = await self.create_quiz()
        base = "/api/quiz/" + quiz["quiz_id"]
        first = await self.client.post(base + "/join", json={"username": "Solo"})
        self.assertEqual(first.status_code, 200)
        repeat = await self.client.post(base + "/join", json={"username": "Solo"})
        self.assertFalse(repeat.json()["started"])
        self.assertEqual(first.json()["player_id"], repeat.json()["player_id"])
        self.assertEqual((await self.client.put(
            base + "/team-draw", json={"roster": [], "team_size": 2}, headers=self.host,
        )).status_code, 409)
        self.assertEqual((await self.client.post(base + "/start", params={"host_id": quiz["host_id"]})).status_code, 200)
        self.assertTrue((await self.client.get(base + "/check")).json()["started"])

    async def test_full_draw_claim_and_team_answers(self):
        quiz = await self.create_quiz()
        quiz_id = quiz["quiz_id"]
        base = "/api/quiz/" + quiz_id
        draw_path = base + "/team-draw"
        roster = ["Ada", "Bertil", "Clara", "David", "Elsa"]
        self.assertEqual((await self.client.put(
            draw_path, json={"roster": ["Ada", " ada "], "team_size": 2}, headers=self.host,
        )).status_code, 400)
        setup = await self.client.put(draw_path, json={"roster": roster, "team_size": 2}, headers=self.host)
        self.assertEqual(setup.json()["sizes"], [2, 3])
        self.assertEqual((await self.client.get(draw_path, headers=self.other)).status_code, 403)
        self.assertFalse((await self.client.get(base + "/check")).json()["signup_open"])
        self.assertEqual((await self.client.post(base + "/join", json={"username": "Incorrect flow"})).status_code, 409)

        invalid_begin = await self.client.post(draw_path + "/begin", json={
            "roster": ["Ada", " ada "], "team_size": 2,
        }, headers=self.host)
        self.assertEqual(invalid_begin.status_code, 400)
        self.assertEqual((await self.client.get(draw_path, headers=self.host)).json(), setup.json())
        begin = await self.client.post(draw_path + "/begin", json={
            "roster": roster, "team_size": 2,
        }, headers=self.host)
        self.assertEqual(begin.status_code, 200, begin.text)
        draw = begin.json()
        self.assertNotIn("roster", draw)
        stale_pick = None
        while draw["stage"] == "draw":
            waiting_turn = draw["turn"]
            self.assertEqual(set(waiting_turn), {"id", "number"})
            self.assertEqual(draw, (await self.client.get(draw_path, headers=self.host)).json())
            action = {"turn_id": waiting_turn["id"]}
            self.assertEqual((await self.client.post(draw_path + "/pick", json={
                **action, "gift_id": "unavailable",
            }, headers=self.host)).status_code, 409)
            self.assertEqual((await self.client.post(draw_path + "/picker", json=action, headers=self.other)).status_code, 403)
            reveal, retry = await asyncio.gather(*[
                self.client.post(draw_path + "/picker", json=action, headers=self.host) for _ in range(2)
            ])
            self.assertEqual(reveal.status_code, 200, reveal.text)
            self.assertEqual(reveal.json(), retry.json())
            turn = reveal.json()["turn"]
            names_in_turn = {turn["picker"]}
            self.assertTrue(all(set(gift) == {"id"} for gift in turn["gifts"]))
            while turn["picks_left"]:
                gift_id = next(gift["id"] for gift in turn["gifts"] if "name" not in gift)
                action = {"turn_id": turn["id"], "gift_id": gift_id}
                first, retry = await asyncio.gather(*[
                    self.client.post(draw_path + "/pick", json=action, headers=self.host) for _ in range(2)
                ])
                for response in (first, retry):
                    self.assertEqual(response.status_code, 200, response.text)
                draw = first.json()
                self.assertEqual(draw, retry.json())
                self.assertEqual(draw, (await self.client.get(draw_path, headers=self.host)).json())
                turn = draw["turn"]
                opened = next(gift["name"] for gift in turn["gifts"] if gift["id"] == gift_id)
                self.assertNotIn(opened, names_in_turn)
                names_in_turn.add(opened)
                stale_pick = action
                self.assertTrue(all("code" not in team for team in draw["teams"]))
            draw = (await self.client.post(draw_path + "/next", json={"turn_id": turn["id"]}, headers=self.host)).json()
            self.assertEqual((await self.client.post(draw_path + "/pick", json=stale_pick, headers=self.host)).status_code, 409)

        teams = draw["teams"]
        self.assertCountEqual([member for team in teams for member in team["members"]], roster)
        self.assertTrue(all("code" not in team for team in teams))
        signup = (await self.client.get(base + "/check")).json()
        self.assertTrue(signup["signup_open"])
        self.assertEqual(signup["team_numbers"], [1, 2])
        self.assertEqual((await self.client.post(base + "/start", headers=self.host)).status_code, 409)
        first_join = {"team_number": teams[0]["number"], "team_name": "Snowflakes"}
        first_token, second_token = {"X-Team-Token": "a" * 64}, {"X-Team-Token": "b" * 64}
        self.assertEqual((await self.client.post(base + "/team-join", json={
            **first_join, "team_number": 999,
        }, headers=first_token)).status_code, 400)
        first = await self.client.post(base + "/team-join", json=first_join, headers=first_token)
        self.assertEqual(first.status_code, 200, first.text)
        first_player = first.json()["player_id"]
        with closing(sqlite3.connect(self.main.DB_PATH)) as db:
            legacy_code = db.execute(
                "SELECT code FROM quiz_teams WHERE quiz_id = ? AND team_number = 1", (quiz_id,),
            ).fetchone()[0]
        same = await self.client.post(base + "/team-join", json={
            "code": legacy_code, "team_name": "Snowflakes",
        }, headers=first_token)
        self.assertEqual(same.json()["player_id"], first_player)
        self.assertEqual((await self.client.post(base + "/team-join", json=first_join, headers=second_token)).status_code, 409)
        second = await self.client.post(base + "/team-join", headers=second_token, json={
            "team_number": teams[1]["number"], "team_name": "Reindeer",
        })
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual((await self.client.post(base + "/start", params={"host_id": quiz["host_id"]})).status_code, 403)
        self.assertEqual((await self.client.post(base + "/start", headers=self.host)).status_code, 200)

        question = await self.client.post("/api/questions", json={
            "day_number": 1, "question_text": "Name the brand.", "correct_answer": "Cloetta",
        })
        self.assertEqual(question.status_code, 200, question.text)
        self.assertEqual((await self.client.post(base + "/questions/1/reveal", headers=self.host)).status_code, 200)
        url = "/api/questions/1/answer"
        answer = {"quiz_id": quiz_id, "player_id": first_player, "answer": "Cloetta"}
        self.assertEqual((await self.client.post(url, json=answer, headers=second_token)).status_code, 403)
        self.assertEqual((await self.client.post(url, json=answer, headers=first_token)).status_code, 200)
        self.assertEqual((await self.client.post(url, json=answer, headers=first_token)).status_code, 400)
        self.assertEqual((await self.client.get(base + "/leaderboard")).json()["completed_days"], {})
        answer["player_id"] = second.json()["player_id"]
        self.assertEqual((await self.client.post(url, json=answer, headers=second_token)).status_code, 200)
        leaderboard = (await self.client.get(base + "/leaderboard")).json()
        self.assertCountEqual([team["username"] for team in leaderboard["leaderboard"]], ["Snowflakes", "Reindeer"])
        self.assertIn("1", leaderboard["completed_days"])


if __name__ == "__main__":
    unittest.main()
