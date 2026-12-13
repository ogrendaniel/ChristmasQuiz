from fastapi import FastAPI, HTTPException, Depends, Header, status, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field, ValidationError, field_validator
from typing import List, Optional
from contextlib import closing, ExitStack
from http.client import HTTPException as HTTPClientError
from urllib.parse import urlsplit
import uuid
from datetime import datetime, timedelta
import sqlite3
import os
import logging
from dotenv import load_dotenv
import bcrypt
import jwt
import ollama
import re
from pathlib import Path
from answer_validator import ValidationType, validate_answer, get_validation_rule, matches_configured_answer
from openai_grader import OpenAIGradingError, grade_openai_answer
from question_media import MEDIA_ROUTE, media_directory, parse_question_upload, save_media, serve_media, upload_fields, uploaded_video_url
from team_draw import init_team_tables, load_draw, everyone_joined, require_team_device, team_router

# Load environment variables from .env file
load_dotenv()
logger = logging.getLogger(__name__)

# JWT Configuration
SECRET_KEY = os.getenv("SECRET_KEY", "your-secret-key-change-this-in-production")
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_HOURS = 24 * 30  # 30 days

USE_OPENAI = os.getenv("USE_OPENAI", "false").strip().lower() == "true"

# Ollama Configuration
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.1")  # Can be changed to mistral, llama3, etc.
USE_OLLAMA = os.getenv("USE_OLLAMA", "true").lower() == "true"
OLLAMA_CONFIDENCE_THRESHOLD = int(os.getenv("OLLAMA_CONFIDENCE_THRESHOLD", "80"))  # 80% minimum confidence

security = HTTPBearer()
optional_security = HTTPBearer(auto_error=False)

app = FastAPI()

# Frontend URL configuration - can be set via environment variable
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000")

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Allow all origins (simplest for development with ngrok)
    allow_credentials=False,  # Must be False when allow_origins is "*"
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"],
)

# Add middleware to handle OPTIONS requests explicitly
@app.middleware("http")
async def add_cors_headers(request: Request, call_next):
    if request.method == "OPTIONS":
        return Response(
            status_code=200,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "*",
                "Access-Control-Allow-Headers": "*",
                "Access-Control-Max-Age": "3600",
            }
        )
    response = await call_next(request)
    return response

# Database setup
DB_PATH = "quiz_database.db"
FRONTEND_INDEX = Path(__file__).resolve().parents[1] / "frontend" / "build" / "index.html"

# Create images directory if it doesn't exist
IMAGES_DIR = Path("images")
IMAGES_DIR.mkdir(exist_ok=True)

# Mount static files for images AFTER CORS middleware
app.mount("/images", StaticFiles(directory="images"), name="images")

def get_full_image_url(image_path: str, request) -> str:
    """Convert relative image paths to full URLs"""
    if not image_path:
        return None
    
    # If it's already a full URL (starts with http:// or https://), return as-is
    if image_path.startswith('http://') or image_path.startswith('https://'):
        return image_path
    
    for prefix in ("/images/", "/api/image/"):
        if image_path.startswith(prefix):
            base_url = str(request.base_url).rstrip("/")
            return f"{base_url}/api/image/{image_path[len(prefix):]}"
    
    return image_path

def init_db():
    """Initialize the database with all required tables"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    cursor.execute("BEGIN IMMEDIATE")
    
    # Create users table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    
    # Create questions table (standard questions - not linked to user)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS questions (
            id INTEGER PRIMARY KEY,
            day_number INTEGER UNIQUE NOT NULL,
            question_text TEXT NOT NULL,
            correct_answer TEXT NOT NULL,
            image_1 TEXT,
            image_2 TEXT,
            image_3 TEXT,
            image_4 TEXT,
            image_5 TEXT,
            video_url TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    
    # Create custom_question_sets table (user's custom question sets)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS custom_question_sets (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            is_default BOOLEAN DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        )
    """)
    
    # Create custom_questions table (questions in custom sets)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS custom_questions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            question_set_id TEXT NOT NULL,
            day_number INTEGER NOT NULL,
            question_text TEXT NOT NULL,
            correct_answer TEXT NOT NULL,
            image_1 TEXT,
            image_2 TEXT,
            image_3 TEXT,
            image_4 TEXT,
            image_5 TEXT,
            video_url TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (question_set_id) REFERENCES custom_question_sets(id),
            UNIQUE(question_set_id, day_number)
        )
    """)
    
    # Create quizzes table (updated to link to user and question set)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS quizzes (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL,
            user_id TEXT,
            question_set_id TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            started BOOLEAN DEFAULT 0,
            completed BOOLEAN DEFAULT 0,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (question_set_id) REFERENCES custom_question_sets(id)
        )
    """)
    
    # Create players table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS players (
            id TEXT PRIMARY KEY,
            quiz_id TEXT NOT NULL,
            username TEXT NOT NULL,
            score INTEGER DEFAULT 0,
            joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (quiz_id) REFERENCES quizzes(id),
            UNIQUE(quiz_id, username)
        )
    """)
    
    # Create player_answers table to track which questions players have answered
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS player_answers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            player_id TEXT NOT NULL,
            quiz_id TEXT NOT NULL,
            day_number INTEGER NOT NULL,
            answer TEXT NOT NULL,
            is_correct BOOLEAN NOT NULL,
            points_earned INTEGER NOT NULL,
            answered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            ai_verified BOOLEAN DEFAULT 0,
            ai_confidence INTEGER,
            ai_reasoning TEXT,
            FOREIGN KEY (player_id) REFERENCES players(id),
            UNIQUE(player_id, quiz_id, day_number)
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS quiz_question_reveals (
            quiz_id TEXT NOT NULL,
            day_number INTEGER NOT NULL,
            PRIMARY KEY (quiz_id, day_number),
            FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS quiz_presentation (
            quiz_id TEXT PRIMARY KEY REFERENCES quizzes(id) ON DELETE CASCADE,
            day_number INTEGER,
            revision INTEGER NOT NULL
        )
    """)

    init_team_tables(cursor)

    for table in ("questions", "custom_questions"):
        columns = {column[1] for column in cursor.execute(f"PRAGMA table_info({table})")}
        if "video_url" not in columns:
            cursor.execute(f"ALTER TABLE {table} ADD COLUMN video_url TEXT")
        if "intro_text" not in columns:
            cursor.execute(f"ALTER TABLE {table} ADD COLUMN intro_text TEXT")

    # Rounds that already had answers were visible before host-controlled reveals.
    cursor.execute("""
        INSERT OR IGNORE INTO quiz_question_reveals (quiz_id, day_number)
        SELECT DISTINCT answers.quiz_id, answers.day_number
        FROM player_answers AS answers JOIN quizzes ON quizzes.id = answers.quiz_id
    """)
    
    # Migration: Add missing columns to existing player_answers table if they don't exist
    try:
        cursor.execute("SELECT answered_at FROM player_answers LIMIT 1")
    except sqlite3.OperationalError:
        # Column doesn't exist, add it
        print("Migrating database: Adding answered_at column to player_answers table")
        cursor.execute("ALTER TABLE player_answers ADD COLUMN answered_at TIMESTAMP")
        # Update existing rows with current timestamp
        cursor.execute("UPDATE player_answers SET answered_at = CURRENT_TIMESTAMP WHERE answered_at IS NULL")
    
    try:
        cursor.execute("SELECT ai_verified FROM player_answers LIMIT 1")
    except sqlite3.OperationalError:
        # Column doesn't exist, add it
        print("Migrating database: Adding ai_verified column to player_answers table")
        cursor.execute("ALTER TABLE player_answers ADD COLUMN ai_verified BOOLEAN DEFAULT 0")
    
    try:
        cursor.execute("SELECT ai_confidence FROM player_answers LIMIT 1")
    except sqlite3.OperationalError:
        # Column doesn't exist, add it
        print("Migrating database: Adding ai_confidence column to player_answers table")
        cursor.execute("ALTER TABLE player_answers ADD COLUMN ai_confidence INTEGER")
    
    try:
        cursor.execute("SELECT ai_reasoning FROM player_answers LIMIT 1")
    except sqlite3.OperationalError:
        # Column doesn't exist, add it
        print("Migrating database: Adding ai_reasoning column to player_answers table")
        cursor.execute("ALTER TABLE player_answers ADD COLUMN ai_reasoning TEXT")
    
    conn.commit()
    conn.close()

