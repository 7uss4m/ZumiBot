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
import urllib.parse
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
        agent_id: str = "",
        include_shared: bool = True,
    ) -> None:
        self.provider = (provider or "none").strip().lower()
        self.url = (url or "").strip().rstrip("/")
        self.token = (token or "").strip()
        self.corrections = parse_corrections(corrections_raw)
        self.timeout = timeout
        self.limit = limit
        self.agent_id = (agent_id or "").strip()
        self.include_shared = include_shared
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
                body: dict[str, Any] = {
                    "query": query,
                    "limit": self.limit,
                    "include_shared": self.include_shared,
                }
                if self.agent_id:
                    body["agent_id"] = self.agent_id
                payload = json.dumps(body).encode("utf-8")
                headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
                if self.token:
                    headers["Authorization"] = f"Bearer {self.token}"
                endpoint = self.url if self.url.endswith("/search") else f"{self.url}/search"
                req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
                try:
                    with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    return _extract_texts(data)
                except urllib.error.HTTPError as err:
                    if err.code != 405:
                        raise
                    params: dict[str, str] = {
                        "query": query,
                        "limit": str(self.limit),
                        "include_shared": "true" if self.include_shared else "false",
                    }
                    if self.agent_id:
                        params["agent_id"] = self.agent_id
                    get_headers = {"User-Agent": USER_AGENT}
                    if self.token:
                        get_headers["Authorization"] = f"Bearer {self.token}"
                    get_req = urllib.request.Request(
                        f"{endpoint}?{urllib.parse.urlencode(params)}",
                        headers=get_headers,
                        method="GET",
                    )
                    with urllib.request.urlopen(get_req, timeout=self.timeout) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    return _extract_texts(data)
        return []

    def learn(self, text: str, kind: str = "fact", scope: str = "agent") -> tuple[bool, str]:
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
                target_agent = self.agent_id if scope != "shared" and self.agent_id else None
                headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
                if self.token:
                    headers["Authorization"] = f"Bearer {self.token}"
                ingest_body: dict[str, Any] = {
                    "messages": f"[{kind}] {text}" if kind and kind != "fact" else text,
                    "source": f"zumibot:{target_agent}" if target_agent else "zumibot-voice",
                    "metadata": {"kind": kind},
                }
                if target_agent:
                    ingest_body["agent_id"] = target_agent
                ingest_url = self.url if self.url.endswith("/ingest") else f"{self.url}/ingest"
                try:
                    req = urllib.request.Request(
                        ingest_url,
                        data=json.dumps(ingest_body).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=30.0) as resp:
                        resp.read()
                    return True, f"Saved to Mem0 memory ({f'agent:{target_agent}' if target_agent else 'shared'})."
                except urllib.error.HTTPError as err:
                    if err.code not in (404, 405):
                        raise
                    learn_body: dict[str, Any] = {"text": text, "kind": kind}
                    if target_agent:
                        learn_body["agent_id"] = target_agent
                    learn_url = self.url if self.url.endswith("/learn") else f"{self.url}/learn"
                    req = urllib.request.Request(
                        learn_url,
                        data=json.dumps(learn_body).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=30.0) as resp:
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
        agent_id=os.environ.get("ZUMIBOT_AGENT_NAME", ""),
        include_shared=os.environ.get("ZUMIBOT_MEMORY_INCLUDE_SHARED", "1") != "0",
    )
