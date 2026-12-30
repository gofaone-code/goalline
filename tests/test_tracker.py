"""Checks for the price tracker, run against a fake odds server: python -m unittest tests.test_tracker"""
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

from scraper import tracker as T

NOW = 1798658400.0          # one hour before the test kick-offs
KO = int(NOW + 3600)
KEY = "test-key-123"


def book(key, over, under, at=NOW, point=2.5):
    return {"key": key, "markets": [{"key": "totals", "last_update": T.iso(at), "outcomes": [
        {"name": "Over", "price": over, "point": point}, {"name": "Under", "price": under, "point": point}]}]}


def event(books, home="Fulham", away="Arsenal", t=KO):
    return {"id": "x", "commence_time": T.iso(t), "home_team": home, "away_team": away, "bookmakers": books}


class Fake(BaseHTTPRequestHandler):
    events, remaining, status, calls = [], 400, 200, []

    def do_GET(self):
        u = urlparse(self.path)
        Fake.calls.append((u.path, parse_qs(u.query), self.headers.get("x-api-key")))
        body, code = ([] if u.path == "/v4/sports" else Fake.events), Fake.status
        if self.headers.get("x-api-key") != KEY:
            body, code = {"error_code": "INVALID_KEY"}, 401
        elif u.path != "/v4/sports":
            Fake.remaining -= 1
        self.send_response(code)
        self.send_header("x-requests-remaining", str(Fake.remaining))
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def log_message(self, *a):
        pass