# Initialize database on startup
init_db()

# Pydantic Models
class UserRegister(BaseModel):
    username: str
    email: EmailStr
    password: str

class UserLogin(BaseModel):
    email: EmailStr
    password: str

class Player(BaseModel):
    username: str

class Quiz(BaseModel):
    id: str
    host_id: str
    created_at: datetime
    started: bool
    players: List[dict]

class QuizCreate(BaseModel):
    question_set_id: Optional[str] = None  # If None, use standard questions

class Question(BaseModel):
    day_number: int
    question_text: str
    correct_answer: str
    image_1: Optional[str] = None
    image_2: Optional[str] = None
    image_3: Optional[str] = None
    image_4: Optional[str] = None
    image_5: Optional[str] = None
    video_url: Optional[str] = None
    intro_text: Optional[str] = None

    @field_validator("video_url")
    @classmethod
    def validate_video_url(cls, value: Optional[str]) -> Optional[str]:
        if not value or not value.strip():
            return None
        value = value.strip()
        if uploaded_video_url(value):
            return value
        parsed = urlsplit(value)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise ValueError("Use an HTTP or HTTPS video URL")
        return value

class CustomQuestionSetCreate(BaseModel):
    name: str

class AnswerSubmission(BaseModel):
    player_id: str
    quiz_id: str
    answer: str


class PresentationUpdate(BaseModel):
    day_number: Optional[int] = Field(ge=1, le=24)

# Helper Functions
def hash_password(password: str) -> str:
    """Hash a password using bcrypt"""
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(password.encode('utf-8'), salt).decode('utf-8')

def verify_password(password: str, hashed: str) -> bool:
    """Verify a password against its hash"""
    return bcrypt.checkpw(password.encode('utf-8'), hashed.encode('utf-8'))

def create_access_token(user_id: str, username: str) -> str:
    """Create JWT access token"""
    expires = datetime.utcnow() + timedelta(hours=ACCESS_TOKEN_EXPIRE_HOURS)
    to_encode = {
        "sub": user_id,
        "username": username,
        "exp": expires
    }
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

def verify_token(credentials: HTTPAuthorizationCredentials = Depends(security)) -> dict:
    """Verify JWT token and return user data"""
    try:
        token = credentials.credentials
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return {
            "user_id": payload.get("sub"),
            "username": payload.get("username")
        }
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired"
        )
    except jwt.JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token"
        )

app.include_router(team_router(lambda: DB_PATH, verify_token))


def check_answer_with_ai(
    player_answer: str, correct_answer: str, day_number: Optional[int] = None, question_text: str = "",
) -> dict:
    """
    Check if player's answer matches the correct answer.
    Uses rule-based validation first, with AI as fallback.
    Returns the scoring decision and any available grading metadata.
    """
    # Try rule-based validation first if we have a rule for this day
    if day_number is not None:
        validation_rule = get_validation_rule(day_number, correct_answer)
        if validation_rule:
            result = validate_answer(player_answer, validation_rule)
            
            # Keep custom list, date, and quantity rules authoritative.
            if result is not None and (
                result["is_correct"] or not USE_OPENAI or validation_rule.validation_type is not ValidationType.EXACT
            ):
                return {
                    "is_match": result["is_correct"],
                    "confidence": result["confidence"],
                    "reasoning": result["reasoning"],
                    "method": result["method"]
                }
            
    # Fallback: check for exact match (fast path)
    is_exact = matches_configured_answer(player_answer, correct_answer)
    if is_exact:
        return {
            "is_match": True,
            "confidence": 100,
            "reasoning": "Exact match",
            "method": "exact"
        }
    
    if USE_OPENAI:
        try:
            verdict = grade_openai_answer(player_answer, correct_answer, question_text)
        except (OpenAIGradingError, HTTPClientError, OSError, ValueError, TypeError, KeyError) as error:
            logger.warning("OpenAI answer grading unavailable (%s).", type(error).__name__)
            return {
                "is_match": False,
                "confidence": None,
                "reasoning": "No exact match. AI grading was unavailable.",
                "method": "exact_fallback",
            }
        reasons = {
            "equivalent": "OpenAI found the same complete answer.",
            "different": "OpenAI found a different or incomplete answer.",
            "uncertain": "OpenAI could not establish an unambiguous match.",
        }
        return {
            "is_match": verdict == "equivalent",
            "confidence": None,
            "reasoning": reasons[verdict],
            "method": "ai",
        }

    if not USE_OLLAMA:
        # Ollama is disabled, return no match
        return {
            "is_match": False,
            "confidence": 0,
            "reasoning": "No exact match (AI disabled)",
            "method": "exact"
        }
    
    try:
        prompt = f"""Compare these two answers and determine if they match, considering:
- Minor spelling mistakes (e.g., "Cristmas" vs "Christmas", "tvspel" vs "tv-spel")
- Different wordings that mean the same thing (e.g., "Santa Claus" vs "Father Christmas")
- Partial answers that capture the essential meaning
- Capitalization and punctuation differences
- For lists: items can be in any order, separators can vary (commas, "och"/"and", etc.)
- For lists: matching items even with spelling variations counts as correct

Player's answer: "{player_answer}"
Correct answer: "{correct_answer}"

If these are lists, check if they contain the same items (order doesn't matter).
Spelling variations and different separators (comma, "och", "and") should be accepted.

Respond ONLY in this exact format:
MATCH: YES or NO
CONFIDENCE: [0-100]
REASONING: [brief explanation]

Example response:
MATCH: YES
CONFIDENCE: 95
REASONING: Same list items in different order with minor spelling variations"""

        response = ollama.chat(
            model=OLLAMA_MODEL,
            messages=[{
                'role': 'user',
                'content': prompt
            }],
            options={
                'temperature': 0.1,  # Low temperature for more consistent results
                'num_predict': 100   # Limit response length
            }
        )
        
        response_text = response['message']['content'].strip()
        
        # Parse the response
        match_line = re.search(r'MATCH:\s*(YES|NO)', response_text, re.IGNORECASE)
        confidence_line = re.search(r'CONFIDENCE:\s*(\d+)', response_text)
        reasoning_line = re.search(r'REASONING:\s*(.+)', response_text, re.IGNORECASE)
        
        if not match_line or not confidence_line:
            raise ValueError("Invalid AI response format")
        
        is_match = match_line.group(1).upper() == "YES"
        confidence = int(confidence_line.group(1))
        reasoning = reasoning_line.group(1).strip() if reasoning_line else "AI evaluation"
        
        # Only accept if confidence meets threshold
        if is_match and confidence < OLLAMA_CONFIDENCE_THRESHOLD:
            is_match = False
            reasoning = f"Confidence {confidence}% below threshold {OLLAMA_CONFIDENCE_THRESHOLD}%"
        
        return {
            "is_match": is_match,
            "confidence": confidence,
            "reasoning": reasoning,
            "method": "ai"
        }
        
    except Exception as e:
        logger.warning("Ollama answer check failed (%s). Using exact matching.", type(e).__name__)
        # Fallback to exact match on error
        return {
            "is_match": is_exact,
            "confidence": 100 if is_exact else 0,
            "reasoning": f"AI unavailable, used exact match. Error: {str(e)}",
            "method": "exact_fallback"
        }

