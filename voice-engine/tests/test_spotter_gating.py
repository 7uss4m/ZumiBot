"""Gating of speech nobody addressed to Jarvis: fragments, echo of its own voice,
and what the recognizer invents in silence."""
import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from engine import spotter, voice  # noqa: E402


class FragmentTests(unittest.TestCase):
    def test_fragments(self):
        for t in ["Yeah, yeah.", "And.", "So, um...", "Okay okay", "Right.", "Mm-hmm", "Thanks for watching!", "you you"]:
            self.assertTrue(spotter.is_fragment(t), t)

    def test_real_requests(self):
        for t in ["Why?", "Are you smart about it?", "What time is it", "You heard, yeah, yeah, and I didn't say anything to."]:
            self.assertFalse(spotter.is_fragment(t), t)

    def test_hallucinations_are_noise(self):
        for t in ["Thank you for watching.", "Subtitles by the Amara.org community", "Please subscribe."]:
            self.assertTrue(spotter.is_noise(t), t)
        self.assertFalse(spotter.is_noise("Please send the report."))


class EchoTests(unittest.TestCase):
    said = ["That's my inference from the numbers, not a measurement.",
            "I can have Voice Dev measure each step exactly, if you'd like."]

    def test_bent_echo(self):
        # 18 Dec 2026: Jarvis said "I can have…" and heard "I can't." as the user.
        self.assertTrue(spotter.is_echo("I can't.", self.said, "Hey Jarvis"))

    def test_real_speech_is_not_echo(self):
        self.assertFalse(spotter.is_echo("I didn't say anything, and you hear I can't.", self.said, "Hey Jarvis"))
        self.assertFalse(spotter.is_echo("Jarvis, measure each step", self.said, "Hey Jarvis"))


def _bare_voice():
    v = voice.Voice.__new__(voice.Voice)
    v.lock = threading.Lock()
    v.history, v._heard_at, v.pieces = [], {}, {}
    v._busy = threading.Event()
    return v


class RecentlySaidTests(unittest.TestCase):
    def test_queued_early_counts_while_pending_and_after_playing(self):
        v = _bare_voice()
        entry = [time.monotonic() - 30, "I can have Voice Dev measure each step."]
        v.history.append(entry)
        v._heard_at[1] = entry
        v.pieces[1] = [entry[1], None, 0.0, False]
        self.assertIn(entry[1], v.recently_said(8.0))  # still queued
        v.pieces.clear()
        v._stamp_heard()  # it finished playing just now
        self.assertIn(entry[1], v.recently_said(8.0))
        self.assertGreater(v.last_heard(), time.monotonic() - 1)


if __name__ == "__main__":
    unittest.main()