class Tracker(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        T.BASE = f"http://127.0.0.1:{cls.srv.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        Fake.events, Fake.remaining, Fake.status, Fake.calls = [], 400, 200, []
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.put("fixtures", {"matches": [
            {"id": "1", "comp": "eng.1", "t": KO, "home": {"id": "h"}, "away": {"id": "a"}},
            {"id": "2", "comp": "eng.1", "t": KO, "home": {"id": "mu"}, "away": {"id": "s"}},
            {"id": "3", "comp": "rsa.1", "t": KO, "home": {"id": "h"}, "away": {"id": "a"}}]})
        self.put("teams", {"index": {"h": ["Fulham", "Fulham"], "a": ["Arsenal", "Arsenal"],
                                     "mu": ["Manchester United", "Man Utd"], "s": ["Sunderland", "Sunderland"]}})
        self.put("results", {"matches": []})

    def put(self, name, obj):
        with open(os.path.join(self.dir, f"{name}.json"), "w", encoding="utf-8") as f:
            json.dump(obj, f)

    def go(self, now=NOW, key=KEY):
        return T.run(self.dir, self.dir, now=now, key=key)

    def odds_calls(self):
        return [c for c in Fake.calls if c[0] != "/v4/sports"]

    def test_pick_close_and_grade(self):
        Fake.events = [event([book("betfair_ex_uk", 2.0, 2.0), book("betway", 2.06, 1.85), book("onexbet", 1.95, 1.9)])]
        st = self.go()
        p = st["picks"]["1"]
        self.assertEqual((p["side"], p["odds"], p["book"], p["value"], p["mins"]), ("over", 2.06, "betway", 0.03, 60))
        # a later reading becomes the closing price and must not change the pick
        later = NOW + 2400
        Fake.events = [event([book("betfair_ex_uk", 1.9, 2.111, later), book("betway", 2.2, 1.7, later)])]
        st = self.go(later)
        self.assertEqual(st["picks"]["1"]["odds"], 2.06)
        self.put("results", {"matches": [{"i": "1", "h90": 2, "a90": 1}]})
        st = self.go(KO + 8000)
        p = st["picks"]["1"]
        self.assertEqual((p["st"], p["units"], p["cmin"]), ("won", 1.06, 20))
        self.assertAlmostEqual(p["cv"], (1 / 1.9) / (1 / 1.9 + 1 / 2.111) * 2.06 - 1, places=3)
        self.assertEqual((st["summary"]["graded"], st["summary"]["verdict"]), (1, "collecting"))

    def test_under_pick_loses(self):
        Fake.events = [event([book("betfair_ex_uk", 2.0, 2.0), book("betway", 1.8, 2.1)])]
        self.go()
        self.put("results", {"matches": [{"i": "1", "h90": 2, "a90": 1}]})
        p = self.go(KO + 8000)["picks"]["1"]
        self.assertEqual((p["side"], p["st"], p["units"], p["cv"]), ("under", "lost", -1.0, None))

    def test_no_pick_when_price_is_not_good_enough(self):
        Fake.events = [event([book("betfair_ex_uk", 2.0, 2.0), book("betway", 2.01, 1.95)])]
        st = self.go()
        self.assertEqual((len(st["picks"]), len(st["matches"])), (0, 1))

    def test_bad_data_is_not_picked(self):
        fair = book("betfair_ex_uk", 2.0, 2.0)
        cases = {"huge gap": [fair, book("betway", 2.6, 1.9)],
                 "stale price": [fair, book("betway", 2.06, 1.85, NOW - 3600)],
                 "other line": [fair, book("betway", 2.06, 1.85, point=3.5)],
                 "junk exchange, no backup": [book("betfair_ex_uk", 1.01, 1.25), book("betway", 2.06, 1.85)],
                 "fair prices disagree": [fair, book("pinnacle", 1.6, 2.3), book("betway", 2.06, 1.85)],
                 "exchange is not a bookmaker": [book("betfair_ex_uk", 2.04, 1.98), book("pinnacle", 1.95, 1.93)]}
        for name, books in cases.items():
            with self.subTest(name):
                Fake.events = [event(books)]
                self.assertEqual(self.go()["picks"], {})

    def test_pinnacle_backup(self):
        Fake.events = [event([book("betfair_ex_uk", 1.01, 1.25), book("pinnacle", 1.95, 1.95), book("betway", 2.06, 1.85)])]
        self.assertEqual(self.go()["picks"]["1"]["src"], "pinnacle")

    def test_matching(self):
        Fake.events = [event([book("betfair_ex_uk", 2, 2), book("betway", 2.06, 1.85)], "Manchester United", "Sunderland AFC"),
                       event([book("betfair_ex_uk", 2, 2), book("betway", 2.06, 1.85)], "Leeds United", "Everton")]
        st = self.go()
        self.assertEqual(list(st["picks"]), ["2"])
        self.assertEqual(st["status"]["unmatched"], ["eng.1: Leeds United v Everton"])

    def test_similar_club_names_at_the_same_time(self):
        self.put("fixtures", {"matches": [
            {"id": "ac", "comp": "ita.1", "t": KO, "home": {"id": "acm"}, "away": {"id": "tor"}},
            {"id": "in", "comp": "ita.1", "t": KO, "home": {"id": "laz"}, "away": {"id": "int"}}]})
        self.put("teams", {"index": {"acm": ["AC Milan", "Milan"], "int": ["Internazionale", "Inter Milan"],
                                     "tor": ["Torino", "Torino"], "laz": ["Lazio", "Lazio"]}})
        Fake.events = [event([book("betfair_ex_uk", 2, 2), book("betway", 2.06, 1.85)], "Lazio", "Inter Milan"),
                       event([book("betfair_ex_uk", 2, 2), book("betway", 1.8, 2.1)], "AC Milan", "Torino")]
        self.assertEqual({k: p["side"] for k, p in self.go()["picks"].items()}, {"in": "over", "ac": "under"})

    def test_never_records_after_kickoff(self):
        Fake.events = [event([book("betfair_ex_uk", 2, 2, KO + 60), book("betway", 2.06, 1.85, KO + 60)])]
        st = self.go(KO + 60)
        self.assertEqual((st["picks"], st["matches"], self.odds_calls()), ({}, {}, []))

    def test_spends_one_credit_and_none_when_quiet(self):
        self.go()
        self.assertEqual([c[0] for c in self.odds_calls()], ["/v4/sports/soccer_epl/odds"])
        self.assertLessEqual(len(self.odds_calls()[0][1]["bookmakers"][0].split(",")), 10)
        Fake.calls = []
        st = self.go(NOW - 6 * 3600)
        self.assertEqual([c[0] for c in Fake.calls], ["/v4/sports"])   # free
        self.assertEqual((st["status"]["state"], st["status"]["remaining"]), ("ok", 399))

    def test_wrong_key_is_reported_when_no_match_is_due(self):
        st = self.go(NOW - 6 * 3600, key="wrong-secret")
        self.assertEqual(st["status"]["state"], "problem")
        self.assertIn("401 INVALID_KEY", st["status"]["message"])

    def test_stops_before_credits_run_out(self):
        Fake.remaining = 5
        st = self.go()
        self.assertEqual((self.odds_calls(), st["status"]["state"]), ([], "problem"))

    def test_key_problems_are_reported_without_showing_the_key(self):
        self.assertEqual(self.go(key="")["status"]["state"], "no key")
        self.assertEqual(Fake.calls, [])
        st = self.go(key="wrong-secret")
        self.assertIn("401 INVALID_KEY", st["status"]["message"])
        self.assertNotIn("wrong-secret", json.dumps(st))
        self.assertTrue(all("apiKey" not in c[1] for c in Fake.calls))

    def test_server_error_keeps_the_record(self):
        Fake.events = [event([book("betfair_ex_uk", 2, 2), book("betway", 2.06, 1.85)])]
        self.go()
        Fake.status = 500
        st = self.go(NOW + 600)
        self.assertEqual((len(st["picks"]), st["status"]["state"]), (1, "problem"))

    def test_damaged_record_is_not_overwritten(self):
        path = os.path.join(self.dir, "tracker.json")
        with open(path, "w") as f:
            f.write('{"picks": {"1"')
        with self.assertRaises(ValueError):
            self.go()
        with open(path) as f:
            self.assertEqual(f.read(), '{"picks": {"1"')

    def test_missing_result_is_voided(self):
        Fake.events = [event([book("betfair_ex_uk", 2, 2), book("betway", 2.06, 1.85)])]
        self.go()
        self.assertEqual(self.go(KO + 3 * T.DAY)["picks"]["1"]["st"], "pending")
        st = self.go(KO + 5 * T.DAY)
        self.assertEqual((st["picks"]["1"]["st"], st["summary"]["graded"], st["summary"]["void"]), ("void", 0, 1))

    def test_verdicts(self):
        cfg = T.read_json(T.CONFIG, None)

        def verdict(values):
            picks = {str(i): {"st": "won", "units": 1.0, "cv": v, "rule": T.rule_id(cfg), "book": "b", "src": "exchange", "c": "eng.1"}
                     for i, v in enumerate(values)}
            return T.summarise({"picks": picks, "matches": {}}, cfg)["verdict"]
        self.assertEqual(verdict([.03, .01] * 99), "collecting")
        self.assertEqual(verdict([.03, .01] * 100), "promising")
        self.assertEqual(verdict([-.03, -.01] * 100), "no edge")
        self.assertEqual(verdict([.03, -.03] * 100), "unclear")


if __name__ == "__main__":
    unittest.main()