@app.get("/")
def root():
    return {"message": "Quiz API is running!"}


@app.get("/host/{quiz_id}/control", include_in_schema=False)
def host_control_page():
    if not FRONTEND_INDEX.is_file():
        raise HTTPException(status_code=404, detail="Frontend build not found")
    return FileResponse(FRONTEND_INDEX, headers={"Cache-Control": "no-cache"})


# Authentication Endpoints
@app.post("/api/auth/register")
def register(user: UserRegister):
    """Register a new user"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Check if username or email already exists
    cursor.execute("SELECT id FROM users WHERE username = ? OR email = ?", 
                  (user.username, user.email))
    if cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username or email already registered"
        )
    
    # Create new user
    user_id = str(uuid.uuid4())
    password_hash = hash_password(user.password)
    
    cursor.execute("""
        INSERT INTO users (id, username, email, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
    """, (user_id, user.username, user.email, password_hash, datetime.now()))
    
    conn.commit()
    conn.close()
    
    # Create access token
    token = create_access_token(user_id, user.username)
    
    return {
        "user_id": user_id,
        "username": user.username,
        "email": user.email,
        "access_token": token,
        "token_type": "bearer"
    }

@app.post("/api/auth/login")
def login(credentials: UserLogin):
    """Login and get access token"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, username, email, password_hash 
        FROM users WHERE email = ?
    """, (credentials.email,))
    
    user = cursor.fetchone()
    conn.close()
    
    if not user or not verify_password(credentials.password, user[3]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password"
        )
    
    # Create access token
    token = create_access_token(user[0], user[1])
    
    return {
        "user_id": user[0],
        "username": user[1],
        "email": user[2],
        "access_token": token,
        "token_type": "bearer"
    }

@app.get("/api/auth/me")
def get_current_user(user_data: dict = Depends(verify_token)):
    """Get current user information"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, username, email, created_at 
        FROM users WHERE id = ?
    """, (user_data["user_id"],))
    
    user = cursor.fetchone()
    conn.close()
    
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    return {
        "user_id": user[0],
        "username": user[1],
        "email": user[2],
        "created_at": user[3]
    }

@app.post("/api/quiz/create")
def create_quiz(quiz_data: Optional[QuizCreate] = None, user_data: dict = Depends(verify_token)):
    """Create a new quiz (authenticated users only)"""
    quiz_id = str(uuid.uuid4())[:8]  # Short unique ID
    host_id = str(uuid.uuid4())
    
    question_set_id = quiz_data.question_set_id if quiz_data else None
    
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # If question_set_id provided, verify it belongs to the user
    if question_set_id:
        cursor.execute("""
            SELECT id FROM custom_question_sets 
            WHERE id = ? AND user_id = ?
        """, (question_set_id, user_data["user_id"]))
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Question set not found or does not belong to user"
            )
    
    cursor.execute("""
        INSERT INTO quizzes (id, host_id, user_id, question_set_id, created_at, started)
        VALUES (?, ?, ?, ?, ?, 0)
    """, (quiz_id, host_id, user_data["user_id"], question_set_id, datetime.now()))
    
    conn.commit()
    conn.close()
    
    return {
        "quiz_id": quiz_id,
        "host_id": host_id,
        "user_id": user_data["user_id"],
        "question_set_id": question_set_id,
        "mode": "solo",
        "join_link": f"{FRONTEND_URL}/join/{quiz_id}"
    }

@app.get("/api/quiz/{quiz_id}/check")
def check_quiz_exists(quiz_id: str):
    """Public endpoint to check if a quiz exists (for join page)"""
    with closing(sqlite3.connect(DB_PATH)) as conn:
        row = conn.execute("SELECT id, started FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Quiz not found")
        draw = load_draw(conn, quiz_id)
        signup_open = not draw or draw["stage"] == "join"
        result = {
            "id": row[0],
            "started": bool(row[1]),
            "mode": "team" if draw else "solo",
            "signup_open": signup_open,
        }
        if draw and signup_open:
            result["team_numbers"] = [
                number for (number,) in conn.execute(
                    "SELECT team_number FROM quiz_teams WHERE quiz_id = ? ORDER BY team_number", (quiz_id,),
                )
            ]
        return result

@app.get("/api/quiz/{quiz_id}")
def get_quiz(quiz_id: str, user_data: dict = Depends(verify_token)):
    """Get quiz details - requires authentication and ownership"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, user_id, created_at, started, question_set_id
        FROM quizzes WHERE id = ?
    """, (quiz_id,))
    
    row = cursor.fetchone()
    draw = load_draw(conn, quiz_id) if row else None
    conn.close()
    
    if not row:
        raise HTTPException(status_code=404, detail="Quiz not found")
    
    # Verify ownership
    if row[1] != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Access denied - not the quiz owner")
    
    return {
        "quiz_id": row[0],
        "user_id": row[1],
        "created_at": row[2],
        "started": bool(row[3]),
        "question_set_id": row[4],
        "mode": "team" if draw else "solo",
        "join_link": f"{FRONTEND_URL}/join/{quiz_id}",
    }

@app.post("/api/quiz/{quiz_id}/join")
def join_quiz(quiz_id: str, player: Player):
    """Add a player to the quiz or rejoin with existing username"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    cursor.execute("BEGIN IMMEDIATE")
    
    # Check if quiz exists
    cursor.execute("SELECT started FROM quizzes WHERE id = ?", (quiz_id,))
    quiz_row = cursor.fetchone()
    
    if not quiz_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found")
    if load_draw(conn, quiz_id):
        conn.close()
        raise HTTPException(409, "This quiz uses team signup.")
    
    # Check if username already exists in this quiz
    cursor.execute("""
        SELECT id, score FROM players WHERE quiz_id = ? AND username = ?
    """, (quiz_id, player.username))
    
    existing_player = cursor.fetchone()
    
    if existing_player:
        # Player is rejoining - return their existing data
        conn.close()
        return {
            "player_id": existing_player[0],
            "username": player.username,
            "quiz_id": quiz_id,
            "score": existing_player[1],
            "started": bool(quiz_row[0]),
            "rejoined": True
        }
    
    # New player joining
    if quiz_row[0]:  # started is True
        conn.close()
        raise HTTPException(status_code=400, detail="Quiz already started, cannot join as a new player")
    
    player_id = str(uuid.uuid4())
    
    cursor.execute("""
        INSERT INTO players (id, quiz_id, username, score, joined_at)
        VALUES (?, ?, ?, 0, ?)
    """, (player_id, quiz_id, player.username, datetime.now().isoformat()))
    
    conn.commit()
    conn.close()
    
    return {
        "player_id": player_id,
        "username": player.username,
        "quiz_id": quiz_id,
        "score": 0,
        "started": False,
        "rejoined": False
    }

@app.get("/api/quiz/{quiz_id}/players")
def get_players(quiz_id: str):
    """Get all players in a quiz"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Check if quiz exists
    cursor.execute("SELECT id FROM quizzes WHERE id = ?", (quiz_id,))
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found")
    
    # Get all players
    cursor.execute("""
        SELECT id, username, score, joined_at
        FROM players WHERE quiz_id = ?
        ORDER BY joined_at
    """, (quiz_id,))
    
    rows = cursor.fetchall()
    conn.close()
    
    players = [
        {
            "player_id": row[0],
            "player_name": row[1],
            "id": row[0],  # Keep for backward compatibility
            "username": row[1],  # Keep for backward compatibility
            "score": row[2],
            "joined_at": row[3]
        }
        for row in rows
    ]
    
    return {"players": players}

@app.get("/api/quiz/{quiz_id}/leaderboard")
def get_leaderboard(quiz_id: str, request: Request):
    """Get ranked players and the calendar previews for days they have all answered."""
    with closing(sqlite3.connect(DB_PATH)) as conn:
        cursor = conn.cursor()
        cursor.execute("BEGIN")
        cursor.execute("SELECT question_set_id FROM quizzes WHERE id = ?", (quiz_id,))
        quiz = cursor.fetchone()
        if not quiz:
            raise HTTPException(status_code=404, detail="Quiz not found")

        cursor.execute("""
            SELECT id, username, score
            FROM players WHERE quiz_id = ?
            ORDER BY score DESC, joined_at ASC
        """, (quiz_id,))
        rows = cursor.fetchall()
        completed_days = {}

        if rows:
            cursor.execute("""
                SELECT answers.day_number
                FROM player_answers AS answers
                JOIN players ON players.id = answers.player_id AND players.quiz_id = answers.quiz_id
                WHERE answers.quiz_id = ?
                GROUP BY answers.day_number
                HAVING COUNT(DISTINCT answers.player_id) = ?
            """, (quiz_id, len(rows)))
            for (day_number,) in cursor.fetchall():
                question = get_question_for_day(cursor, day_number, quiz[0])
                image = next((image for image in question[3:8] if image), None) if question else None
                completed_days[day_number] = {
                    "image_url": get_full_image_url(image, request),
                    "has_video": bool(question and question[8]),
                }
    
    leaderboard = []
    current_rank = 1
    for idx, row in enumerate(rows):
        leaderboard.append({
            "rank": current_rank,
            "player_id": row[0],
            "username": row[1],
            "score": row[2]
        })
        # Only increment rank if next player has different score
        if idx + 1 < len(rows) and rows[idx + 1][2] != row[2]:
            current_rank = idx + 2
    
    return {"leaderboard": leaderboard, "completed_days": completed_days}

@app.post("/api/quiz/{quiz_id}/start")
def start_quiz(
    quiz_id: str, host_id: Optional[str] = None,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(optional_security),
):
    with closing(sqlite3.connect(DB_PATH)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        quiz = db.execute("SELECT host_id, user_id FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()
        if not quiz:
            raise HTTPException(404, "Quiz not found")
        draw = load_draw(db, quiz_id)
        if credentials:
            owner_id = verify_token(credentials)["user_id"]
            if not owner_id or owner_id != quiz[1]:
                raise HTTPException(403, "Only the organizer can start the quiz.")
        elif draw or host_id != quiz[0]:
            raise HTTPException(403, "Only the organizer can start the quiz.")

        if draw and not everyone_joined(db, quiz_id, draw):
            raise HTTPException(409, "Wait until every team has joined.")
        if not draw and not db.execute("SELECT 1 FROM players WHERE quiz_id = ?", (quiz_id,)).fetchone():
            raise HTTPException(400, "Need at least one player to start")
        db.execute("UPDATE quizzes SET started = 1 WHERE id = ?", (quiz_id,))

    return {"message": "Quiz started!", "started": True}

@app.put("/api/player/{player_id}/score")
def update_score(player_id: str, score: int):
    """Update player score"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("SELECT id FROM players WHERE id = ?", (player_id,))
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=404, detail="Player not found")
    if conn.execute("SELECT 1 FROM quiz_teams WHERE player_id = ?", (player_id,)).fetchone():
        conn.close()
        raise HTTPException(403, "Use the organizer's quiz results to update team scores.")
    
    cursor.execute("UPDATE players SET score = ? WHERE id = ?", (score, player_id))
    conn.commit()
    conn.close()
    
    return {"player_id": player_id, "score": score}

