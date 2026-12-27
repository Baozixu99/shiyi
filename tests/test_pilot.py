"""Synthetic fixtures only. Never write them to a real study folder."""
import csv
import json
import runpy
import tempfile
import unittest
from pathlib import Path


PILOT = runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools" / "pilot-summary.py"))
summarize = PILOT["summarize"]
ROW = ["TEST0001", "pilot", "yes", "SA", "2026-12-01", "0", "1", "2", "2", "3", "1"]
STATS = dict(schema="shiyi-study-1", days=7, to="2026-12-07", reviewedCards=1,
             daysActive=2, answers=4, scheduledFirstAnswers=2, scheduledFirstGood=1,
             remembered=3, uncertain=0, forgotten=1, practiceAnswers=2, cards=1, mastered=0)
STATS["from"] = ROW[4]


class PilotTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.write(ROW)

    def write(self, *rows):
        with (self.folder / "pilot.csv").open("w", encoding="utf-8-sig", newline="") as f:
            csv.writer(f).writerows([PILOT["FIELDS"], *rows])

    def data(self, key, data):
        (self.folder / f"TEST0001.{key}.json").write_text(json.dumps(data), encoding="utf-8")

    def test_self_report_denominator_and_feedback(self):
        self.data("study", STATS)
        self.data("feedback", dict(task="review", completed=False, rating=2))
        self.write(ROW, ROW)
        result = summarize(self.folder)
        self.assertEqual(result["participants"], 1)
        self.assertEqual(result["selfReport"]["firstGoodRate"], 0.5)
        self.assertEqual(result["selfReport"]["answers"], 4)
        self.assertEqual(result["feedback"]["byTask"]["review"]["completion"], 0)
        self.assertIsNone(result["feedback"]["byTask"]["other"]["meanRating"])
        self.assertNotIn("TEST0001", json.dumps(result))
        self.assertNotIn("2026-", json.dumps(result))

    def test_demo_and_revoked_never_loaded(self):
        self.write(ROW, ROW[:2] + ["withdrawn"] + ROW[3:],
                   ["TEST0002", "demo"] + ROW[2:], ["TEST0003", "pilot", "no"] + ROW[3:])
        self.data("study", {"should": "not parse"})
        result = summarize(self.folder)
        self.assertEqual(result["participants"], 0)
        self.assertIsNone(result["selfReport"]["firstGoodRate"])
        self.assertIsNone(result["objectiveRecall"]["d7"]["meanDifference"])

    def test_four_orders_paired_gain(self):
        for order, sign in (("SA", 1), ("RB", 1), ("SB", -1), ("RA", -1)):
            with self.subTest(order=order):
                self.write(ROW[:3] + [order] + ROW[4:])
                result = summarize(self.folder)["objectiveRecall"]
                self.assertEqual(result["d7"]["meanDifference"], 2 * sign)
                self.assertEqual(result["d7GainFromPre"]["meanDifference"], 3 * sign)

    def test_missing_is_not_zero(self):
        self.write(ROW, ["TEST0002"] + ROW[1:-1] + [""])
        result = summarize(self.folder)
        self.assertEqual(result["d7MissingPairs"], 1)
        self.assertEqual(result["objectiveRecall"]["post"]["n"], 2)
        self.assertEqual(result["objectiveRecall"]["d7"]["n"], 1)
        self.assertEqual(result["objectiveRecall"]["d7GainFromPre"]["n"], 1)

    def test_conflict_or_malformed_stops_summary(self):
        for bad in (ROW[:-1] + ["4"], ["../TEST1"] + ROW[1:], ROW[:-1] + ["5"]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.write(ROW, bad)
                summarize(self.folder)

    def test_window_and_totals_checked(self):
        for bad in ({"answers": 7}, {"daysActive": True}, {"practiceAnswers": 4},
                    {"to": "2026-12-10"}, {"schema": "backup"}, {"content": "private"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.data("study", {**STATS, **bad})
                summarize(self.folder)
        self.data("study", dict(STATS, days=30, to="2026-12-30"))
        self.assertEqual(summarize(self.folder, 30)["selfReport"]["n"], 1)

    def test_no_free_text_or_untyped_feedback(self):
        valid = dict(task="capture", completed=True, rating=5)
        for bad in ({"completed": 1}, {"name": "private"}, {"rating": True}, {"rating": 6}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.data("feedback", {**valid, **bad})
                summarize(self.folder)
