"""The voice log's per-turn timing line names the steps behind the first spoken word.

Run: <voice venv python> -m unittest discover -s voice-engine/tests
"""
from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.conversations import ConversationLog  # noqa: E402

WHEN = datetime(2026, 12, 19, 0, 3)


class TimingStepsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log = ConversationLog(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def lines(self) -> list[str]:
        return (Path(self.tmp.name) / "2026-12-19.md").read_text().splitlines()

    def test_steps_follow_the_old_fields(self):
        self.log.record_timing(7900, 32100, 600, 4000, when=WHEN, turn_wait_ms=900, recall_ms=420, voice_ms=700)
        self.assertEqual(self.lines(), [
            "00:03 Timing: first reply 7.9 s, full reply 32.1 s (speech recognition 0.6 s, first text 4.0 s,"
            " end of turn 0.9 s, memory 0.4 s, voice 0.7 s)"
        ])

    def test_unknown_steps_are_left_out(self):
        self.log.record_timing(None, 5000, 600, 4000, "[interrupted]", when=WHEN, turn_wait_ms=900)
        self.assertEqual(self.lines(), [
            "00:03 Timing: first reply none, full reply 5.0 s (speech recognition 0.6 s, first text 4.0 s,"
            " end of turn 0.9 s) [interrupted]"
        ])

    def test_averages_include_the_steps(self):
        self.log.record_timing(8000, 30000, 600, 4000, when=WHEN, turn_wait_ms=1000, recall_ms=400, voice_ms=600)
        self.log.record_timing(6000, 20000, 400, 3000, when=WHEN, turn_wait_ms=500, recall_ms=0, voice_ms=800)
        self.log.record_timing(7000, 10000, 500, 3500, when=WHEN)  # an older-style line: no steps
        out = self.log.timings("2026-12-19").splitlines()
        self.assertEqual(out[-1], "3 turns. Average first reply 7.0 s, average full reply 20.0 s."
                                  " Steps: end of turn 0.8 s, memory 0.2 s, voice 0.7 s.")


if __name__ == "__main__":
    unittest.main()