# Custom Question Set Endpoints
@app.post("/api/question-sets")
def create_question_set(data: CustomQuestionSetCreate, user_data: dict = Depends(verify_token)):
    """Create a new custom question set for a user"""
    question_set_id = str(uuid.uuid4())
    
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        INSERT INTO custom_question_sets (id, user_id, name, created_at)
        VALUES (?, ?, ?, ?)
    """, (question_set_id, user_data["user_id"], data.name, datetime.now()))
    
    conn.commit()
    conn.close()
    
    return {
        "question_set_id": question_set_id,
        "name": data.name,
        "user_id": user_data["user_id"]
    }

@app.get("/api/images")
def list_available_images():
    """Get list of available images in the images directory"""
    images = []
    for ext in ['*.jpg', '*.jpeg', '*.png', '*.gif', '*.webp']:
        images.extend([f.name for f in IMAGES_DIR.glob(ext)])
    
    return {
        "images": [
            {
                "name": img,
                "url": f"/api/image/{img}"
            }
            for img in sorted(images)
        ]
    }

@app.get("/api/image/{filename}")
def get_image(filename: str):
    """Serve an image file from the images directory"""
    file_path = IMAGES_DIR / filename
    
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")
    
    # Security check - make sure the file is actually in the images directory
    if not str(file_path.resolve()).startswith(str(IMAGES_DIR.resolve())):
        raise HTTPException(status_code=403, detail="Access denied")
    
    return FileResponse(file_path)

@app.api_route(MEDIA_ROUTE + "{filename}", methods=["GET", "HEAD"], include_in_schema=False)
def get_uploaded_question_media(filename: str, request: Request):
    return serve_media(media_directory(DB_PATH), filename, request)

@app.get("/api/question-sets")
def get_user_question_sets(user_data: dict = Depends(verify_token)):
    """Get all question sets for the current user"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, name, is_default, created_at,
               (SELECT COUNT(*) FROM custom_questions WHERE question_set_id = custom_question_sets.id) as question_count
        FROM custom_question_sets 
        WHERE user_id = ?
        ORDER BY created_at DESC
    """, (user_data["user_id"],))
    
    rows = cursor.fetchall()
    conn.close()
    
    question_sets = [
        {
            "id": row[0],
            "name": row[1],
            "is_default": bool(row[2]),
            "created_at": row[3],
            "question_count": row[4]
        }
        for row in rows
    ]
    
    return {"question_sets": question_sets}

@app.post("/api/question-sets/{set_id}/questions")
def create_custom_question(set_id: str, question: Question, user_data: dict = Depends(verify_token)):
    """Add a question to a custom question set"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    # Check if question already exists for this day
    cursor.execute("""
        SELECT id, question_text FROM custom_questions 
        WHERE question_set_id = ? AND day_number = ?
    """, (set_id, question.day_number))
    
    existing = cursor.fetchone()
    if existing:
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Question for day {question.day_number} already exists in this set (ID: {existing[0]}). Delete it first or choose a different day."
        )
    
    try:
        cursor.execute("""
            INSERT INTO custom_questions 
            (question_set_id, day_number, question_text, correct_answer, image_1, image_2, image_3, image_4, image_5, video_url, intro_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (set_id, question.day_number, question.question_text, question.correct_answer,
              question.image_1, question.image_2, question.image_3, question.image_4, question.image_5,
              question.video_url, question.intro_text))
        
        conn.commit()
        question_id = cursor.lastrowid
        conn.close()
        
        return {"message": "Custom question created", "id": question_id}
    except sqlite3.IntegrityError as e:
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Database constraint error: {str(e)}"
        )

@app.get("/api/question-sets/{set_id}/questions")
def get_custom_questions(set_id: str, request: Request, user_data: dict = Depends(verify_token)):
    """Get all questions in a custom question set"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    cursor.execute("""
        SELECT id, day_number, question_text, correct_answer, image_1, image_2, image_3, image_4, image_5, video_url, intro_text
        FROM custom_questions
        WHERE question_set_id = ?
        ORDER BY day_number
    """, (set_id,))
    
    rows = cursor.fetchall()
    conn.close()
    
    questions = [
        {
            "id": row[0],
            "day_number": row[1],
            "question_text": row[2],
            "correct_answer": row[3],
            "image_1": row[4],
            "image_2": row[5],
            "image_3": row[6],
            "image_4": row[7],
            "image_5": row[8],
            "video_url": row[9],
            "intro_text": row[10],
            "images": [get_full_image_url(img, request) for img in [row[4], row[5], row[6], row[7], row[8]] if img]
        }
        for row in rows
    ]
    
    return {"questions": questions}

@app.put("/api/question-sets/{set_id}/questions/{day_number}")
def update_custom_question(set_id: str, day_number: int, data: Question, user_data: dict = Depends(verify_token)):
    """Update a specific question in a custom question set"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    # Check if question exists
    cursor.execute("""
        SELECT id FROM custom_questions 
        WHERE question_set_id = ? AND day_number = ?
    """, (set_id, day_number))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Question for day {day_number} not found in this set"
        )
    
    # Update the question
    cursor.execute("""
        UPDATE custom_questions 
        SET question_text = ?, correct_answer = ?,
            image_1 = ?, image_2 = ?, image_3 = ?, image_4 = ?, image_5 = ?,
            video_url = CASE WHEN ? THEN ? ELSE video_url END,
            intro_text = CASE WHEN ? THEN ? ELSE intro_text END
        WHERE question_set_id = ? AND day_number = ?
    """, (
        data.question_text,
        data.correct_answer,
        data.image_1 or None,
        data.image_2 or None,
        data.image_3 or None,
        data.image_4 or None,
        data.image_5 or None,
        "video_url" in data.model_fields_set,
        data.video_url,
        "intro_text" in data.model_fields_set,
        data.intro_text,
        set_id,
        day_number
    ))
    
    conn.commit()
    conn.close()
    
    return {"message": "Question updated successfully"}


