import hashlib
import json
import re
import secrets
import sqlite3
import uuid
from contextlib import closing, contextmanager

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel


class TeamSetup(BaseModel):
    roster: list[str]
    team_size: int


class TurnAction(BaseModel):
    turn_id: str


class GiftPick(TurnAction):
    gift_id: str


class TeamClaim(BaseModel):
    team_name: str
    team_number: int | None = None
    code: str | None = None


def init_team_tables(cursor):
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS quiz_team_draws (
            quiz_id TEXT PRIMARY KEY REFERENCES quizzes(id),
            state TEXT NOT NULL
        )
    """)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS quiz_teams (
            quiz_id TEXT NOT NULL REFERENCES quizzes(id),
            team_number INTEGER NOT NULL,
            members TEXT NOT NULL,
            code TEXT NOT NULL,
            player_id TEXT UNIQUE REFERENCES players(id),
            device_hash TEXT,
            PRIMARY KEY (quiz_id, team_number),
            UNIQUE (quiz_id, code),
            UNIQUE (quiz_id, device_hash)
        )
    """)


def balanced_sizes(player_count, target_size):
    """Prefer sizes closest to the target, with no-one left on their own."""
    best = None
    for team_count in range(1, player_count // 2 + 1):
        size, remainder = divmod(player_count, team_count)
        sizes = [size] * (team_count - remainder) + [size + 1] * remainder
        deviations = [abs(team_size - target_size) for team_size in sizes]
        rank = (max(deviations), sum(deviations), team_count)
        if best is None or rank < best[0]:
            best = (rank, sizes)
    return best[1] if best else []


def draft_from_setup(setup):
    roster = [name.strip() for name in setup.roster if name.strip()]
    if setup.team_size < 2:
        raise HTTPException(400, "Choose at least two people per team.")
    if len({name.casefold() for name in roster}) != len(roster):
        raise HTTPException(400, "Use distinct names, such as a first name and an initial.")
    return {
        "stage": "draft", "roster": roster, "team_size": setup.team_size,
        "sizes": balanced_sizes(len(roster), setup.team_size),
    }


def load_draw(db, quiz_id):
    row = db.execute("SELECT state FROM quiz_team_draws WHERE quiz_id = ?", (quiz_id,)).fetchone()
    return json.loads(row[0]) if row else None


def save_draw(db, quiz_id, draw):
    db.execute("""
        INSERT INTO quiz_team_draws (quiz_id, state) VALUES (?, ?)
        ON CONFLICT(quiz_id) DO UPDATE SET state = excluded.state
    """, (quiz_id, json.dumps(draw)))


def everyone_joined(db, quiz_id, draw):
    total, joined = db.execute("""
        SELECT COUNT(*), COUNT(player_id) FROM quiz_teams WHERE quiz_id = ?
    """, (quiz_id,)).fetchone()
    return draw["stage"] == "join" and total > 0 and joined == total


def device_hash(token):
    if not token or not re.fullmatch(r"[a-f0-9]{64}", token):
        raise HTTPException(403, "Use the device that joined this team.")
    return hashlib.sha256(token.encode()).hexdigest()


def require_team_device(db, quiz_id, player_id, token):
    row = db.execute("""
        SELECT device_hash FROM quiz_teams WHERE quiz_id = ? AND player_id = ?
    """, (quiz_id, player_id)).fetchone()
    if not row or not secrets.compare_digest(row[0], device_hash(token)):
        raise HTTPException(403, "Use the device that joined this team.")


def draw_view(db, quiz_id, draw):
    if not draw:
        return {"mode": "solo"}
    stage = draw["stage"]
    view = {"mode": "team", "stage": stage, "sizes": draw["sizes"]}
    if stage == "draft":
        return {**view, "roster": draw["roster"], "team_size": draw["team_size"]}

    teams = db.execute("""
        SELECT t.team_number, t.members, p.username
        FROM quiz_teams AS t LEFT JOIN players AS p ON p.id = t.player_id
        WHERE t.quiz_id = ? ORDER BY t.team_number
    """, (quiz_id,)).fetchall()
    view["teams"] = [
        {
            "number": number,
            "members": json.loads(members),
            **({"name": name} if stage == "join" else {}),
        }
        for number, members, name in teams
    ]
    turn = draw.get("turn")
    if turn:
        turn_view = {"id": turn["id"], "number": turn["number"]}
        view["turn"] = turn_view
        if "picker" in turn:
            turn_view.update({
                "picker": turn["picker"],
                "picks_left": turn["limit"] - len(turn["picks"]),
                "gifts": [
                    {"id": gift_id, **({"name": name} if gift_id in turn["picks"] else {})}
                    for gift_id, name in turn["gifts"].items()
                ],
            })
    return view


def begin_turn(draw, team_number):
    draw["turn"] = {
        "id": uuid.uuid4().hex,
        "number": team_number,
        "limit": draw["sizes"][team_number - 1] - 1,
        "picks": [],
    }


def draw_picker(draw):
    picker = secrets.choice(draw["remaining"])
    draw["remaining"].remove(picker)
    candidates = draw["remaining"].copy()
    secrets.SystemRandom().shuffle(candidates)
    draw["turn"].update({
        "picker": picker,
        "gifts": {uuid.uuid4().hex: name for name in candidates},
    })


def team_router(database_path, verify_token):
    router = APIRouter(prefix="/api/quiz/{quiz_id}")

    @contextmanager
    def transaction():
        with closing(sqlite3.connect(database_path())) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    def get_quiz(db, quiz_id, owner=None):
        quiz = db.execute("SELECT started, user_id FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()
        if not quiz:
            raise HTTPException(404, "Quiz not found.")
        if owner is not None and (not owner["user_id"] or owner["user_id"] != quiz[1]):
            raise HTTPException(403, "Only the organizer can manage the draw.")
        return bool(quiz[0])

    def require_draft(db, quiz_id, owner):
        started = get_quiz(db, quiz_id, owner)
        has_players = db.execute("SELECT 1 FROM players WHERE quiz_id = ?", (quiz_id,)).fetchone()
        draw = load_draw(db, quiz_id)
        if started or has_players or (draw and draw["stage"] != "draft"):
            raise HTTPException(409, "The signup mode is locked for this quiz.")
        return draw

    @router.get("/team-draw")
    def get_draw(quiz_id: str, owner: dict = Depends(verify_token)):
        with closing(sqlite3.connect(database_path())) as db:
            db.execute("BEGIN")
            get_quiz(db, quiz_id, owner)
            return draw_view(db, quiz_id, load_draw(db, quiz_id))

    @router.put("/team-draw")
    def setup_draw(quiz_id: str, setup: TeamSetup, owner: dict = Depends(verify_token)):
        draw = draft_from_setup(setup)
        with transaction() as db:
            require_draft(db, quiz_id, owner)
            save_draw(db, quiz_id, draw)
            return draw_view(db, quiz_id, draw)

    @router.delete("/team-draw")
    def cancel_setup(quiz_id: str, owner: dict = Depends(verify_token)):
        with transaction() as db:
            require_draft(db, quiz_id, owner)
            db.execute("DELETE FROM quiz_team_draws WHERE quiz_id = ?", (quiz_id,))
        return {"mode": "solo"}

    @router.post("/team-draw/begin")
    def start_draw(quiz_id: str, setup: TeamSetup | None = None, owner: dict = Depends(verify_token)):
        with transaction() as db:
            if get_quiz(db, quiz_id, owner):
                raise HTTPException(409, "The quiz has already started.")
            draw = load_draw(db, quiz_id)
            if draw and draw["stage"] != "draft":
                return draw_view(db, quiz_id, draw)
            if setup is not None:
                require_draft(db, quiz_id, owner)
                draw = draft_from_setup(setup)
            if not draw or len(draw["roster"]) < 2:
                raise HTTPException(400, "Add at least two names before starting the draw.")
            draw["stage"] = "draw"
            draw["remaining"] = draw["roster"].copy()
            begin_turn(draw, 1)
            save_draw(db, quiz_id, draw)
            return draw_view(db, quiz_id, draw)

    @router.post("/team-draw/picker")
    def reveal_picker(quiz_id: str, action: TurnAction, owner: dict = Depends(verify_token)):
        with transaction() as db:
            get_quiz(db, quiz_id, owner)
            draw = load_draw(db, quiz_id)
            turn = draw.get("turn") if draw else None
            if not turn or turn["id"] != action.turn_id:
                raise HTTPException(409, "This turn has ended. Reload the current draw.")
            if "picker" not in turn:
                draw_picker(draw)
                save_draw(db, quiz_id, draw)
            return draw_view(db, quiz_id, draw)

    @router.post("/team-draw/pick")
    def pick_gift(quiz_id: str, action: GiftPick, owner: dict = Depends(verify_token)):
        with transaction() as db:
            get_quiz(db, quiz_id, owner)
            draw = load_draw(db, quiz_id)
            turn = draw.get("turn") if draw else None
            if not turn or turn["id"] != action.turn_id:
                raise HTTPException(409, "This turn has ended. Reload the current draw.")
            if "picker" not in turn:
                raise HTTPException(409, "Draw a name from Santa’s bag first.")
            if action.gift_id in turn["picks"]:
                return draw_view(db, quiz_id, draw)
            if action.gift_id not in turn["gifts"] or len(turn["picks"]) >= turn["limit"]:
                raise HTTPException(409, "This gift is no longer available.")
            turn["picks"].append(action.gift_id)
            draw["remaining"].remove(turn["gifts"][action.gift_id])
            if len(turn["picks"]) == turn["limit"]:
                members = [turn["picker"], *(turn["gifts"][gift] for gift in turn["picks"])]
                code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(8))
                while db.execute("SELECT 1 FROM quiz_teams WHERE quiz_id = ? AND code = ?", (quiz_id, code)).fetchone():
                    code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(8))
                db.execute("""
                    INSERT INTO quiz_teams (quiz_id, team_number, members, code) VALUES (?, ?, ?, ?)
                """, (quiz_id, turn["number"], json.dumps(members), code))
            save_draw(db, quiz_id, draw)
            return draw_view(db, quiz_id, draw)

    @router.post("/team-draw/next")
    def next_turn(quiz_id: str, action: TurnAction, owner: dict = Depends(verify_token)):
        with transaction() as db:
            get_quiz(db, quiz_id, owner)
            draw = load_draw(db, quiz_id)
            if draw and draw.get("last_turn_id") == action.turn_id:
                return draw_view(db, quiz_id, draw)
            turn = draw.get("turn") if draw else None
            if not turn or turn["id"] != action.turn_id or len(turn["picks"]) != turn["limit"]:
                raise HTTPException(409, "Finish the current team's gifts first.")
            draw["last_turn_id"] = turn["id"]
            if draw["remaining"]:
                begin_turn(draw, turn["number"] + 1)
            else:
                draw["stage"] = "join"
                draw.pop("turn")
            save_draw(db, quiz_id, draw)
            return draw_view(db, quiz_id, draw)

    @router.post("/team-join")
    def claim_team(quiz_id: str, claim: TeamClaim, x_team_token: str | None = Header(default=None)):
        hashed = device_hash(x_team_token)
        name = claim.team_name.strip()
        if not 1 <= len(name) <= 40:
            raise HTTPException(400, "Enter a team name of up to 40 characters.")
        with transaction() as db:
            started = get_quiz(db, quiz_id)
            draw = load_draw(db, quiz_id)
            if not draw or draw["stage"] != "join":
                raise HTTPException(409, "Wait for the organizer to finish the team draw.")
            number = claim.team_number
            if number is None and claim.code:
                # Previously shared codes still resolve to their original team.
                legacy_team = db.execute("""
                    SELECT team_number FROM quiz_teams WHERE quiz_id = ? AND code = ?
                """, (quiz_id, claim.code.strip().upper())).fetchone()
                if legacy_team:
                    number = legacy_team[0]
            team = db.execute("""
                SELECT t.player_id, t.device_hash, p.username, p.score
                FROM quiz_teams AS t LEFT JOIN players AS p ON p.id = t.player_id
                WHERE t.quiz_id = ? AND t.team_number = ?
            """, (quiz_id, number)).fetchone()
            if not team:
                raise HTTPException(400, "Choose a team from this quiz.")
            player_id, stored_hash, saved_name, score = team
            rejoined = bool(player_id)
            if rejoined:
                if not secrets.compare_digest(stored_hash, hashed):
                    raise HTTPException(409, "This team has already joined on another device.")
                name = saved_name
            else:
                if started:
                    raise HTTPException(409, "The quiz has already started.")
                if db.execute("SELECT 1 FROM quiz_teams WHERE quiz_id = ? AND device_hash = ?", (quiz_id, hashed)).fetchone():
                    raise HTTPException(409, "This device has already joined another team.")
                names = db.execute("SELECT username FROM players WHERE quiz_id = ?", (quiz_id,))
                if any(existing[0].casefold() == name.casefold() for existing in names):
                    raise HTTPException(409, "That team name is already in use.")
                player_id = str(uuid.uuid4())
                db.execute("INSERT INTO players (id, quiz_id, username) VALUES (?, ?, ?)", (player_id, quiz_id, name))
                db.execute("""
                    UPDATE quiz_teams SET player_id = ?, device_hash = ?
                    WHERE quiz_id = ? AND team_number = ?
                """, (player_id, hashed, quiz_id, number))
            return {
                "mode": "team", "quiz_id": quiz_id, "player_id": player_id,
                "username": name, "score": score or 0, "started": started, "rejoined": rejoined,
            }

    return router
