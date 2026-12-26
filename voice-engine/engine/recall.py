"""Optional per-turn semantic memory recall for ZumiBot Voice Assistant.

Off by default. Supports:
- `cortexdb`: OpenHuman / CortexDB JSON-RPC endpoint (`ZUMIBOT_MEMORY_URL` + `ZUMIBOT_MEMORY_TOKEN`)
- `mem0`: local Mem0 client (`ZUMIBOT_MEMORY_URL` optional HTTP server, or local mem0 Python package)

Also applies optional user-configured "heard -> meant" phonetic corrections
(`ZUMIBOT_HEARD_CORRECTIONS`, one `heard -> meant` pair per line) before querying.
"""
from __future__ import annotations

import getpass
import json
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any, Callable

log = logging.getLogger("zumibot.voice.recall")

USER_AGENT = "ZumiBot-Voice-Recall/1.0"
# Fewer words than this is chit-chat ("thank you", "okay"): no lookup, no wait.
MIN_WORDS = 3
# After this many turns in a row where every search failed (an unreachable or wrong
# URL), skip lookups for BACKOFF_S instead of making each turn wait the full budget.
MAX_FAILURES = 3
BACKOFF_S = 300.0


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


def _default_user_id() -> str:
    env_uid = os.environ.get("ZUMIBOT_MEMORY_USER_ID", "").strip()
    if env_uid:
        return env_uid
    try:
        return getpass.getuser() or "default"
    except Exception:
        return "default"


def _mem0_headers(token: str, *, json_body: bool = True) -> dict[str, str]:
    headers: dict[str, str] = {"User-Agent": USER_AGENT}
    if json_body:
        headers["Content-Type"] = "application/json"
    if token:
        if token.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {token}"
        else:
            headers["X-API-Key"] = token
    # mem0 behind Cloudflare Access: without its service token every path answers with the
    # login page. Same env vars as the server's mem0AuthHeaders (semanticRecall.ts).
    cf_id = os.environ.get("ZUMIBOT_MEMORY_CF_CLIENT_ID", "").strip()
    cf_secret = os.environ.get("ZUMIBOT_MEMORY_CF_CLIENT_SECRET", "").strip()
    if cf_id and cf_secret:
        headers["CF-Access-Client-Id"] = cf_id
        headers["CF-Access-Client-Secret"] = cf_secret
    return headers


