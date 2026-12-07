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

    async def create_quiz(self, **quiz_params):
        result = await self.client.post("/api/quiz/create", json=quiz_params, headers=self.host)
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

    def test_scoring_uses_this_years_answer_when_legacy_rules_do_not_apply(self):
        examples = (
            (1, "1cm", "1 centimeter"),
            (2, "Australien", "Australien"),
            (3, "The Wet Bandits (Våta banditerna).", "Våta banditerna"),
            (5, "Fem.", "5"),
            (7, "Coca-Cola.", "Coca Cola"),
            (13, "Annandag jul (Boxing Day).", "Boxing Day"),
            (17, "9", "nio"),
        )
        for day, expected, answer in examples:
            with self.subTest(day=day):
                self.assertTrue(self.main.check_answer_with_ai(answer, expected, day)["is_match"])
        self.assertFalse(self.main.check_answer_with_ai("Cloetta", "1cm", 1)["is_match"])
        self.assertFalse(self.main.check_answer_with_ai("-1", "1cm", 1)["is_match"])

    async def test_solo_can_still_join_rejoin_and_start(self):
        quiz = await self.create_quiz()
        base = "/api/quiz/" + quiz["quiz_id"]
        first = await self.client.post(base + "/join", json={"username": "Solo"})
        self.assertEqual(first.status_code, 200)
        repeat = await self.client.post(base + "/join", json={"username": "Solo"})
        self.assertFalse(repeat.json()["started"])
        self.assertEqual(first.json()["player_id"], repeat.json()["player_id"])
        history = (await self.client.get("/api/user/quiz-history", headers=self.host)).json()["quizzes"]
        self.assertEqual(history[0]["player_count"], 1)
        self.assertEqual(history[0]["player_names"], ["Solo"])
        self.assertEqual((await self.client.get("/api/user/quiz-history", headers=self.other)).json()["quizzes"], [])
        self.assertEqual((await self.client.put(
            base + "/team-draw", json={"roster": [], "team_size": 2}, headers=self.host,
        )).status_code, 409)
        self.assertEqual((await self.client.post(base + "/start", params={"host_id": quiz["host_id"]})).status_code, 200)
        self.assertTrue((await self.client.get(base + "/check")).json()["started"])

    async def test_standard_question_preview_requires_auth_and_orders_days(self):
        with closing(sqlite3.connect(self.main.DB_PATH)) as conn, conn:
            conn.executemany("INSERT INTO questions (day_number, question_text, correct_answer) VALUES (?, ?, ?)", [
                (7, "Name the reindeer.", "Rudolph"),
                (1, "Name the season.", "Winter"),
            ])
        path = "/api/questions/standard"
        self.assertIn((await self.client.get(path)).status_code, (401, 403))
        response = await self.client.get(path, headers=self.host)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"questions": [
            {"day_number": 1, "question_text": "Name the season."},
            {"day_number": 7, "question_text": "Name the reindeer."},
        ]})

    async def test_organizer_can_delete_waiting_and_started_quizzes(self):
        waiting_id = (await self.create_quiz())["quiz_id"]
        waiting = f"/api/quiz/{waiting_id}"
        self.assertEqual((await self.client.delete(waiting, headers=self.other)).status_code, 404)
        self.assertEqual((await self.client.delete(waiting, headers=self.host)).status_code, 200)
        self.assertEqual((await self.client.get(waiting + "/check")).status_code, 404)

        with closing(sqlite3.connect(self.main.DB_PATH)) as conn, conn:
            conn.execute("INSERT INTO questions (day_number, question_text, correct_answer) VALUES (1, 'Which season?', 'Winter')")
        started_id = (await self.create_quiz())["quiz_id"]
        started = f"/api/quiz/{started_id}"
        player = (await self.client.post(started + "/join", json={"username": "Ada"})).json()
        self.assertEqual((await self.client.post(started + "/start", headers=self.host)).status_code, 200)
        self.assertEqual((await self.client.post(started + "/questions/1/reveal", headers=self.host)).status_code, 200)
        self.assertEqual((await self.client.delete(started, headers=self.other)).status_code, 404)

        def delete_during_scoring(*args):
            self.main.delete_quiz(started_id, {"user_id": "organizer"})
            return {"method": "test", "is_match": True}

        with patch.object(self.main, "check_answer_with_ai", side_effect=delete_during_scoring):
            submission = await self.client.post("/api/questions/1/answer", json={
                "quiz_id": started_id, "player_id": player["player_id"], "answer": "Winter",
            })
        self.assertEqual(submission.status_code, 404, submission.text)
        history = await self.client.get("/api/user/quiz-history", headers=self.host)
        self.assertEqual(history.json()["quizzes"], [])
        with closing(sqlite3.connect(self.main.DB_PATH)) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM player_answers").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM players").fetchone()[0], 0)

    async def test_host_controls_keep_intro_and_answers_private_and_sync_the_display(self):
        question_set = await self.client.post("/api/question-sets", json={"name": "Christmas"}, headers=self.host)
        self.assertEqual(question_set.status_code, 200, question_set.text)
        set_id = question_set.json()["question_set_id"]
        questions = f"/api/question-sets/{set_id}/questions"
        question = {"day_number": 1, "question_text": "Name the candy brand.", "correct_answer": "Cloetta"}
        response = await self.client.post(
            questions, json={**question, "intro_text": "Background for the host."}, headers=self.host,
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((await self.client.put(questions + "/1", json=question, headers=self.host)).status_code, 200)
        edited = (await self.client.get(questions, headers=self.host)).json()["questions"][0]
        self.assertEqual(edited["intro_text"], "Background for the host.")

        quiz_id = (await self.create_quiz(question_set_id=set_id))["quiz_id"]
        base = f"/api/quiz/{quiz_id}"
        player = (await self.client.post(base + "/join", json={"username": "Ada"})).json()
        self.assertEqual((await self.client.post(base + "/start", headers=self.host)).status_code, 200)
        public_question = f"/api/questions/1?quiz_id={quiz_id}"
        control = (await self.client.get(base + "/control", headers=self.host)).json()
        self.assertEqual(control["question"]["intro_text"], edited["intro_text"])
        self.assertFalse(control["question"]["revealed"])
        self.assertFalse(control["players"][0]["has_answered"])
        self.assertEqual((await self.client.get(base + "/control", headers=self.other)).status_code, 404)
        self.assertIn((await self.client.get(base + "/control")).status_code, (401, 403))

        presentation = base + "/presentation"
        action = {"day_number": 1}
        self.assertEqual((await self.client.put(presentation, json=action, headers=self.other)).status_code, 404)
        self.assertEqual((await self.client.put(presentation, json=action, headers=self.host)).json(),
                         {"day_number": 1, "revision": 1})
        public = (await self.client.get(public_question)).json()
        self.assertIsNone(public["question_text"])
        self.assertNotIn("intro_text", public)
        self.assertNotIn("correct_answer", public)

        reveal = await self.client.post(base + "/questions/1/reveal", headers=self.host)
        self.assertEqual(reveal.json(), {"question_text": question["question_text"]})
        self.assertEqual((await self.client.get(presentation, headers=self.host)).json(),
                         {"day_number": 1, "revision": 2})
        self.assertEqual((await self.client.get(public_question)).json()["question_text"], question["question_text"])

        submitted = await self.client.post("/api/questions/1/answer", json={
            "quiz_id": quiz_id, "player_id": player["player_id"], "answer": "A different answer",
        })
        self.assertEqual(submitted.status_code, 200, submitted.text)
        control = (await self.client.get(base + "/control?day_number=1", headers=self.host)).json()
        self.assertEqual(control["players"][0]["answer"], "A different answer")
        self.assertEqual((await self.client.get(base + "/questions/1/progress", headers=self.host)).json(), {
            "players": [{"id": player["player_id"], "name": "Ada", "has_answered": True}],
        })
        edit_path = f"{base}/player/{player['player_id']}/answer/1"
        update = {"is_correct": True, "points_earned": 7}
        self.assertEqual((await self.client.put(edit_path, json=update, headers=self.other)).status_code, 404)
        edited_answer, retry = await asyncio.gather(*[
            self.client.put(edit_path, json=update, headers=self.host) for _ in range(2)
        ])
        self.assertTrue(all(result.status_code == 200 for result in (edited_answer, retry)))
        self.assertEqual((await self.client.get(base + "/leaderboard")).json()["leaderboard"][0]["score"], 7)
        self.assertEqual((await self.client.put(presentation, json={"day_number": None}, headers=self.host)).json(),
                         {"day_number": None, "revision": 3})

    async def test_host_control_link_serves_the_frontend(self):
        frontend_index = Path(self.scratch.name) / "host-control-index.html"
        frontend_index.write_text('<!doctype html><div id="root"></div>', encoding="utf-8")
        with patch.object(self.main, "FRONTEND_INDEX", frontend_index):
            page = await self.client.get("/host/example/control")
        self.assertEqual(page.status_code, 200, page.text)
        self.assertTrue(page.headers["content-type"].startswith("text/html"))
        self.assertEqual(page.headers["cache-control"], "no-cache")
        self.assertIn('<div id="root"></div>', page.text)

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
