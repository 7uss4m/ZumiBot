"""Optional per-turn semantic memory recall for ZumiBot Voice Assistant.

Off by default. Supports:
- `cortexdb`: OpenHuman / CortexDB JSON-RPC endpoint (`ZUMIBOT_MEMORY_URL` + `ZUMIBOT_MEMORY_TOKEN`)
- `mem0`: local Mem0 client (`ZUMIBOT_MEMORY_URL` optional HTTP server, or local mem0 Python package)

Also applies optional user-configured "heard -> meant" phonetic corrections
(`ZUMIBOT_HEARD_CORRECTIONS`, one `heard -> meant` pair per line) before querying.
"""
from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.request
from typing import Any

log = logging.getLogger("zumibot.voice.recall")

USER_AGENT = "ZumiBot-Voice-Recall/1.0"


def parse_corrections(raw: str) -> list[tuple[re.Pattern[str], str]]:
    pairs: list[tuple[re.Pattern[str], str]] = []
    for line in (raw or "").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        sep = "->" if "->" in s else ("→" if "→" in s else None)
        if not sep:
            continue
        left, right = s.split(sep, 1)
        heard, meant = left.strip(), right.strip()
        if heard and meant:
            pairs.append((re.compile(rf"\b{re.escape(heard)}\b", re.I), meant))
    return pairs


def apply_corrections(text: str, pairs: list[tuple[re.Pattern[str], str]]) -> str:
    out = text
    for pat, repl in pairs:
        out = pat.sub(repl, out)
    return out


class MemoryRecall:
    def __init__(
        self,
        provider: str,
        url: str = "",
        token: str = "",
        corrections_raw: str = "",
        timeout: float = 1.2,
        limit: int = 5,
    ) -> None:
        self.provider = (provider or "none").strip().lower()
        self.url = (url or "").strip().rstrip("/")
        self.token = (token or "").strip()
        self.corrections = parse_corrections(corrections_raw)
        self.timeout = timeout
        self.limit = limit
        self._seen: set[str] = set()

    def reset_session(self) -> None:
        self._seen.clear()

    def correct_text(self, text: str) -> str:
        return apply_corrections(text, self.corrections)

    def fetch(self, query: str) -> list[str]:
        if self.provider == "none" or not query.strip():
            return []
        corrected = self.correct_text(query)
        queries = [corrected] if corrected != query else []
        queries.append(query)
        hits: list[str] = []
        for q in queries:
            try:
                rows = self._query_backend(q)
            except Exception as e:
                log.debug("memory recall skipped: %s", e)
                rows = []
            for item in rows:
                s = " ".join(str(item).split()).strip()
                if not s or s in self._seen or s in hits:
                    continue
                hits.append(s)
                self._seen.add(s)
                if len(hits) >= self.limit:
                    return hits
        return hits

    def _query_backend(self, query: str) -> list[str]:
        if self.provider == "cortexdb" and self.url:
            payload = json.dumps({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "memory_recall",
                "params": {"query": query, "limit": self.limit},
            }).encode("utf-8")
            headers = {
                "Content-Type": "application/json",
                "User-Agent": USER_AGENT,
            }
            if self.token:
                headers["Authorization"] = f"Bearer {self.token}"
            req = urllib.request.Request(self.url, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            return _extract_texts(data.get("result"))

        if self.provider == "mem0":
            if self.url:
                payload = json.dumps({"query": query, "limit": self.limit}).encode("utf-8")
                headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
                if self.token:
                    headers["Authorization"] = f"Bearer {self.token}"
                endpoint = self.url if self.url.endswith("/search") else f"{self.url}/search"
                req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                return _extract_texts(data)
        return []

    def learn(self, text: str, kind: str = "fact") -> tuple[bool, str]:
        if self.provider == "none":
            return False, "Memory provider is not enabled."
        if not self.url:
            return False, "Memory URL is not configured."
        try:
            if self.provider == "cortexdb":
                payload = json.dumps({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "memory_learn",
                    "params": {"text": f"[{kind}] {text}"},
                }).encode("utf-8")
                headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
                if self.token:
                    headers["Authorization"] = f"Bearer {self.token}"
                req = urllib.request.Request(self.url, data=payload, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    resp.read()
                return True, "Saved to CortexDB memory."
            if self.provider == "mem0":
                payload = json.dumps({"text": text, "kind": kind}).encode("utf-8")
                headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
                if self.token:
                    headers["Authorization"] = f"Bearer {self.token}"
                endpoint = self.url if self.url.endswith("/learn") else f"{self.url}/learn"
                req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    resp.read()
                return True, "Saved to Mem0 memory."
        except (OSError, urllib.error.URLError, json.JSONDecodeError) as e:
            return False, f"Memory save failed: {e}"
        return False, "Unsupported memory provider."


def _extract_texts(node: Any) -> list[str]:
    out: list[str] = []
    if isinstance(node, list):
        for item in node:
            out.extend(_extract_texts(item))
    elif isinstance(node, dict):
        for k in ("text", "memory", "content", "fact"):
            v = node.get(k)
            if isinstance(v, str) and v.strip():
                out.append(v.strip())
                return out
        for k in ("items", "results", "memories", "hits"):
            if k in node:
                out.extend(_extract_texts(node[k]))
    elif isinstance(node, str) and node.strip():
        out.append(node.strip())
    return out


def from_env() -> MemoryRecall | None:
    if os.environ.get("ZUMIBOT_MEMORY_RECALL") != "1":
        return None
    provider = os.environ.get("ZUMIBOT_MEMORY_PROVIDER", "none").strip().lower()
    if provider == "none":
        return None
    return MemoryRecall(
        provider=provider,
        url=os.environ.get("ZUMIBOT_MEMORY_URL", ""),
        token=os.environ.get("ZUMIBOT_MEMORY_TOKEN", ""),
        corrections_raw=os.environ.get("ZUMIBOT_HEARD_CORRECTIONS", ""),
    )
