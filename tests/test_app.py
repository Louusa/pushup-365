"""Unit and HTTP API integration tests for PushUp 365."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

# Point DB to a temporary file before importing db/server
TMP_DIR = tempfile.mkdtemp(prefix="pushup365_test_")
os.environ["PUSHUP365_DB"] = os.path.join(TMP_DIR, "test.db")
os.environ["PUSHUP365_QUIET"] = "1"

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
import server  # noqa: E402


class PushUpAppTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        db.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.PushUpHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _req(
        self,
        path: str,
        method: str = "GET",
        body: dict | None = None,
        token: str | None = None,
    ) -> tuple[int, dict]:
        url = f"http://127.0.0.1:{self.port}{path}"
        headers = {}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_full_challenge_flow(self) -> None:
        # 1. Register two friends
        st, r1 = self._req(
            "/api/auth/register",
            "POST",
            {"username": "theo", "displayName": "Théo", "password": "secret123"},
        )
        self.assertEqual(st, 201)
        tok1 = r1["token"]

        st, r2 = self._req(
            "/api/auth/register",
            "POST",
            {"username": "maxime", "displayName": "Maxime", "password": "secret123"},
        )
        self.assertEqual(st, 201)
        tok2 = r2["token"]

        # 2. Create two groups (multi-groups) & verify 6-char invite code
        st, g1 = self._req(
            "/api/groups",
            "POST",
            {"name": "Les Warriors 2027", "start_date": "2027-01-01"},
            token=tok1,
        )
        self.assertEqual(st, 201)
        code1 = g1["group"]["invite_code"]
        self.assertEqual(len(code1), 6)
        self.assertTrue(code1.isalnum())

        st, g2 = self._req(
            "/api/groups",
            "POST",
            {"name": "Team Fac", "start_date": "2027-01-01"},
            token=tok1,
        )
        self.assertEqual(st, 201)
        code2 = g2["group"]["invite_code"]

        # 3. Maxime joins g1 using full invite URL and g2 using raw 6-char code
        st, lookup = self._req(f"/api/groups/lookup?code={code1}")
        self.assertEqual(st, 200)
        self.assertEqual(lookup["group"]["name"], "Les Warriors 2027")

        st, joined1 = self._req(
            "/api/groups/join",
            "POST",
            {"code": f"http://localhost:8765/?join={code1.lower()}"},
            token=tok2,
        )
        self.assertEqual(st, 200)
        self.assertEqual(joined1["group"]["id"], g1["group"]["id"])

        st, joined2 = self._req(
            "/api/groups/join",
            "POST",
            {"code": code2},
            token=tok2,
        )
        self.assertEqual(st, 200)

        st, manipulated_target = self._req(
            "/api/sessions",
            "POST",
            {"date": "2027-01-02", "reps": 3, "start_date": "2026-12-01"},
            token=tok2,
        )
        self.assertEqual(st, 400)
        self.assertIn("ne peux pas dépasser", manipulated_target["error"])

        # 4. Complete Week 1 of 2027 (Fri Jan 1 = 1, Sat Jan 2 = 2, Sun Jan 3 = 3)
        # Do Jan 3 in TWO sessions (morning + evening) and verify exact timestamps!
        for day, reps, ts in [
            ("2027-01-01", 1, "2027-01-01T08:05:00+01:00"),
            ("2027-01-02", 2, "2027-01-02T09:12:30+01:00"),
            ("2027-01-03", 1, "2027-01-03T08:00:00+01:00"),
            ("2027-01-03", 2, "2027-01-03T20:45:11+01:00"),
        ]:
            st, res = self._req(
                "/api/sessions",
                "POST",
                {
                    "date": day,
                    "reps": reps,
                    "invalid_reps": 1 if day == "2027-01-03" else 0,
                    "min_angle_best": 84.5,
                    "validated_at": ts,
                },
                token=tok1,
            )
            self.assertEqual(st, 201)

        # Also log Jan 15 in two sessions (5 morning + 10 evening = 15 target!)
        self._req(
            "/api/sessions",
            "POST",
            {"date": "2027-01-15", "reps": 5, "validated_at": "2027-01-15T07:30:00+01:00"},
            token=tok1,
        )
        self._req(
            "/api/sessions",
            "POST",
            {"date": "2027-01-15", "reps": 10, "validated_at": "2027-01-15T19:15:00+01:00"},
            token=tok1,
        )
        st, over_limit = self._req(
            "/api/sessions",
            "POST",
            {"date": "2027-01-15", "reps": 1},
            token=tok1,
        )
        self.assertEqual(st, 400)
        self.assertIn("ne peux pas faire plus", over_limit["error"])

        # 5. Fetch Calendar for Jan 2027 with today=2027-01-15
        st, cal = self._req(
            f"/api/calendar?month=2027-01&today=2027-01-15&group_id={g1['group']['id']}",
            token=tok1,
        )
        self.assertEqual(st, 200)
        stats = cal["stats"]
        self.assertEqual(stats["days_succeeded"], 4)  # Jan 1, 2, 3, 15
        self.assertEqual(stats["days_elapsed"], 15)
        self.assertEqual(stats["days_missed"], 11)  # Jan 4..14 missed -> red!
        self.assertEqual(stats["days_remaining"], 361)  # 365 - 4
        self.assertEqual(stats["weeks_completed"], 1)  # Week 1 (Jan 1-3) is GREEN!
        self.assertEqual(cal["today_reps"], 15)
        self.assertEqual(cal["today_target"], 15)
        self.assertEqual(cal["today_status"], "success")
        self.assertEqual(cal["today_completed_at"], "2027-01-15T19:15:00+01:00")
        self.assertEqual(len(cal["today_sessions"]), 2)

        # Verify week 1 in month grid is marked week_completed = True
        week1 = cal["month"]["weeks"][0]
        self.assertTrue(week1["week_completed"])
        # Verify week 2 has missed (red) days and week_completed = False
        week2 = cal["month"]["weeks"][1]
        self.assertFalse(week2["week_completed"])
        self.assertEqual(week2["days"][0]["status"], "missed")

        # Verify 365 days array covers Day 1 (1 rep) to Day 365 (365 reps)
        self.assertEqual(len(cal["year_days"]), 365)
        self.assertEqual(cal["year_days"][0]["target_reps"], 1)
        self.assertEqual(cal["year_days"][364]["target_reps"], 365)

        # 6. Group comparison: Théo (4/15 = 26.7%) ranks ahead of Maxime (0/15 = 0%)
        st, comp = self._req(
            f"/api/groups/{g1['group']['id']}/comparison?today=2027-01-15",
            token=tok2,
        )
        self.assertEqual(st, 200)
        self.assertEqual(len(comp["members"]), 2)
        self.assertEqual(comp["members"][0]["username"], "theo")
        self.assertEqual(comp["members"][0]["success_rate"], 26.7)
        self.assertEqual(comp["members"][1]["username"], "maxime")
        self.assertEqual(comp["members"][1]["success_rate"], 0.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