class MemoryRecall:
    def __init__(
        self,
        provider: str,
        url: str = "",
        token: str = "",
        corrections_raw: str = "",
        timeout: float = 1.5,
        limit: int = 5,
        budget: float = 0.8,
        agent_id: str = "",
        include_shared: bool = True,
        user_id: str = "",
    ) -> None:
        self.provider = (provider or "none").strip().lower()
        self.url = (url or "").strip().rstrip("/")
        self.token = (token or "").strip()
        self.corrections = parse_corrections(corrections_raw)
        self.timeout = timeout
        self.budget = budget  # the most a turn waits for its facts, in seconds
        self.limit = limit
        self.agent_id = (agent_id or "").strip()
        self.include_shared = include_shared
        self.user_id = (user_id or "").strip() or _default_user_id()
        self._seen: set[str] = set()
        self._failures = 0
        self._skip_until = 0.0

    def reset_session(self) -> None:
        self._seen.clear()

    def correct_text(self, text: str) -> str:
        return apply_corrections(text, self.corrections)

    def fetch(self, query: str) -> list[str]:
        """Facts for this turn. The turn waits on this before it goes to Claude, so every
        search runs at once and whatever has not answered within `budget` is dropped."""
        if self.provider == "none" or len(re.findall(r"\w+", query)) < MIN_WORDS:
            return []
        if time.monotonic() < self._skip_until:
            return []
        corrected = self.correct_text(query)
        queries = [corrected] if corrected != query else []
        queries.append(query)
        jobs = [job for q in queries for job in self._jobs(q)]
        if not jobs:
            return []
        pool = ThreadPoolExecutor(max_workers=len(jobs), thread_name_prefix="recall")
        futures = [pool.submit(job) for job in jobs]
        wait(futures, timeout=self.budget)
        # Late searches finish (or time out) on their own threads; nobody waits for them.
        pool.shutdown(wait=False, cancel_futures=True)
        hits: list[str] = []
        answered = 0
        for fut in futures:  # in job order: the agent's own memories before shared ones
            if not fut.done() or fut.cancelled():
                log.debug("memory recall: a search missed the %.1f s budget", self.budget)
                continue
            try:
                rows = fut.result()
            except Exception as e:
                log.debug("memory recall skipped: %s", e)
                continue
            answered += 1
            for item in rows:
                s = " ".join(str(item).split()).strip()
                if not s or s in self._seen or s in hits:
                    continue
                hits.append(s)
                if len(hits) >= self.limit:
                    break
            if len(hits) >= self.limit:
                break
        self._seen.update(hits)
        self._note_outcome(answered > 0)
        return hits

    def _note_outcome(self, ok: bool) -> None:
        if ok:
            self._failures = 0
            return
        self._failures += 1
        if self._failures >= MAX_FAILURES:
            self._failures = 0
            self._skip_until = time.monotonic() + BACKOFF_S
            log.warning("memory recall: %d turns without an answer from %s; skipping lookups for %.0f s",
                        MAX_FAILURES, self.url, BACKOFF_S)

    def _jobs(self, query: str) -> list[Callable[[], list[str]]]:
        """The searches one query needs, each a call returning fact texts."""
        if self.provider == "cortexdb" and self.url:
            return [lambda: self._cortexdb_recall(query)]
        if self.provider == "mem0" and self.url:
            if self.agent_id and self.include_shared:
                return [
                    lambda: self._mem0({"user_id": self.user_id, "agent_id": self.agent_id}, self.limit, query, fallback=True),
                    lambda: self._mem0({"user_id": self.user_id}, max(self.limit * 2, 10), query, shared_only=True),
                ]
            flt = {"user_id": self.user_id}
            if self.agent_id:
                flt["agent_id"] = self.agent_id
            top_k = self.limit if self.agent_id else max(self.limit * 2, 10)
            return [lambda: self._mem0(flt, top_k, query, fallback=True, shared_only=not self.agent_id)]
        return []

    def _cortexdb_recall(self, query: str) -> list[str]:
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

    def _mem0(self, filters: dict[str, str], top_k: int, query: str, *, fallback: bool = False,
              shared_only: bool = False) -> list[str]:
        """One mem0 search. A server without POST /search (405) gets one GET instead, from
        the `fallback` search only, so the shared search does not repeat it."""
        endpoint = self.url if self.url.endswith("/search") else f"{self.url}/search"
        body = {"query": query, "filters": filters, "top_k": top_k, "limit": top_k}
        req = urllib.request.Request(endpoint, data=json.dumps(body).encode("utf-8"),
                                     headers=_mem0_headers(self.token, json_body=True), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if err.code != 405:
                raise
            return self._mem0_get(endpoint, query) if fallback else []
        if isinstance(raw, dict):
            rows = raw.get("results") or raw.get("items") or raw.get("memories") or []
        elif isinstance(raw, list):
            rows = raw
        else:
            rows = []
        rows = [r for r in rows if isinstance(r, dict)]
        if shared_only:
            rows = [r for r in rows if not (r.get("agent_id") or (r.get("metadata") or {}).get("agent_id"))]
        return _extract_texts(rows)[: self.limit]

    def _mem0_get(self, endpoint: str, query: str) -> list[str]:
        params: dict[str, str] = {
            "query": query,
            "user_id": self.user_id,
            "limit": str(self.limit),
            "include_shared": "true" if self.include_shared else "false",
        }
        if self.agent_id:
            params["agent_id"] = self.agent_id
        get_req = urllib.request.Request(
            f"{endpoint}?{urllib.parse.urlencode(params)}",
            headers=_mem0_headers(self.token, json_body=False),
            method="GET",
        )
        with urllib.request.urlopen(get_req, timeout=self.timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return _extract_texts(data)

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
                headers = _mem0_headers(self.token, json_body=True)
                content = f"[{kind}] {text}" if kind and kind != "fact" else text
                # 1. Official mem0/server: POST /memories
                mem_body: dict[str, Any] = {
                    "messages": [{"role": "user", "content": content}],
                    "user_id": self.user_id,
                    "metadata": {"kind": kind, "scope": "agent" if target_agent else "shared", "source": f"zumibot:{target_agent}" if target_agent else "zumibot-voice"},
                }
                if target_agent:
                    mem_body["agent_id"] = target_agent
                try:
                    req = urllib.request.Request(
                        f"{self.url}/memories",
                        data=json.dumps(mem_body).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=45.0) as resp:
                        resp.read()
                    return True, f"Saved to Mem0 memory ({f'agent:{target_agent}' if target_agent else 'shared'})."
                except urllib.error.HTTPError as err:
                    if err.code not in (404, 405):
                        raise
                # 2. Fallback for local Mem0 hubs (/ingest then /learn)
                ingest_body: dict[str, Any] = {
                    "messages": content,
                    "user_id": self.user_id,
                    "source": f"zumibot:{target_agent}" if target_agent else "zumibot-voice",
                    "metadata": {"kind": kind},
                }
                if target_agent:
                    ingest_body["agent_id"] = target_agent
                try:
                    req = urllib.request.Request(
                        f"{self.url}/ingest",
                        data=json.dumps(ingest_body).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=45.0) as resp:
                        resp.read()
                    return True, f"Saved to Mem0 memory ({f'agent:{target_agent}' if target_agent else 'shared'})."
                except urllib.error.HTTPError as err:
                    if err.code not in (404, 405):
                        raise
                    learn_body: dict[str, Any] = {"text": text, "kind": kind, "user_id": self.user_id}
                    if target_agent:
                        learn_body["agent_id"] = target_agent
                    req = urllib.request.Request(
                        f"{self.url}/learn",
                        data=json.dumps(learn_body).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=45.0) as resp:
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


def _float_env(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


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
        budget=_float_env("ZUMIBOT_MEMORY_BUDGET", 0.8),
    )