def require_question_set_owner(set_id, user_data):
    with closing(sqlite3.connect(DB_PATH)) as db:
        owner = db.execute(
            "SELECT 1 FROM custom_question_sets WHERE id = ? AND user_id = ?", (set_id, user_data["user_id"]),
        ).fetchone()
    if not owner:
        raise HTTPException(404, "Question set not found")


def save_question_with_files(set_id, edit, form, user_data):
    metadata, files = upload_fields(form)
    try:
        question = Question.model_validate_json(metadata)
    except ValidationError as error:
        raise HTTPException(422, error.errors()[0]["msg"]) from error
    with ExitStack() as cleanup:
        directory = media_directory(DB_PATH)
        try:
            links = {
                field: save_media(directory, file, field == "video_url", cleanup)
                for field, file in files.items()
            }
        except OSError as error:
            raise HTTPException(500, "Could not save the selected media.") from error
        question = question.model_copy(update=links)
        if edit:
            result = update_custom_question(set_id, question.day_number, question, user_data)
        else:
            result = create_custom_question(set_id, question, user_data)
        cleanup.pop_all()
        return result


@app.post("/api/question-sets/{set_id}/questions-with-media")
async def upload_custom_question(
    set_id: str, request: Request, edit: bool = False, user_data: dict = Depends(verify_token),
):
    await run_in_threadpool(require_question_set_owner, set_id, user_data)
    form = await parse_question_upload(request)
    try:
        return await run_in_threadpool(save_question_with_files, set_id, edit, form, user_data)
    finally:
        await form.close()


@app.delete("/api/question-sets/{set_id}/questions/{day_number}")
def delete_custom_question(set_id: str, day_number: int, user_data: dict = Depends(verify_token)):
    """Delete a specific question from a custom question set"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    # Delete the question
    cursor.execute("""
        DELETE FROM custom_questions 
        WHERE question_set_id = ? AND day_number = ?
    """, (set_id, day_number))
    
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Question for day {day_number} not found in this set"
        )
    
    conn.commit()
    conn.close()
    
    return {"message": f"Question for day {day_number} deleted successfully"}

@app.delete("/api/question-sets/{set_id}")
def delete_question_set(set_id: str, user_data: dict = Depends(verify_token)):
    """Delete a custom question set and all its questions"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    # Delete all questions in the set
    cursor.execute("DELETE FROM custom_questions WHERE question_set_id = ?", (set_id,))
    
    # Delete the question set
    cursor.execute("DELETE FROM custom_question_sets WHERE id = ?", (set_id,))
    
    conn.commit()
    conn.close()
    
    return {"message": "Question set deleted"}

@app.put("/api/question-sets/{set_id}/default")
def set_default_question_set(set_id: str, user_data: dict = Depends(verify_token)):
    """Set a question set as the default for this user"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the question set belongs to the user
    cursor.execute("""
        SELECT id FROM custom_question_sets WHERE id = ? AND user_id = ?
    """, (set_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Question set not found"
        )
    
    # Remove default from all user's question sets
    cursor.execute("""
        UPDATE custom_question_sets SET is_default = 0 WHERE user_id = ?
    """, (user_data["user_id"],))
    
    # Set this one as default
    cursor.execute("""
        UPDATE custom_question_sets SET is_default = 1 WHERE id = ?
    """, (set_id,))
    
    conn.commit()
    conn.close()
    
    return {"message": "Default question set updated"}

# Quiz History Endpoints
@app.get("/api/user/quiz-history")
def get_quiz_history(user_data: dict = Depends(verify_token)):
    """Get all quizzes hosted by the current user"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    cursor.execute("BEGIN")
    
    # Get the total number of questions available
    cursor.execute("SELECT COUNT(*) FROM questions")
    total_questions = cursor.fetchone()[0]
    
    cursor.execute("""
        SELECT q.id, q.created_at, q.started, q.completed,
               COUNT(DISTINCT p.id) as player_count,
               MAX(p.score) as top_score,
               cqs.name as question_set_name,
               q.question_set_id
        FROM quizzes q
        LEFT JOIN players p ON q.id = p.quiz_id
        LEFT JOIN custom_question_sets cqs ON q.question_set_id = cqs.id
        WHERE q.user_id = ?
        GROUP BY q.id
        ORDER BY q.created_at DESC
    """, (user_data["user_id"],))
    
    rows = cursor.fetchall()

    player_names = {}
    for quiz_id, username in cursor.execute("""
        SELECT p.quiz_id, p.username
        FROM players p JOIN quizzes q ON q.id = p.quiz_id
        WHERE q.user_id = ?
        ORDER BY p.username COLLATE NOCASE, p.username
    """, (user_data["user_id"],)):
        player_names.setdefault(quiz_id, []).append(username)
    
    quizzes = []
    for row in rows:
        quiz_id = row[0]
        player_count = row[4]
        question_set_id = row[7]
        
        # Determine number of questions for this quiz
        if question_set_id:
            cursor.execute("SELECT COUNT(*) FROM custom_questions WHERE question_set_id = ?", (question_set_id,))
            num_questions = cursor.fetchone()[0]
        else:
            num_questions = total_questions
        
        # Check if all players have answered all questions
        all_completed = False
        if player_count > 0 and num_questions > 0:
            cursor.execute("""
                SELECT COUNT(*) FROM players p
                WHERE p.quiz_id = ?
                AND (SELECT COUNT(*) FROM player_answers WHERE player_id = p.id AND quiz_id = p.quiz_id) = ?
            """, (quiz_id, num_questions))
            completed_players = cursor.fetchone()[0]
            all_completed = completed_players == player_count
        
        quizzes.append({
            "quiz_id": row[0],
            "created_at": row[1],
            "started": bool(row[2]),
            "completed": bool(row[3]),
            "player_count": player_count,
            "player_names": player_names.get(quiz_id, []),
            "top_score": row[5] or 0,
            "question_set_name": row[6] or "Standard Questions",
            "all_completed": all_completed
        })
    
    conn.close()
    return {"quizzes": quizzes}

