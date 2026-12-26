"""Daily private Markdown voice conversation log and session carryover for ZumiBot.

Saves one Markdown file per day (0700 folder, 0600 files):
  # Sunday 22 November 2026

  ## 17:10
  17:10 You: what time is it
  17:10 Assistant: Ten past five.
  17:10 Timing: first reply 1.9 s, full reply 3.4 s (speech recognition 0.3 s, first text 1.2 s, end of turn 0.4 s, memory 0.2 s, voice 0.3 s)

Each "##" is one voice session. "Timing" lines are measured from the end of the
user's speech; `timings()` lists them with averages, and `recent()` leaves them out. `recent()` returns the latest exchanges to carry over
into a fresh session; `day()` and `search()` let the Voice Assistant look up past chats.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import date, datetime, timedelta
from pathlib import Path

log = logging.getLogger("zumibot.voice.conversations")

TIMING = re.compile(r"^(\d\d:\d\d) Timing: first reply (?:([\d.]+) s|none), full reply ([\d.]+) s")
LINE = re.compile(r"^(\d\d:\d\d) (You|Assistant|Jarvis): (.*)$")
MAX_LINE = 300
SEARCH_LIMIT = 20
INTERRUPTED = "[interrupted]"
STEPS = ("end of turn", "memory", "voice")


def _clean(text: object) -> str:
    return " ".join(str(text or "").split())


def _title(d: date) -> str:
    return f"{d:%A} {d.day} {d:%B}"


class ConversationLog:
    def __init__(self, folder: str | Path, speaker_label: str = "Assistant") -> None:
        self.folder = Path(folder)
        self.speaker_label = speaker_label
        self.session: str | None = None

    def record(
        self,
        heard: str | None,
        reply: str | None,
        session: str | None = None,
        interrupted: bool = False,
        when: datetime | None = None,
    ) -> None:
        heard_s, reply_s = _clean(heard), _clean(reply)
        if not reply_s:
            return
        when = when or datetime.now()
        if interrupted:
            reply_s = f"{reply_s} {INTERRUPTED}"
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            os.chmod(self.folder, 0o700)
            path = self.folder / f"{when:%Y-%m-%d}.md"
            new_file = not path.exists()
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, "a", encoding="utf-8") as f:
                if new_file:
                    f.write(f"# {_title(when)} {when.year}\n")
                if new_file or session != self.session:
                    f.write(f"\n## {when:%H:%M}\n")
                    self.session = session
                t = f"{when:%H:%M}"
                if heard_s:
                    f.write(f"{t} You: {heard_s}\n")
                f.write(f"{t} {self.speaker_label}: {reply_s}\n")
        except OSError as e:
            log.warning("could not save voice conversation: %s", e)

    def record_timing(
        self,
        first_ms: float | None,
        total_ms: float,
        stt_ms: float = 0.0,
        text_ms: float = 0.0,
        note: str = "",
        when: datetime | None = None,
        turn_wait_ms: float | None = None,
        recall_ms: float | None = None,
        voice_ms: float | None = None,
    ) -> None:
        """Append one turn's timing, from the end of the user's speech: to the first
        spoken audio (None when nothing was spoken) and to the end of the reply.

        "first text" is speech recognition plus Claude's wait for its first word. The
        steps after it are the rest of the first reply: the silence Jarvis waited to be
        sure the user had finished, the memory lookup before the turn is sent, and the
        voice (from the first word of text to the first audio). A step not measured
        this turn is left out."""
        when = when or datetime.now()
        first = f"{first_ms / 1000:.1f} s" if first_ms is not None else "none"
        steps = "".join(
            f", {name} {ms / 1000:.1f} s"
            for name, ms in (("end of turn", turn_wait_ms), ("memory", recall_ms), ("voice", voice_ms))
            if ms is not None
        )
        line = (
            f"{when:%H:%M} Timing: first reply {first}, full reply {total_ms / 1000:.1f} s"
            f" (speech recognition {stt_ms / 1000:.1f} s, first text {text_ms / 1000:.1f} s{steps})"
            + (f" {note}" if note else "")
        )
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            fd = os.open(self.folder / f"{when:%Y-%m-%d}.md", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError as e:
            log.warning("could not save voice timing: %s", e)

    def timings(self, which: str) -> str:
        """The day's timing lines with averages, for "how long do your answers take"."""
        lines = [x for x in self.day(which).splitlines() if TIMING.match(x)]
        if not lines:
            return ""
        firsts = [float(m.group(2)) for m in map(TIMING.match, lines) if m and m.group(2)]
        totals = [float(m.group(3)) for m in map(TIMING.match, lines) if m]
        avg = lambda v: f"{sum(v) / len(v):.1f} s" if v else "none"
        steps = []
        for name in STEPS:
            vals = [float(m.group(1)) for m in (re.search(rf", {name} ([\d.]+) s", x) for x in lines) if m]
            if vals:
                steps.append(f"{name} {avg(vals)}")
        return "\n".join(lines + [
            f"{len(lines)} turns. Average first reply {avg(firsts)}, average full reply {avg(totals)}."
            + (f" Steps: {', '.join(steps)}." if steps else "")
        ])

    def _days(self) -> list[tuple[date, Path]]:
        if not self.folder.exists():
            return []
        out: list[tuple[date, Path]] = []
        for p in self.folder.glob("????-??-??.md"):
            try:
                out.append((date.fromisoformat(p.stem), p))
            except ValueError:
                continue
        return sorted(out, reverse=True)

    @staticmethod
    def _exchanges(d: date, path: Path) -> list[tuple[str, list[str]]]:
        out: list[tuple[str, list[str]]] = []
        heading = _title(d)
        current: tuple[str, list[str]] | None = None
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            return out
        for line in text.splitlines():
            if line.startswith("## "):
                heading, current = f"{_title(d)}, {line[3:].strip()}", None
                continue
            m = LINE.match(line)
            if not m:
                continue
            if (
                m.group(2) == "You"
                or current is None
                or any((" Assistant: " in x or " Jarvis: " in x) for x in current[1])
            ):
                current = (heading, [])
                out.append(current)
            current[1].append(line)
        return out

    def recent(self, exchanges: int = 12, chars: int = 2600) -> str:
        picked: list[tuple[str, list[str]]] = []
        used = 0
        for d, path in self._days():
            for heading, lines in reversed(self._exchanges(d, path)):
                trimmed = [x if len(x) <= MAX_LINE else x[: MAX_LINE - 1] + "…" for x in lines]
                cost = sum(len(x) + 1 for x in trimmed) + len(heading) + 2
                if len(picked) >= exchanges or used + cost > chars:
                    return self._render(list(reversed(picked)))
                picked.append((heading, trimmed))
                used += cost
        return self._render(list(reversed(picked)))

    @staticmethod
    def _render(items: list[tuple[str, list[str]]]) -> str:
        out: list[str] = []
        last: str | None = None
        for heading, lines in items:
            if heading != last:
                out.append(("\n" if out else "") + heading)
                last = heading
            out.extend(lines)
        return "\n".join(out)

    def day(self, which: str) -> str:
        path = self.folder / f"{which}.md"
        try:
            return path.read_text(encoding="utf-8").strip()
        except OSError:
            return ""

    def search(self, words: str, limit: int = SEARCH_LIMIT) -> str:
        terms = [w.lower() for w in words.split() if w.strip()]
        if not terms:
            return ""
        hits: list[tuple[str, list[str]]] = []
        for d, path in self._days():
            for heading, lines in reversed(self._exchanges(d, path)):
                text = " ".join(lines).lower()
                if all(t in text for t in terms):
                    hits.append((heading, lines))
                    if len(hits) >= limit:
                        return self._render(hits)
        return self._render(hits)


def resolve_day(which: str, today: date | None = None) -> str:
    today = today or date.today()
    w = which.strip().lower()
    if w in ("", "today"):
        return today.isoformat()
    if w == "yesterday":
        return (today - timedelta(days=1)).isoformat()
    names = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    if w in names:
        back = (today.weekday() - names.index(w)) % 7 or 7
        return (today - timedelta(days=back)).isoformat()
    return date.fromisoformat(w).isoformat()
