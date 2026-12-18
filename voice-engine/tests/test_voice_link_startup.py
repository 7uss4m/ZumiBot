"""Startup race: ws events that arrive while JarvisZumiVoice is still loading.

Run: <voice venv python> -m unittest discover -s voice-engine/tests
"""
from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import voice_link  # noqa: E402


class _StopInit(Exception):
    pass


class StartupEventTest(unittest.TestCase):
    def test_events_during_startup_do_not_crash_and_collect_dispatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tracker = Path(tmp) / "zumi_dispatches.json"
            tracker.write_text(json.dumps([{
                "chatId": "other-chat", "agent": "homelab", "task": "check disk",
                "status": "running", "dispatchedAt": time.time() - 5,
                "prevAssistantIds": [],
            }]), encoding="utf-8")

            errors: list[BaseException] = []

            class FakeRpc:
                """Delivers events from its constructor, as the real reader thread can."""

                def __init__(self, origin: str, secret: str, on_event) -> None:
                    for event, payload in (
                        ("chats:push", {"chatId": "other-chat", "kind": "meta",
                                        "meta": {"running": False, "replyAt": time.time() * 1000}}),
                        ("chats:push", {"chatId": "x", "kind": "approvals", "pending": 1, "agent": "nora-lead"}),
                        ("notify:show", {"chatId": "y", "title": "life", "body": "done"}),
                    ):
                        try:
                            on_event(event, payload)
                        except BaseException as exc:  # what the reader thread would hit
                            errors.append(exc)

                def call(self, method: str, *args, **kwargs):
                    assert method == "chats:items"
                    return {"items": [{"type": "assistant", "id": "a1", "text": "Disk is fine."}]}

            with mock.patch.object(voice_link, "DISPATCH_TRACKER", tracker), \
                 mock.patch.object(voice_link, "discover_bridge",
                                   return_value={"origin": "http://127.0.0.1:1", "secret": "s", "pid": 1}), \
                 mock.patch.object(voice_link, "ZumiRpcClient", FakeRpc), \
                 mock.patch.object(voice_link.JarvisZumiVoice, "_ensure_chat", side_effect=_StopInit):
                with self.assertRaises(_StopInit):
                    voice_link.JarvisZumiVoice("voice-assistant", tmp, use_wake=True, new_chat=False, control_stdio=True)

                self.assertEqual(errors, [])
                # The dispatched reply is collected on a worker thread; keep the
                # tracker patched until it has marked the dispatch done.
                deadline = time.time() + 5
                while time.time() < deadline and json.loads(tracker.read_text())[0]["status"] != "done":
                    time.sleep(0.05)
                self.assertEqual(json.loads(tracker.read_text())[0]["status"], "done")

if __name__ == "__main__":
    unittest.main()