@app.delete("/api/quiz/{quiz_id}")
def delete_quiz(quiz_id: str, user_data: dict = Depends(verify_token)):
    """Delete a quiz and all associated data"""
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        require_quiz_owner(conn, quiz_id, user_data)
        conn.execute("DELETE FROM player_answers WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM quiz_teams WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM quiz_team_draws WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM players WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM quiz_question_reveals WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM quiz_presentation WHERE quiz_id = ?", (quiz_id,))
        conn.execute("DELETE FROM quizzes WHERE id = ?", (quiz_id,))

    return {"message": "Quiz deleted successfully"}

@app.get("/api/quiz/{quiz_id}/results")
def get_quiz_results(quiz_id: str, user_data: dict = Depends(verify_token)):
    """Get detailed results for a specific quiz"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the quiz belongs to the user
    cursor.execute("""
        SELECT id FROM quizzes WHERE id = ? AND user_id = ?
    """, (quiz_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Quiz not found"
        )
    
    # Get player results
    cursor.execute("""
        SELECT p.id, p.username, p.score,
               COUNT(pa.id) as questions_answered,
               SUM(CASE WHEN pa.is_correct = 1 THEN 1 ELSE 0 END) as correct_answers
        FROM players p
        LEFT JOIN player_answers pa ON p.id = pa.player_id AND p.quiz_id = pa.quiz_id
        WHERE p.quiz_id = ?
        GROUP BY p.id
        ORDER BY p.score DESC
    """, (quiz_id,))
    
    rows = cursor.fetchall()
    conn.close()
    
    players = [
        {
            "player_id": row[0],
            "username": row[1],
            "score": row[2],
            "questions_answered": row[3] or 0,
            "correct_answers": row[4] or 0
        }
        for row in rows
    ]
    
    return {"players": players}

@app.get("/api/quiz/{quiz_id}/player/{player_id}/answers")
def get_player_answers(quiz_id: str, player_id: str, user_data: dict = Depends(verify_token)):
    """Get all answers for a specific player in a quiz"""
    try:
        conn = sqlite3.connect(DB_PATH)
        cursor = conn.cursor()
        
        # Verify the quiz belongs to the user
        cursor.execute("""
            SELECT id, question_set_id FROM quizzes WHERE id = ? AND user_id = ?
        """, (quiz_id, user_data["user_id"]))
        
        quiz_row = cursor.fetchone()
        if not quiz_row:
            conn.close()
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Quiz not found"
            )
        
        question_set_id = quiz_row[1]
        
        # Get player answers with question details
        cursor.execute("""
            SELECT pa.day_number, pa.answer, pa.is_correct, pa.points_earned, pa.answered_at,
                   COALESCE(cq.question_text, q.question_text) as question_text,
                   COALESCE(cq.correct_answer, q.correct_answer) as correct_answer,
                   pa.ai_verified, pa.ai_confidence, pa.ai_reasoning
            FROM player_answers pa
            LEFT JOIN custom_questions cq ON pa.day_number = cq.day_number AND cq.question_set_id = ?
            LEFT JOIN questions q ON pa.day_number = q.day_number
            WHERE pa.player_id = ? AND pa.quiz_id = ?
            ORDER BY pa.day_number
        """, (question_set_id, player_id, quiz_id))
        
        rows = cursor.fetchall()
        conn.close()
        
        answers = [
            {
                "day_number": row[0],
                "player_answer": row[1],
                "is_correct": bool(row[2]),
                "points_earned": row[3],
                "answered_at": row[4],
                "question_text": row[5],
                "correct_answer": row[6],
                "ai_verified": bool(row[7]) if row[7] is not None else False,
                "ai_confidence": row[8],
                "ai_reasoning": row[9]
            }
            for row in rows
        ]
        
        return {"answers": answers}
    except HTTPException:
        raise
    except Exception as e:
        print(f"Error in get_player_answers: {str(e)}")
        print(f"Quiz ID: {quiz_id}, Player ID: {player_id}")
        import traceback
        traceback.print_exc()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Internal server error: {str(e)}"
        )

class ScoreUpdate(BaseModel):
    score: int

@app.put("/api/quiz/{quiz_id}/player/{player_id}/score")
def update_player_score(quiz_id: str, player_id: str, score_update: ScoreUpdate, user_data: dict = Depends(verify_token)):
    """Update a player's total score"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Verify the quiz belongs to the user
    cursor.execute("""
        SELECT id FROM quizzes WHERE id = ? AND user_id = ?
    """, (quiz_id, user_data["user_id"]))
    
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Quiz not found"
        )
    
    # Update player score
    cursor.execute("""
        UPDATE players SET score = ? WHERE id = ? AND quiz_id = ?
    """, (score_update.score, player_id, quiz_id))
    
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Player not found"
        )
    
    conn.commit()
    conn.close()
    
    return {"message": "Score updated successfully", "new_score": score_update.score}

class AnswerUpdate(BaseModel):
    is_correct: bool
    points_earned: int

@app.get("/api/quiz/{quiz_id}/player/{player_id}/answer/{day_number}")
def check_player_answer(quiz_id: str, player_id: str, day_number: int):
    """Check if a player has answered a specific day"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id FROM player_answers 
        WHERE quiz_id = ? AND player_id = ? AND day_number = ?
    """, (quiz_id, player_id, day_number))
    
    answer = cursor.fetchone()
    conn.close()
    
    if answer:
        return {"has_answered": True}
    else:
        raise HTTPException(status_code=404, detail="No answer found")

@app.put("/api/quiz/{quiz_id}/player/{player_id}/answer/{day_number}")
def update_player_answer(quiz_id: str, player_id: str, day_number: int, answer_update: AnswerUpdate, user_data: dict = Depends(verify_token)):
    """Update a player's answer (toggle correctness and points)"""
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        require_quiz_owner(conn, quiz_id, user_data)
        old_row = conn.execute("""
            SELECT points_earned FROM player_answers
            WHERE player_id = ? AND quiz_id = ? AND day_number = ?
        """, (player_id, quiz_id, day_number)).fetchone()
        if not old_row:
            raise HTTPException(404, "Answer not found")
        points_difference = answer_update.points_earned - old_row[0]

        conn.execute("""
            UPDATE player_answers SET is_correct = ?, points_earned = ?
            WHERE player_id = ? AND quiz_id = ? AND day_number = ?
        """, (answer_update.is_correct, answer_update.points_earned, player_id, quiz_id, day_number))
        conn.execute("""
            UPDATE players SET score = score + ? WHERE id = ? AND quiz_id = ?
        """, (points_difference, player_id, quiz_id))
    
    return {
        "message": "Answer updated successfully",
        "is_correct": answer_update.is_correct,
        "points_earned": answer_update.points_earned,
        "points_difference": points_difference
    }

