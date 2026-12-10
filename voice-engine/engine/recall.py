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
        agent_id: str = "",
        include_shared: bool = True,
        user_id: str = "",
    ) -> None:
        self.provider = (provider or "none").strip().lower()
        self.url = (url or "").strip().rstrip("/")
        self.token = (token or "").strip()
        self.corrections = parse_corrections(corrections_raw)
        self.timeout = timeout
        self.limit = limit
        self.agent_id = (agent_id or "").strip()
        self.include_shared = include_shared
        self.user_id = (user_id or "").strip() or _default_user_id()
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
                headers = _mem0_headers(self.token, json_body=True)
                endpoint = self.url if self.url.endswith("/search") else f"{self.url}/search"

                def _post_search(filters: dict[str, str], top_k: int) -> list[dict[str, Any]]:
                    body = {"query": query, "filters": filters, "top_k": top_k, "limit": top_k}
                    req = urllib.request.Request(endpoint, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
                    with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                        raw = json.loads(resp.read().decode("utf-8"))
                    if isinstance(raw, dict):
                        rows = raw.get("results") or raw.get("items") or raw.get("memories") or []
                    elif isinstance(raw, list):
                        rows = raw
                    else:
                        rows = []
                    return [r for r in rows if isinstance(r, dict)]

                try:
                    if self.agent_id and self.include_shared:
                        agent_rows = _post_search({"user_id": self.user_id, "agent_id": self.agent_id}, self.limit)
                        shared_all = _post_search({"user_id": self.user_id}, max(self.limit * 2, 10))
                        shared_rows = [r for r in shared_all if not (r.get("agent_id") or (r.get("metadata") or {}).get("agent_id"))]
                        return _extract_texts([*agent_rows, *shared_rows])[: self.limit]
                    flt = {"user_id": self.user_id}
                    if self.agent_id:
                        flt["agent_id"] = self.agent_id
                    rows = _post_search(flt, self.limit if self.agent_id else max(self.limit * 2, 10))
                    if not self.agent_id:
                        rows = [r for r in rows if not (r.get("agent_id") or (r.get("metadata") or {}).get("agent_id"))]
                    return _extract_texts(rows)[: self.limit]
                except urllib.error.HTTPError as err:
                    if err.code != 405:
                        raise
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
