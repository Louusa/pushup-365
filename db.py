"""SQLite database layer for PushUp 365 challenge app."""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import date, datetime, timedelta
from typing import Any

DB_PATH = os.environ.get(
    "PUSHUP365_DB",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "pushup365.db"),
)

INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
AVATAR_COLORS = [
    "#10B981",
    "#3B82F6",
    "#8B5CF6",
    "#F59E0B",
    "#EC4899",
    "#06B6D4",
    "#F97316",
    "#14B8A6",
]


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db() -> None:
    conn = get_connection()
    with conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                email TEXT,
                google_sub TEXT UNIQUE,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                avatar_color TEXT NOT NULL DEFAULT '#10B981',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS auth_tokens (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                invite_code TEXT NOT NULL UNIQUE,
                start_date TEXT NOT NULL DEFAULT '2027-01-01',
                created_by INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS group_members (
                group_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                joined_at TEXT NOT NULL,
                PRIMARY KEY (group_id, user_id),
                FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS pushup_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                challenge_date TEXT NOT NULL,
                reps INTEGER NOT NULL,
                invalid_reps INTEGER NOT NULL DEFAULT 0,
                min_angle_best REAL,
                avg_bottom_angle REAL,
                duration_sec INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'camera_ai',
                validated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_sessions_user_date
                ON pushup_sessions(user_id, challenge_date);
            """
        )
        # Lightweight column migration for existing DBs
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "email" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
        if "google_sub" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)"
            )
    conn.close()


def _hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    if salt_hex is None:
        salt_hex = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        bytes.fromhex(salt_hex),
        120_000,
    ).hex()
    return digest, salt_hex


def verify_password(password: str, stored_hash: str, salt_hex: str) -> bool:
    computed, _ = _hash_password(password, salt_hex)
    return hmac.compare_digest(computed, stored_hash)


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def parse_date(value: str) -> date:
    return date.fromisoformat(value)


def generate_invite_code(conn: sqlite3.Connection) -> str:
    for _ in range(30):
        code = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(6))
        existing = conn.execute(
            "SELECT 1 FROM groups WHERE invite_code = ?", (code,)
        ).fetchone()
        if not existing:
            return code
    raise RuntimeError("Could not generate unique invite code")


def create_user(
    username: str, display_name: str, password: str
) -> dict[str, Any]:
    clean_username = username.strip().lower()
    clean_display = display_name.strip() or clean_username
    if len(clean_username) < 2:
        raise ValueError("Le nom d'utilisateur doit contenir au moins 2 caractères.")
    if len(password) < 4:
        raise ValueError("Le mot de passe doit contenir au moins 4 caractères.")

    pw_hash, pw_salt = _hash_password(password)
    color = secrets.choice(AVATAR_COLORS)
    created = now_iso()

    conn = get_connection()
    try:
        with conn:
            cur = conn.execute(
                """
                INSERT INTO users (username, display_name, password_hash, password_salt, avatar_color, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (clean_username, clean_display, pw_hash, pw_salt, color, created),
            )
            user_id = cur.lastrowid
        row = conn.execute(
            "SELECT id, username, display_name, avatar_color, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        return dict(row)
    except sqlite3.IntegrityError as exc:
        raise ValueError("Ce nom d'utilisateur est déjà pris.") from exc
    finally:
        conn.close()


def authenticate_user(username: str, password: str) -> dict[str, Any] | None:
    clean_username = username.strip().lower()
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (clean_username,)
        ).fetchone()
        if not row or not row["password_hash"] or not row["password_salt"]:
            return None
        if not verify_password(password, row["password_hash"], row["password_salt"]):
            return None
        return {
            "id": row["id"],
            "username": row["username"],
            "display_name": row["display_name"],
            "email": row["email"],
            "avatar_color": row["avatar_color"],
            "created_at": row["created_at"],
        }
    finally:
        conn.close()


def find_or_create_google_user(
    google_sub: str, email: str, display_name: str
) -> dict[str, Any]:
    clean_sub = google_sub.strip()
    clean_email = email.strip().lower()
    if not clean_sub or not clean_email:
        raise ValueError("Compte Google invalide.")

    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT id, username, display_name, email, avatar_color, created_at FROM users WHERE google_sub = ?",
            (clean_sub,),
        ).fetchone()
        if row:
            return dict(row)

        # If an account already exists with this email, link it
        by_email = conn.execute(
            "SELECT id, username, display_name, email, avatar_color, created_at FROM users WHERE email = ?",
            (clean_email,),
        ).fetchone()
        if by_email:
            with conn:
                conn.execute(
                    "UPDATE users SET google_sub = ? WHERE id = ?",
                    (clean_sub, by_email["id"]),
                )
            return dict(by_email)

        base = "".join(
            ch for ch in clean_email.split("@", 1)[0] if ch.isalnum() or ch == "_"
        )
        if len(base) < 2:
            base = "user"
        username = base
        suffix = 1
        while conn.execute(
            "SELECT 1 FROM users WHERE username = ?", (username,)
        ).fetchone():
            suffix += 1
            username = f"{base}_{suffix}"

        clean_display = display_name.strip() or base
        color = secrets.choice(AVATAR_COLORS)
        created = now_iso()

        with conn:
            cur = conn.execute(
                """
                INSERT INTO users (
                    username, display_name, email, google_sub,
                    password_hash, password_salt, avatar_color, created_at
                )
                VALUES (?, ?, ?, ?, '', '', ?, ?)
                """,
                (username, clean_display, clean_email, clean_sub, color, created),
            )
            uid = cur.lastrowid

        created_row = conn.execute(
            "SELECT id, username, display_name, email, avatar_color, created_at FROM users WHERE id = ?",
            (uid,),
        ).fetchone()
        return dict(created_row)
    finally:
        conn.close()


def create_auth_token(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    now = datetime.now().astimezone()
    expires = now + timedelta(days=90)
    conn = get_connection()
    try:
        with conn:
            conn.execute(
                "INSERT INTO auth_tokens (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token, user_id, now.isoformat(timespec="seconds"), expires.isoformat(timespec="seconds")),
            )
        return token
    finally:
        conn.close()


def get_user_by_token(token: str) -> dict[str, Any] | None:
    if not token:
        return None
    conn = get_connection()
    try:
        row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.avatar_color, u.created_at, t.expires_at
            FROM auth_tokens t
            JOIN users u ON u.id = t.user_id
            WHERE t.token = ?
            """,
            (token,),
        ).fetchone()
        if not row:
            return None
        return {
            "id": row["id"],
            "username": row["username"],
            "display_name": row["display_name"],
            "avatar_color": row["avatar_color"],
            "created_at": row["created_at"],
        }
    finally:
        conn.close()


def delete_auth_token(token: str) -> None:
    conn = get_connection()
    try:
        with conn:
            conn.execute("DELETE FROM auth_tokens WHERE token = ?", (token,))
    finally:
        conn.close()


def create_group(
    user_id: int,
    name: str,
    description: str = "",
    start_date: str = "2027-01-01",
) -> dict[str, Any]:
    clean_name = name.strip()
    if len(clean_name) < 2:
        raise ValueError("Le nom du groupe doit contenir au moins 2 caractères.")
    # Validate ISO date
    parse_date(start_date)

    conn = get_connection()
    try:
        with conn:
            code = generate_invite_code(conn)
            created = now_iso()
            cur = conn.execute(
                """
                INSERT INTO groups (name, description, invite_code, start_date, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (clean_name, description.strip(), code, start_date, user_id, created),
            )
            group_id = cur.lastrowid
            conn.execute(
                """
                INSERT INTO group_members (group_id, user_id, role, joined_at)
                VALUES (?, ?, 'admin', ?)
                """,
                (group_id, user_id, created),
            )
        return get_group_by_id(group_id)  # type: ignore[return-value]
    finally:
        conn.close()


def get_group_by_id(group_id: int) -> dict[str, Any] | None:
    conn = get_connection()
    try:
        row = conn.execute(
            """
            SELECT g.*, COUNT(gm.user_id) AS member_count
            FROM groups g
            LEFT JOIN group_members gm ON gm.group_id = g.id
            WHERE g.id = ?
            GROUP BY g.id
            """,
            (group_id,),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def extract_invite_code(raw: str) -> str:
    text = raw.strip()
    if "join=" in text:
        part = text.split("join=", 1)[1]
        part = part.split("&", 1)[0].split("#", 1)[0]
        text = part
    return "".join(ch for ch in text.upper() if ch.isalnum())


def lookup_group_by_code(raw_code: str) -> dict[str, Any] | None:
    code = extract_invite_code(raw_code)
    if len(code) != 6:
        return None
    conn = get_connection()
    try:
        row = conn.execute(
            """
            SELECT g.id, g.name, g.description, g.invite_code, g.start_date, g.created_at,
                   COUNT(gm.user_id) AS member_count,
                   u.display_name AS creator_name
            FROM groups g
            LEFT JOIN group_members gm ON gm.group_id = g.id
            LEFT JOIN users u ON u.id = g.created_by
            WHERE g.invite_code = ?
            GROUP BY g.id
            """,
            (code,),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def join_group_by_code(user_id: int, raw_code: str) -> dict[str, Any]:
    code = extract_invite_code(raw_code)
    if len(code) != 6:
        raise ValueError("Le code d'invitation doit contenir 6 chiffres ou lettres.")
    conn = get_connection()
    try:
        group = conn.execute(
            "SELECT * FROM groups WHERE invite_code = ?", (code,)
        ).fetchone()
        if not group:
            raise ValueError("Aucun groupe trouvé avec ce code d'invitation.")
        existing = conn.execute(
            "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
            (group["id"], user_id),
        ).fetchone()
        if not existing:
            with conn:
                conn.execute(
                    """
                    INSERT INTO group_members (group_id, user_id, role, joined_at)
                    VALUES (?, ?, 'member', ?)
                    """,
                    (group["id"], user_id, now_iso()),
                )
        return get_group_by_id(group["id"])  # type: ignore[return-value]
    finally:
        conn.close()


def get_user_groups(user_id: int) -> list[dict[str, Any]]:
    conn = get_connection()
    try:
        rows = conn.execute(
            """
            SELECT g.*, gm.role, gm.joined_at,
                   (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) AS member_count
            FROM group_members gm
            JOIN groups g ON g.id = gm.group_id
            WHERE gm.user_id = ?
            ORDER BY gm.joined_at ASC
            """,
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def is_user_in_group(user_id: int, group_id: int) -> bool:
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
            (group_id, user_id),
        ).fetchone()
        return row is not None
    finally:
        conn.close()


def record_pushup_session(
    user_id: int,
    challenge_date: str,
    reps: int,
    invalid_reps: int = 0,
    min_angle_best: float | None = None,
    avg_bottom_angle: float | None = None,
    duration_sec: int = 0,
    validated_at: str | None = None,
    start_date_str: str = "2027-01-01",
) -> dict[str, Any]:
    target_d = parse_date(challenge_date)
    start_d = parse_date(start_date_str)
    day_number = (target_d - start_d).days + 1
    if day_number < 1 or day_number > 365:
        raise ValueError("Cette date est en dehors du défi de 365 jours.")

    if reps < 1:
        raise ValueError("Il faut au moins 1 pompe validée par l'IA pour enregistrer.")
    ts = validated_at.strip() if validated_at else now_iso()

    conn = get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        existing_row = conn.execute(
            "SELECT COALESCE(SUM(reps), 0) AS total FROM pushup_sessions WHERE user_id = ? AND challenge_date = ?",
            (user_id, challenge_date),
        ).fetchone()
        existing_reps = int(existing_row["total"] if existing_row else 0)
        remaining = max(0, day_number - existing_reps)
        if remaining == 0:
            raise ValueError(
                f"Objectif du jour déjà atteint ({day_number}/{day_number}). Tu ne peux pas faire plus de pompes aujourd'hui !"
            )
        if int(reps) > remaining:
            raise ValueError(
                f"Tu ne peux pas dépasser le défi du jour ({day_number} pompe(s)). Il ne reste que {remaining} pompe(s) à faire aujourd'hui."
            )

        with conn:
            cur = conn.execute(
                """
                INSERT INTO pushup_sessions (
                    user_id, challenge_date, reps, invalid_reps,
                    min_angle_best, avg_bottom_angle, duration_sec,
                    source, validated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 'camera_ai', ?)
                """,
                (
                    user_id,
                    challenge_date,
                    int(reps),
                    max(0, int(invalid_reps)),
                    min_angle_best,
                    avg_bottom_angle,
                    max(0, int(duration_sec)),
                    ts,
                ),
            )
            session_id = cur.lastrowid
        row = conn.execute(
            "SELECT * FROM pushup_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        return dict(row)
    finally:
        conn.close()


def _load_user_sessions_by_date(
    conn: sqlite3.Connection, user_id: int
) -> dict[str, list[dict[str, Any]]]:
    rows = conn.execute(
        """
        SELECT id, challenge_date, reps, invalid_reps, min_angle_best,
               avg_bottom_angle, duration_sec, source, validated_at
        FROM pushup_sessions
        WHERE user_id = ?
        ORDER BY validated_at ASC, id ASC
        """,
        (user_id,),
    ).fetchall()
    by_date: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        d = r["challenge_date"]
        by_date.setdefault(d, []).append(dict(r))
    return by_date


def _compute_day_info(
    day_date: date,
    start_d: date,
    today_d: date,
    sessions_by_date: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    iso = day_date.isoformat()
    day_number = (day_date - start_d).days + 1
    in_challenge = 1 <= day_number <= 365
    target_reps = day_number if in_challenge else 0
    sessions = sessions_by_date.get(iso, []) if in_challenge else []
    completed_reps = sum(s["reps"] for s in sessions)

    completed_at = None
    if in_challenge and completed_reps >= target_reps:
        running = 0
        for s in sessions:
            running += s["reps"]
            if running >= target_reps:
                completed_at = s["validated_at"]
                break

    if not in_challenge:
        status = "outside"
    elif completed_reps >= target_reps:
        status = "success"
    elif day_date < today_d:
        status = "missed"
    elif day_date == today_d:
        status = "partial" if completed_reps > 0 else "today"
    else:
        status = "future"

    return {
        "date": iso,
        "day_of_month": day_date.day,
        "day_number": day_number if in_challenge else None,
        "in_challenge": in_challenge,
        "target_reps": target_reps,
        "completed_reps": completed_reps,
        "remaining_reps": max(0, target_reps - completed_reps) if in_challenge else 0,
        "status": status,
        "is_today": day_date == today_d,
        "completed_at": completed_at,
        "sessions": sessions,
    }


def compute_user_stats(
    user_id: int,
    start_date_str: str = "2027-01-01",
    today_str: str | None = None,
) -> dict[str, Any]:
    start_d = parse_date(start_date_str)
    today_d = parse_date(today_str) if today_str else date.today()

    conn = get_connection()
    try:
        sessions_by_date = _load_user_sessions_by_date(conn, user_id)
    finally:
        conn.close()

    days_succeeded = 0
    days_missed = 0
    total_reps = 0
    current_streak = 0
    best_streak = 0
    running_streak = 0

    days_elapsed = max(0, min(365, (today_d - start_d).days + 1))

    year_days: list[dict[str, Any]] = []
    for i in range(365):
        d = start_d + timedelta(days=i)
        info = _compute_day_info(d, start_d, today_d, sessions_by_date)
        total_reps += info["completed_reps"]
        if info["status"] == "success":
            days_succeeded += 1
            running_streak += 1
            if running_streak > best_streak:
                best_streak = running_streak
        elif d < today_d:
            days_missed += 1
            running_streak = 0
        elif d == today_d:
            # Today not yet completed doesn't break yesterday's streak until tomorrow,
            # unless we compute current_streak up to today cleanly below.
            pass

        year_days.append(
            {
                "day_number": info["day_number"],
                "date": info["date"],
                "target_reps": info["target_reps"],
                "completed_reps": info["completed_reps"],
                "status": info["status"],
                "is_today": info["is_today"],
                "completed_at": info["completed_at"],
                "session_count": len(info["sessions"]),
            }
        )

    # Calculate current streak ending at today (or yesterday if today isn't done yet)
    if days_elapsed > 0:
        idx = days_elapsed - 1
        if year_days[idx]["status"] != "success":
            idx -= 1
        while idx >= 0 and year_days[idx]["status"] == "success":
            current_streak += 1
            idx -= 1

    days_remaining_calendar = max(0, 365 - days_elapsed)
    days_remaining_to_goal = max(0, 365 - days_succeeded)

    # Success rate over elapsed days
    # Note: if today is still in progress and not yet missed, wait:
    # if days_elapsed == 1 and today is not done, elapsed rate is 0% (or 0/1) until completed.
    denom = max(1, days_elapsed)
    success_rate = round((days_succeeded / denom) * 100, 1) if days_elapsed > 0 else 0.0
    challenge_progress_pct = round((days_succeeded / 365) * 100, 1)

    today_info = _compute_day_info(today_d, start_d, today_d, sessions_by_date)

    # Compute completed weeks across the 365-day challenge (Mon-Sun calendar weeks)
    first_monday = start_d - timedelta(days=start_d.weekday())
    end_d = start_d + timedelta(days=364)
    weeks_completed = 0
    total_weeks = 0
    cursor = first_monday
    while cursor <= end_d:
        week_days = [
            _compute_day_info(cursor + timedelta(days=k), start_d, today_d, sessions_by_date)
            for k in range(7)
        ]
        challenge_days_in_week = [wd for wd in week_days if wd["in_challenge"]]
        if challenge_days_in_week:
            total_weeks += 1
            if all(wd["status"] == "success" for wd in challenge_days_in_week):
                weeks_completed += 1
        cursor += timedelta(days=7)

    return {
        "start_date": start_d.isoformat(),
        "today": today_d.isoformat(),
        "today_day_number": today_info["day_number"],
        "today_target": today_info["target_reps"],
        "today_reps": today_info["completed_reps"],
        "today_remaining": today_info["remaining_reps"],
        "today_status": today_info["status"],
        "today_completed_at": today_info["completed_at"],
        "today_sessions": today_info["sessions"],
        "stats": {
            "days_succeeded": days_succeeded,
            "days_missed": days_missed,
            "days_elapsed": days_elapsed,
            "days_remaining": days_remaining_to_goal,
            "days_remaining_calendar": days_remaining_calendar,
            "success_rate": success_rate,
            "challenge_progress_pct": challenge_progress_pct,
            "total_reps": total_reps,
            "current_streak": current_streak,
            "best_streak": best_streak,
            "weeks_completed": weeks_completed,
            "total_weeks": total_weeks,
        },
        "year_days": year_days,
    }


def get_calendar_month(
    user_id: int,
    year: int,
    month: int,
    start_date_str: str = "2027-01-01",
    today_str: str | None = None,
) -> dict[str, Any]:
    start_d = parse_date(start_date_str)
    today_d = parse_date(today_str) if today_str else date.today()

    conn = get_connection()
    try:
        sessions_by_date = _load_user_sessions_by_date(conn, user_id)
    finally:
        conn.close()

    first_of_month = date(year, month, 1)
    if month == 12:
        last_of_month = date(year, 12, 31)
    else:
        last_of_month = date(year, month + 1, 1) - timedelta(days=1)

    grid_start = first_of_month - timedelta(days=first_of_month.weekday())
    grid_end = last_of_month + timedelta(days=(6 - last_of_month.weekday()))

    weeks: list[dict[str, Any]] = []
    cursor = grid_start
    week_num = 1
    while cursor <= grid_end:
        days: list[dict[str, Any]] = []
        for k in range(7):
            d = cursor + timedelta(days=k)
            info = _compute_day_info(d, start_d, today_d, sessions_by_date)
            info["in_month"] = d.month == month and d.year == year
            days.append(info)

        challenge_days = [wd for wd in days if wd["in_challenge"]]
        succeeded_in_week = sum(1 for wd in challenge_days if wd["status"] == "success")
        week_completed = (
            len(challenge_days) > 0 and succeeded_in_week == len(challenge_days)
        )
        iso_week = cursor.isocalendar().week

        weeks.append(
            {
                "week_index": week_num,
                "iso_week": iso_week,
                "week_completed": week_completed,
                "challenge_days_count": len(challenge_days),
                "days_succeeded": succeeded_in_week,
                "days": days,
            }
        )
        cursor += timedelta(days=7)
        week_num += 1

    summary = compute_user_stats(user_id, start_date_str, today_d.isoformat())
    return {
        "month": {
            "year": year,
            "month": month,
            "weeks": weeks,
        },
        **summary,
    }


def get_group_comparison(
    group_id: int, today_str: str | None = None
) -> dict[str, Any] | None:
    group = get_group_by_id(group_id)
    if not group:
        return None
    today_d = parse_date(today_str) if today_str else date.today()
    start_d = parse_date(group["start_date"])

    conn = get_connection()
    try:
        member_rows = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.avatar_color, gm.role, gm.joined_at
            FROM group_members gm
            JOIN users u ON u.id = gm.user_id
            WHERE gm.group_id = ?
            ORDER BY gm.joined_at ASC
            """,
            (group_id,),
        ).fetchall()
    finally:
        conn.close()

    members: list[dict[str, Any]] = []
    for m in member_rows:
        summary = compute_user_stats(m["id"], start_d.isoformat(), today_d.isoformat())
        stats = summary["stats"]
        last_session = (
            summary["today_sessions"][-1] if summary["today_sessions"] else None
        )
        members.append(
            {
                "user_id": m["id"],
                "username": m["username"],
                "display_name": m["display_name"],
                "avatar_color": m["avatar_color"],
                "role": m["role"],
                "joined_at": m["joined_at"],
                "days_succeeded": stats["days_succeeded"],
                "days_elapsed": stats["days_elapsed"],
                "days_remaining": stats["days_remaining"],
                "success_rate": stats["success_rate"],
                "challenge_progress_pct": stats["challenge_progress_pct"],
                "total_reps": stats["total_reps"],
                "current_streak": stats["current_streak"],
                "weeks_completed": stats["weeks_completed"],
                "today_reps": summary["today_reps"],
                "today_target": summary["today_target"],
                "today_status": summary["today_status"],
                "today_completed_at": summary["today_completed_at"],
                "last_session_at": last_session["validated_at"] if last_session else None,
            }
        )

    members.sort(
        key=lambda x: (
            -x["success_rate"],
            -x["days_succeeded"],
            -x["total_reps"],
            x["display_name"].lower(),
        )
    )

    return {
        "group": group,
        "today": today_d.isoformat(),
        "members": members,
    }