# Question endpoints
@app.post("/api/questions")
def create_question(question: Question):
    """Create a new question (admin/setup endpoint)"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    try:
        cursor.execute("""
            INSERT INTO questions (day_number, question_text, correct_answer, image_1, image_2, image_3, image_4, image_5, video_url, intro_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (question.day_number, question.question_text, question.correct_answer, 
              question.image_1, question.image_2, question.image_3, question.image_4, question.image_5,
              question.video_url, question.intro_text))
        conn.commit()
        question_id = cursor.lastrowid
        conn.close()
        return {"message": "Question created", "id": question_id}
    except sqlite3.IntegrityError:
        conn.close()
        raise HTTPException(status_code=400, detail="Question for this day already exists")

def get_question_for_day(cursor, day_number: int, question_set_id: Optional[str]):
    fields = "day_number, question_text, correct_answer, image_1, image_2, image_3, image_4, image_5, video_url, intro_text"
    if question_set_id:
        cursor.execute(f"""
            SELECT {fields}
            FROM custom_questions WHERE question_set_id = ? AND day_number = ?
        """, (question_set_id, day_number))
        row = cursor.fetchone()
        if row:
            return row

    cursor.execute(f"SELECT {fields} FROM questions WHERE day_number = ?", (day_number,))
    return cursor.fetchone()

def get_quiz_question_state(cursor, quiz_id: str, day_number: int):
    cursor.execute("""
        SELECT question_set_id, user_id, EXISTS (
            SELECT 1 FROM quiz_question_reveals
            WHERE quiz_id = quizzes.id AND day_number = ?
        )
        FROM quizzes WHERE id = ?
    """, (day_number, quiz_id))
    return cursor.fetchone()


def require_quiz_owner(conn, quiz_id, user_data):
    quiz = conn.execute("""
        SELECT question_set_id, started FROM quizzes WHERE id = ? AND user_id = ?
    """, (quiz_id, user_data["user_id"])).fetchone()
    if not quiz:
        raise HTTPException(404, "Quiz not found")
    return quiz


def read_presentation(conn, quiz_id):
    row = conn.execute(
        "SELECT day_number, revision FROM quiz_presentation WHERE quiz_id = ?", (quiz_id,),
    ).fetchone()
    return {"day_number": row[0], "revision": row[1]} if row else {"day_number": None, "revision": 0}


def set_presentation(conn, quiz_id, day_number):
    conn.execute("""
        INSERT INTO quiz_presentation (quiz_id, day_number, revision) VALUES (?, ?, 1)
        ON CONFLICT(quiz_id) DO UPDATE SET day_number = excluded.day_number, revision = revision + 1
    """, (quiz_id, day_number))
    return read_presentation(conn, quiz_id)


def round_answers(conn, quiz_id, day_number):
    return conn.execute("""
        SELECT p.id, p.username, a.id, a.answer, a.is_correct, a.points_earned
        FROM players AS p LEFT JOIN player_answers AS a
        ON a.player_id = p.id AND a.quiz_id = p.quiz_id AND a.day_number = ?
        WHERE p.quiz_id = ?
        ORDER BY p.joined_at, p.id
    """, (day_number, quiz_id)).fetchall()


@app.get("/api/quiz/{quiz_id}/presentation")
def get_presentation(quiz_id: str, response: Response, user_data: dict = Depends(verify_token)):
    with closing(sqlite3.connect(DB_PATH)) as conn:
        require_quiz_owner(conn, quiz_id, user_data)
        response.headers["Cache-Control"] = "no-store"
        return read_presentation(conn, quiz_id)


@app.put("/api/quiz/{quiz_id}/presentation")
def update_presentation(quiz_id: str, update: PresentationUpdate, user_data: dict = Depends(verify_token)):
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        set_id, started = require_quiz_owner(conn, quiz_id, user_data)
        if not started:
            raise HTTPException(409, "Start the quiz from the waiting room first.")
        if update.day_number is not None and not get_question_for_day(conn.cursor(), update.day_number, set_id):
            raise HTTPException(404, "Question not found")
        return set_presentation(conn, quiz_id, update.day_number)


@app.get("/api/quiz/{quiz_id}/control")
def get_host_control(
    quiz_id: str, response: Response, day_number: Optional[int] = None, user_data: dict = Depends(verify_token),
):
    with closing(sqlite3.connect(DB_PATH)) as conn:
        conn.execute("BEGIN")
        set_id, started = require_quiz_owner(conn, quiz_id, user_data)
        presentation = read_presentation(conn, quiz_id)
        days = [day for (day,) in conn.execute("""
            SELECT day_number FROM questions WHERE day_number BETWEEN 1 AND 24
            UNION
            SELECT day_number FROM custom_questions WHERE question_set_id = ? AND day_number BETWEEN 1 AND 24
            ORDER BY day_number
        """, (set_id,))]
        revealed_days = {day for (day,) in conn.execute(
            "SELECT day_number FROM quiz_question_reveals WHERE quiz_id = ?", (quiz_id,),
        )}
        selected = day_number if day_number is not None else presentation["day_number"]
        if selected is None and days:
            selected = next((day for day in days if day not in revealed_days), days[-1])
        row = get_question_for_day(conn.cursor(), selected, set_id) if selected in days else None
        answers = round_answers(conn, quiz_id, selected) if row else []
        response.headers["Cache-Control"] = "no-store"
        return {
            "started": bool(started),
            "days": days,
            "presentation": presentation,
            "question": {
                "day_number": row[0], "question_text": row[1], "correct_answer": row[2],
                "intro_text": row[9], "revealed": selected in revealed_days,
            } if row else None,
            "players": [
                {
                    "id": player_id, "name": name, "has_answered": answer_id is not None,
                    "answer": answer, "is_correct": bool(correct) if answer_id is not None else None,
                    "points_earned": points,
                }
                for player_id, name, answer_id, answer, correct, points in answers
            ],
        }


@app.get("/api/quiz/{quiz_id}/questions/{day_number}/progress")
def get_round_progress(quiz_id: str, day_number: int, response: Response, user_data: dict = Depends(verify_token)):
    with closing(sqlite3.connect(DB_PATH)) as conn:
        require_quiz_owner(conn, quiz_id, user_data)
        response.headers["Cache-Control"] = "no-store"
        return {"players": [
            {"id": player_id, "name": name, "has_answered": answer_id is not None}
            for player_id, name, answer_id, *_ in round_answers(conn, quiz_id, day_number)
        ]}

@app.get("/api/questions/standard")
def get_standard_questions(user_data: dict = Depends(verify_token)):
    """List the standard questions for the organizer's quiz setup preview."""
    with closing(sqlite3.connect(DB_PATH)) as conn:
        rows = conn.execute(
            "SELECT day_number, question_text FROM questions ORDER BY day_number"
        ).fetchall()
    return {"questions": [
        {"day_number": day, "question_text": question} for day, question in rows
    ]}


