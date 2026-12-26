"""Memory recall before a voice turn: searches run at once, within a time budget, and
short chit-chat skips the lookup (each second here delays Jarvis's first word).

Run: <voice venv python> -m unittest discover -s voice-engine/tests
"""
from __future__ import annotations

import json
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.recall import MemoryRecall  # noqa: E402


class FakeMem0:
    """A mem0 /search endpoint: agent-scoped and shared searches, each with its own delay."""

    def __init__(self, agent_delay: float, shared_delay: float, status: int = 200):
        self.calls: list[dict] = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):  # keep test output clean
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.calls.append(body)
                if status != 200:
                    self.send_response(status)
                    self.end_headers()
                    return
                agent = "agent_id" in body["filters"]
                time.sleep(agent_delay if agent else shared_delay)
                rows = [{"memory": "agent fact", "agent_id": "voice"}] if agent else [
                    {"memory": "shared fact"}, {"memory": "other agent fact", "agent_id": "x"}]
                data = json.dumps({"results": rows}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                data = json.dumps({"results": [{"memory": "fallback fact"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def recall(url: str, budget: float = 0.8) -> MemoryRecall:
    return MemoryRecall("mem0", url=url, agent_id="voice", include_shared=True, user_id="sam", budget=budget)


class CloudflareAccessHeadersTest(unittest.TestCase):
    """mem0 behind Cloudflare Access needs its service token, as the server's mem0AuthHeaders sends."""

    def headers(self, env: dict[str, str]) -> dict[str, str]:
        from unittest import mock
        from engine import recall as r
        with mock.patch.dict("os.environ", env, clear=False):
            return r._mem0_headers("m0sk_key", json_body=True)

    def test_both_vars_add_both_headers(self):
        h = self.headers({"ZUMIBOT_MEMORY_CF_CLIENT_ID": " id ", "ZUMIBOT_MEMORY_CF_CLIENT_SECRET": "secret"})
        self.assertEqual((h["CF-Access-Client-Id"], h["CF-Access-Client-Secret"], h["X-API-Key"]), ("id", "secret", "m0sk_key"))

    def test_one_var_alone_adds_neither(self):
        h = self.headers({"ZUMIBOT_MEMORY_CF_CLIENT_ID": "id", "ZUMIBOT_MEMORY_CF_CLIENT_SECRET": ""})
        self.assertNotIn("CF-Access-Client-Id", h)
        self.assertNotIn("CF-Access-Client-Secret", h)


class RecallBudgetTest(unittest.TestCase):
    def setUp(self):
        self.fakes: list[FakeMem0] = []

    def tearDown(self):
        for f in self.fakes:
            f.close()

    def fake(self, *a, **kw) -> FakeMem0:
        f = FakeMem0(*a, **kw)
        self.fakes.append(f)
        return f

    def test_agent_and_shared_searches_run_at_the_same_time(self):
        f = self.fake(agent_delay=0.4, shared_delay=0.4)
        t = time.monotonic()
        hits = recall(f.url, budget=2.0).fetch("what is my wife's name")
        took = time.monotonic() - t
        self.assertEqual(hits, ["agent fact", "shared fact"])  # agent first; other agents' rows dropped
        self.assertLess(took, 0.7, "the two searches ran one after the other")

    def test_a_slow_search_is_dropped_at_the_budget(self):
        f = self.fake(agent_delay=0.05, shared_delay=1.2)
        t = time.monotonic()
        hits = recall(f.url, budget=0.4).fetch("what is my wife's name")
        took = time.monotonic() - t
        self.assertEqual(hits, ["agent fact"])
        self.assertLess(took, 0.6)

    def test_short_chit_chat_skips_the_lookup(self):
        f = self.fake(agent_delay=0, shared_delay=0)
        r = recall(f.url)
        self.assertEqual(r.fetch("thank you"), [])
        self.assertEqual(r.fetch("okay."), [])
        self.assertEqual(f.calls, [])
        self.assertEqual(r.fetch("what's my wife's name"), ["agent fact", "shared fact"])

    def test_post_405_falls_back_to_one_get(self):
        f = self.fake(agent_delay=0, shared_delay=0, status=405)
        self.assertEqual(recall(f.url).fetch("what is my wife's name"), ["fallback fact"])

    def test_unreachable_server_returns_nothing_within_budget(self):
        t = time.monotonic()
        self.assertEqual(recall("http://127.0.0.1:9", budget=0.5).fetch("what is my wife's name"), [])
        self.assertLess(time.monotonic() - t, 0.7)

    def test_a_broken_endpoint_is_skipped_after_three_failed_turns(self):
        r = recall("http://127.0.0.1:9", budget=0.3)
        for _ in range(3):
            self.assertEqual(r.fetch("what is my wife's name"), [])
        t = time.monotonic()
        self.assertEqual(r.fetch("what is my wife's name"), [])
        self.assertLess(time.monotonic() - t, 0.05, "still waiting on an endpoint that keeps failing")
        r._skip_until = 0.0  # the back-off has run out: try again
        r.fetch("what is my wife's name")
        self.assertEqual(r._failures, 1)

    def test_an_answer_resets_the_failure_count(self):
        f = self.fake(agent_delay=0, shared_delay=0)
        r = recall(f.url)
        r._failures = 2
        r.fetch("what is my wife's name")
        self.assertEqual(r._failures, 0)

    def test_facts_already_given_this_session_are_not_repeated(self):
        f = self.fake(agent_delay=0, shared_delay=0)
        r = recall(f.url)
        self.assertEqual(r.fetch("what is my wife's name"), ["agent fact", "shared fact"])
        self.assertEqual(r.fetch("and what is her birthday"), [])


if __name__ == "__main__":
    unittest.main()
