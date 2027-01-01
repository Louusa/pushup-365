"""HTTP server & REST API for PushUp 365."""

from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import urllib.error
import urllib.request
from datetime import date
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, quote, urlparse

import db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")


def _load_dotenv() -> None:
    env_path = os.path.join(BASE_DIR, ".env")
    if not os.path.isfile(env_path):
        return
    with open(env_path, "r", encoding="utf-8") as fh:
        for line in fh:
            raw = line.strip()
            if not raw or raw.startswith("#") or "=" not in raw:
                continue
            k, _, v = raw.partition("=")
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


_load_dotenv()


def get_google_client_id() -> str:
    return os.environ.get("GOOGLE_CLIENT_ID", "").strip()


def verify_google_id_token(id_token: str) -> dict[str, Any]:
    client_id = get_google_client_id()
    if not client_id:
        raise ValueError(
            "Connexion Google non configurée sur le serveur (variable GOOGLE_CLIENT_ID manquante)."
        )
    if not id_token:
        raise ValueError("Jeton Google manquant.")

    url = f"https://oauth2.googleapis.com/tokeninfo?id_token={quote(id_token, safe='')}"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            info = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise ValueError("Jeton Google invalide ou expiré.") from exc
    except Exception as exc:
        raise ValueError(f"Impossible de vérifier le compte Google : {exc}") from exc

    if info.get("aud") != client_id:
        raise ValueError("Jeton Google non destiné à cette application.")
    if str(info.get("email_verified", "")).lower() != "true":
        raise ValueError("L'adresse e-mail Google doit être vérifiée.")
    return info

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")


class PushUpHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep logs concise
        if os.environ.get("PUSHUP365_QUIET") == "1":
            return
        super().log_message(format, *args)

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        if length > 2_000_000:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("JSON object expected")
        return data

    def _get_token(self) -> str | None:
        auth = self.headers.get("Authorization", "")
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        cookie_hdr = self.headers.get("Cookie", "")
        for part in cookie_hdr.split(";"):
            k, _, v = part.strip().partition("=")
            if k == "pushup365_token":
                return v.strip()
        return None

    def _require_user(self) -> dict[str, Any] | None:
        token = self._get_token()
        user = db.get_user_by_token(token) if token else None
        if not user:
            self._send_json(
                {"error": "Authentification requise."}, status=HTTPStatus.UNAUTHORIZED
            )
            return None
        return user

    def _serve_static(self, rel_path: str) -> None:
        clean = posixpath.normpath("/" + rel_path).lstrip("/")
        if clean == "" or clean == ".":
            clean = "index.html"
        full_path = os.path.abspath(os.path.join(STATIC_DIR, clean))
        if not full_path.startswith(os.path.abspath(STATIC_DIR)):
            self._send_json({"error": "Forbidden"}, status=HTTPStatus.FORBIDDEN)
            return
        if not os.path.isfile(full_path):
            # SPA fallback for non-API routes without extension
            if "." not in os.path.basename(clean):
                full_path = os.path.join(STATIC_DIR, "index.html")
            else:
                self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)
                return

        mime, _ = mimetypes.guess_type(full_path)
        if not mime:
            mime = "application/octet-stream"
        with open(full_path, "rb") as fh:
            data = fh.read()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime}; charset=utf-8" if mime.startswith("text/") or mime == "application/javascript" else mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json({"ok": True, "server_time": db.now_iso()})
            return

        if path == "/api/auth/config":
            self._send_json({"google_client_id": get_google_client_id()})
            return

        if path == "/api/auth/me":
            user = self._require_user()
            if not user:
                return
            groups = db.get_user_groups(user["id"])
            self._send_json({"user": user, "groups": groups})
            return

        if path == "/api/groups/lookup":
            code = (qs.get("code") or [""])[0]
            group = db.lookup_group_by_code(code)
            if not group:
                self._send_json(
                    {"error": "Groupe introuvable pour ce code."},
                    status=HTTPStatus.NOT_FOUND,
                )
                return
            self._send_json({"group": group})
            return

        if path == "/api/groups":
            user = self._require_user()
            if not user:
                return
            groups = db.get_user_groups(user["id"])
            today_str = (qs.get("today") or [date.today().isoformat()])[0]
            enriched = []
            for g in groups:
                comp = db.get_group_comparison(g["id"], today_str)
                my_stats = None
                rank = None
                if comp:
                    for idx, m in enumerate(comp["members"], start=1):
                        if m["user_id"] == user["id"]:
                            my_stats = m
                            rank = idx
                            break
                enriched.append({**g, "my_rank": rank, "my_stats": my_stats})
            self._send_json({"groups": enriched})
            return

        if path.startswith("/api/groups/") and path.endswith("/comparison"):
            user = self._require_user()
            if not user:
                return
            parts = [p for p in path.split("/") if p]
            if len(parts) != 4:
                self._send_json({"error": "Invalid group path"}, status=HTTPStatus.BAD_REQUEST)
                return
            try:
                group_id = int(parts[2])
            except ValueError:
                self._send_json({"error": "Invalid group id"}, status=HTTPStatus.BAD_REQUEST)
                return
            if not db.is_user_in_group(user["id"], group_id):
                self._send_json(
                    {"error": "Tu ne fais pas partie de ce groupe."},
                    status=HTTPStatus.FORBIDDEN,
                )
                return
            today_str = (qs.get("today") or [date.today().isoformat()])[0]
            comp = db.get_group_comparison(group_id, today_str)
            if not comp:
                self._send_json({"error": "Groupe introuvable"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(comp)
            return

        if path == "/api/calendar":
            user = self._require_user()
            if not user:
                return
            today_str = (qs.get("today") or [date.today().isoformat()])[0]
            today_d = db.parse_date(today_str)
            month_param = (qs.get("month") or [f"{today_d.year:04d}-{today_d.month:02d}"])[0]
            try:
                y_str, m_str = month_param.split("-")
                year, month = int(y_str), int(m_str)
                if not (1 <= month <= 12):
                    raise ValueError
            except ValueError:
                self._send_json({"error": "Paramètre month invalide (YYYY-MM)."}, status=HTTPStatus.BAD_REQUEST)
                return

            start_date = "2027-01-01"
            group_id_raw = (qs.get("group_id") or [""])[0]
            if group_id_raw:
                try:
                    gid = int(group_id_raw)
                    if db.is_user_in_group(user["id"], gid):
                        grp = db.get_group_by_id(gid)
                        if grp:
                            start_date = grp["start_date"]
                except ValueError:
                    pass

            cal = db.get_calendar_month(
                user["id"], year, month, start_date_str=start_date, today_str=today_str
            )
            self._send_json(cal)
            return

        if path.startswith("/api/"):
            self._send_json({"error": "Endpoint inconnu"}, status=HTTPStatus.NOT_FOUND)
            return

        self._serve_static(path)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception as exc:
            self._send_json({"error": f"JSON invalide: {exc}"}, status=HTTPStatus.BAD_REQUEST)
            return

        try:
            if path == "/api/auth/register":
                user = db.create_user(
                    username=str(body.get("username", "")),
                    display_name=str(body.get("displayName", body.get("display_name", ""))),
                    password=str(body.get("password", "")),
                )
                token = db.create_auth_token(user["id"])
                join_code = str(body.get("joinCode", "")).strip()
                if join_code:
                    try:
                        db.join_group_by_code(user["id"], join_code)
                    except ValueError:
                        pass
                groups = db.get_user_groups(user["id"])
                self._send_json({"token": token, "user": user, "groups": groups}, status=HTTPStatus.CREATED)
                return

            if path == "/api/auth/login":
                user = db.authenticate_user(
                    username=str(body.get("username", "")),
                    password=str(body.get("password", "")),
                )
                if not user:
                    self._send_json(
                        {"error": "Identifiant ou mot de passe incorrect."},
                        status=HTTPStatus.UNAUTHORIZED,
                    )
                    return
                token = db.create_auth_token(user["id"])
                join_code = str(body.get("joinCode", "")).strip()
                if join_code:
                    try:
                        db.join_group_by_code(user["id"], join_code)
                    except ValueError:
                        pass
                groups = db.get_user_groups(user["id"])
                self._send_json({"token": token, "user": user, "groups": groups})
                return

            if path == "/api/auth/google":
                credential = str(body.get("credential", "")).strip()
                info = verify_google_id_token(credential)
                user = db.find_or_create_google_user(
                    google_sub=str(info.get("sub", "")),
                    email=str(info.get("email", "")),
                    display_name=str(info.get("name", "")),
                )
                token = db.create_auth_token(user["id"])
                join_code = str(body.get("joinCode", "")).strip()
                if join_code:
                    try:
                        db.join_group_by_code(user["id"], join_code)
                    except ValueError:
                        pass
                groups = db.get_user_groups(user["id"])
                self._send_json({"token": token, "user": user, "groups": groups})
                return

            if path == "/api/auth/logout":
                token = self._get_token()
                if token:
                    db.delete_auth_token(token)
                self._send_json({"ok": True})
                return

            if path == "/api/groups":
                user = self._require_user()
                if not user:
                    return
                grp = db.create_group(
                    user_id=user["id"],
                    name=str(body.get("name", "")),
                    description=str(body.get("description", "")),
                    start_date=str(body.get("start_date", "2027-01-01")),
                )
                self._send_json({"group": grp}, status=HTTPStatus.CREATED)
                return

            if path == "/api/groups/join":
                user = self._require_user()
                if not user:
                    return
                grp = db.join_group_by_code(user["id"], str(body.get("code", "")))
                self._send_json({"group": grp})
                return

            if path == "/api/sessions":
                user = self._require_user()
                if not user:
                    return
                challenge_date = str(body.get("date") or date.today().isoformat())
                reps = int(body.get("reps", 0))
                invalid_reps = int(body.get("invalid_reps", 0))
                min_angle_best = body.get("min_angle_best")
                avg_bottom_angle = body.get("avg_bottom_angle")
                duration_sec = int(body.get("duration_sec", 0))
                validated_at = body.get("validated_at")
                start_date = "2027-01-01"
                group_id_raw = body.get("group_id")
                if group_id_raw is not None:
                    try:
                        group_id = int(group_id_raw)
                    except (TypeError, ValueError) as exc:
                        raise ValueError("Groupe invalide.") from exc
                    if not db.is_user_in_group(user["id"], group_id):
                        self._send_json(
                            {"error": "Tu ne fais pas partie de ce groupe."},
                            status=HTTPStatus.FORBIDDEN,
                        )
                        return
                    group = db.get_group_by_id(group_id)
                    if not group:
                        self._send_json(
                            {"error": "Groupe introuvable."},
                            status=HTTPStatus.NOT_FOUND,
                        )
                        return
                    start_date = group["start_date"]

                session = db.record_pushup_session(
                    user_id=user["id"],
                    challenge_date=challenge_date,
                    reps=reps,
                    invalid_reps=invalid_reps,
                    min_angle_best=float(min_angle_best) if min_angle_best is not None else None,
                    avg_bottom_angle=float(avg_bottom_angle) if avg_bottom_angle is not None else None,
                    duration_sec=duration_sec,
                    validated_at=str(validated_at) if validated_at else None,
                    start_date_str=start_date,
                )
                summary = db.compute_user_stats(
                    user["id"], start_date_str=start_date, today_str=challenge_date
                )
                self._send_json(
                    {"session": session, "summary": summary}, status=HTTPStatus.CREATED
                )
                return

            self._send_json({"error": "Endpoint inconnu"}, status=HTTPStatus.NOT_FOUND)
        except ValueError as exc:
            self._send_json({"error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_json({"error": f"Erreur serveur: {exc}"}, status=HTTPStatus.INTERNAL_SERVER_ERROR)


def run_server(host: str = "127.0.0.1", port: int = 8765) -> None:
    db.init_db()
    server = ThreadingHTTPServer((host, port), PushUpHandler)
    print(f"PushUp 365 running at http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8765"))
    run_server(host=host, port=port)