@app.get("/api/questions/{day_number}")
def get_question(day_number: int, request: Request, response: Response, quiz_id: Optional[str] = None):
    """Return intro media and withhold the question text until the host reveals it."""
    with closing(sqlite3.connect(DB_PATH)) as conn:
        cursor = conn.cursor()
        question_set_id, revealed = None, True
        if quiz_id:
            quiz = get_quiz_question_state(cursor, quiz_id, day_number)
            if not quiz:
                raise HTTPException(status_code=404, detail="Quiz not found")
            question_set_id, _, revealed = quiz

        row = get_question_for_day(cursor, day_number, question_set_id)

    if not row:
        raise HTTPException(status_code=404, detail="Question not found")

    response.headers["Cache-Control"] = "no-store"
    return {
        "day_number": row[0],
        "question_text": row[1] if revealed else None,
        "images": [get_full_image_url(image, request) for image in row[3:8] if image],
        "video_url": row[8],
    }

@app.post("/api/quiz/{quiz_id}/questions/{day_number}/reveal")
def reveal_question(quiz_id: str, day_number: int, user_data: dict = Depends(verify_token)):
    """Reveal a question for this quiz. Repeated requests keep the round revealed."""
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        cursor = conn.cursor()
        conn.execute("BEGIN IMMEDIATE")
        set_id, started = require_quiz_owner(conn, quiz_id, user_data)
        if not started:
            raise HTTPException(409, "Start the quiz from the waiting room first.")
        if not 1 <= day_number <= 24:
            raise HTTPException(404, "Question not found")
        row = get_question_for_day(cursor, day_number, set_id)
        if not row:
            raise HTTPException(status_code=404, detail="Question not found")

        cursor.execute("""
            INSERT OR IGNORE INTO quiz_question_reveals (quiz_id, day_number) VALUES (?, ?)
        """, (quiz_id, day_number))
        set_presentation(conn, quiz_id, day_number)
        return {"question_text": row[1]}

@app.post("/api/questions/{day_number}/answer")
def submit_answer(day_number: int, submission: AnswerSubmission, x_team_token: Optional[str] = Header(default=None)):
    """Submit and check answer for a question"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()

    quiz = get_quiz_question_state(cursor, submission.quiz_id, day_number)
    if not quiz:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found")
    if not conn.execute(
        "SELECT 1 FROM players WHERE id = ? AND quiz_id = ?",
        (submission.player_id, submission.quiz_id),
    ).fetchone():
        conn.close()
        raise HTTPException(403, "Join this quiz before submitting an answer.")
    if load_draw(conn, submission.quiz_id):
        try:
            started = conn.execute("SELECT started FROM quizzes WHERE id = ?", (submission.quiz_id,)).fetchone()
            if not started or not started[0]:
                raise HTTPException(409, "Wait for the organizer to start the quiz.")
            require_team_device(conn, submission.quiz_id, submission.player_id, x_team_token)
        except HTTPException:
            conn.close()
            raise
    question_set_id, _, revealed = quiz
    if not revealed:
        conn.close()
        raise HTTPException(status_code=403, detail="The host has not revealed this question yet")
    
    # Check if player must complete previous day first (sequential access)
    if day_number > 1:
        cursor.execute("""
            SELECT id FROM player_answers 
            WHERE player_id = ? AND quiz_id = ? AND day_number = ?
        """, (submission.player_id, submission.quiz_id, day_number - 1))
        
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(
                status_code=403, 
                detail=f"Must complete day {day_number - 1} before accessing day {day_number}"
            )
    
    row = get_question_for_day(cursor, day_number, question_set_id)
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Question not found")
    
    correct_answer = row[2]
    user_answer = submission.answer
    
    # Avoid a paid grading request when a retry repeats an already recorded answer.
    if USE_OPENAI and cursor.execute(
        "SELECT 1 FROM player_answers WHERE player_id = ? AND quiz_id = ? AND day_number = ?",
        (submission.player_id, submission.quiz_id, day_number),
    ).fetchone():
        conn.close()
        raise HTTPException(400, "Question already answered")

    check_result = check_answer_with_ai(user_answer, correct_answer, day_number, row[1])
    is_correct = check_result["is_match"]
    points_earned = 10 if is_correct else 0
    
    # Extract AI metadata
    ai_verified = check_result["method"] == "ai"
    ai_confidence = check_result["confidence"] if ai_verified else None
    ai_reasoning = check_result["reasoning"] if ai_verified else None
    
    # The host can delete the session while answer validation is running.
    cursor.execute("BEGIN IMMEDIATE")
    if not cursor.execute("SELECT 1 FROM quizzes WHERE id = ?", (submission.quiz_id,)).fetchone():
        conn.close()
        raise HTTPException(404, "Quiz not found")

    # Check if player already answered this question
    cursor.execute("""
        SELECT id FROM player_answers 
        WHERE player_id = ? AND quiz_id = ? AND day_number = ?
    """, (submission.player_id, submission.quiz_id, day_number))
    
    existing = cursor.fetchone()
    
    if existing:
        conn.close()
        raise HTTPException(status_code=400, detail="Question already answered")
    
    # Record the answer
    cursor.execute("""
        INSERT INTO player_answers (player_id, quiz_id, day_number, answer, is_correct, points_earned, ai_verified, ai_confidence, ai_reasoning)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(player_id, quiz_id, day_number) DO NOTHING
    """, (submission.player_id, submission.quiz_id, day_number, submission.answer, is_correct, points_earned, ai_verified, ai_confidence, ai_reasoning))
    if not cursor.rowcount:
        conn.close()
        raise HTTPException(status_code=400, detail="Question already answered")
    
    # Update player's total score
    cursor.execute("""
        SELECT SUM(points_earned) FROM player_answers 
        WHERE player_id = ? AND quiz_id = ?
    """, (submission.player_id, submission.quiz_id))
    
    total_score = cursor.fetchone()[0] or 0
    
    # Update player's score in database
    cursor.execute("UPDATE players SET score = ? WHERE id = ? AND quiz_id = ?",
                   (total_score, submission.player_id, submission.quiz_id))
    conn.commit()
    conn.close()
    
    return {
        "is_correct": is_correct,
        "correct_answer": correct_answer if not is_correct else None,
        "points_earned": points_earned,
        "total_score": total_score
    }

@app.get("/api/player/{player_id}/quiz/{quiz_id}/answered")
def get_answered_questions(player_id: str, quiz_id: str):
    """Get list of questions this player has already answered"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT day_number, is_correct, points_earned 
        FROM player_answers 
        WHERE player_id = ? AND quiz_id = ?
    """, (player_id, quiz_id))
    
    rows = cursor.fetchall()
    conn.close()
    
    answered = [{"day": row[0], "correct": bool(row[1]), "points": row[2]} for row in rows]
    
    return {"answered_questions": answered}

@app.get("/api/player/{player_id}/quiz/{quiz_id}/can-access/{day_number}")
def can_access_day(player_id: str, quiz_id: str, day_number: int):
    """Check if a player can access a specific day (must complete previous days in order)"""
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Day 1 is always accessible
    if day_number == 1:
        conn.close()
        return {"can_access": True, "reason": "First day is always accessible"}
    
    # Check if previous day was completed
    cursor.execute("""
        SELECT id FROM player_answers 
        WHERE player_id = ? AND quiz_id = ? AND day_number = ?
    """, (player_id, quiz_id, day_number - 1))
    
    if cursor.fetchone():
        conn.close()
        return {"can_access": True, "reason": f"Day {day_number - 1} completed"}
    else:
        conn.close()
        return {"can_access": False, "reason": f"Must complete day {day_number - 1} first"}

