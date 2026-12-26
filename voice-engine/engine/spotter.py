"""Generic utterance spotter and control-phrase matcher for ZumiBot Voice Assistant.

Understands short transcripts:
- Is the user addressing the assistant (configurable wake phrase + common near-misses)?
- Telling it to stop / interrupt mid-speech?
- Ending the conversation ("that's all", "thank you", "go to sleep")?
- Resetting the session ("new conversation", "start over")?
- Background noise, backchannel ("mm-hmm", "right"), or self-echo?
"""
from __future__ import annotations

import os
import re

_CALL = r"(?:hey|hi|hello|ok|okay|oh|yo|wake up|wakey wakey|are you there|you there)"

_KNOWN_VARIANTS: dict[str, list[str]] = {
    "jarvis": ["jarvis", "jervis", "javis", "jarvas", "jarves", "jarviss"],
    "zumi": ["zumi", "zoomy", "zoomie", "zumibot", "zumi bot", "sue me"],
}

_STOP = re.compile(
    r"^(?:ok(?:ay)?[, ]+)?(?:stop|wait|hold on|hang on|pause|quiet|be quiet|shut up|enough|"
    r"cancel|stop talking|one moment|one sec(?:ond)?)(?:\s+(?:please|it|that))?[.!]*$",
    re.I,
)
_RESET = re.compile(
    r"^(?:new conversation|start over|fresh start|clean slate|"
    r"forget (?:this|that) conversation)[.!]*$",
    re.I,
)
_NOISE = re.compile(
    r"^(?:you|\.+|uh+|um+|hmm+|mm+|ah+|oh|huh|okay|ok|yeah|yes|no)[.!?]*$",
    re.I,
)
# What Whisper-style recognizers "hear" in silence or hum (their subtitle training data).
_HALLUCINATION = re.compile(
    r"^(?:(?:thanks|thank you)(?: so much)? for watching|please subscribe|subscribe to (?:my|the) channel|"
    r"like and subscribe|see you (?:in the )?next (?:time|video)|subtitles? by\b.*|captions? by\b.*|"
    r"transcribed by\b.*|amara\.org.*|you(?:[\s,.]+you)+|bye[.!]*)[.!?]*$",
    re.I,
)
# Words that carry no request on their own ("And.", "So, um...").
_FILLER = {
    "and", "so", "but", "or", "then", "well", "like", "um", "uh", "er", "ah", "oh", "hmm", "mm",
    "the", "a", "an", "i", "you", "it", "just", "actually", "anyway", "because", "if",
}
_END_ANYWHERE = re.compile(
    r"\b(?:stop listening|go to sleep|that'?s all|that will be all|that'?ll be all|"
    r"no,? thank you|no thanks|never ?mind|good ?bye|bye bye|i'?m done|we'?re done|"
    r"nothing else|that'?s it|leave me alone|you can go|dismissed)\b",
    re.I,
)
_ACK = (
    r"(?:m+-?\s?h+m+|m+h+m*|uh-?\s?huh|uh+|um+|hmm+|mm+|ah+|aha|oh+|ok(?:ay)?|yeah|yep|yes|right|sure|"
    r"alright|all right|i see|got it|cool|nice|nice one|great|good|perfect|wow|interesting|exactly|"
    r"indeed|true|go on|carry on|of course|makes sense|fair enough)"
)
_BACKCHANNEL = re.compile(rf"^(?:{_ACK}[\s,.!?]*)+$", re.I)


def _name_pattern(wake_phrase: str | None = None) -> str:
    phrase = (wake_phrase or os.environ.get("ZUMIBOT_WAKE_PHRASE") or "Hey Jarvis").strip().lower()
    # Strip leading call words like "hey " / "ok " to isolate the assistant name.
    core = re.sub(rf"^(?:{_CALL})\s+", "", phrase, flags=re.I).strip() or phrase
    tokens = set(_KNOWN_VARIANTS.get(core, [core]))
    tokens.add(core)
    escaped = sorted((re.escape(t) for t in tokens if t), key=len, reverse=True)
    return "(?:" + "|".join(escaped) + ")"


def _compile_patterns(wake_phrase: str | None = None) -> tuple[re.Pattern[str], re.Pattern[str], re.Pattern[str], re.Pattern[str], re.Pattern[str], re.Pattern[str]]:
    name = _name_pattern(wake_phrase)
    name_re = re.compile(rf"\b{name}(?:'s)?\b", re.I)
    part = rf"(?:\b{_CALL}\b[\s,.!?]*)*\b{name}(?:'s)?\b[\s,.!?]*(?:\b{_CALL}\b[\s,.!?]*)*"
    lead = re.compile(rf"^\s*{part}", re.I)
    trail = re.compile(
        rf"(?<!\bfrom )(?<!\babout )(?<!\bcalled )(?<!\bnamed )(?<!\")[\s,]+{part}\s*$",
        re.I,
    )
    mid = re.compile(rf",\s*{part}(?=,|\band\b)", re.I)
    full = re.compile(rf"^\s*{part}\s*$", re.I)
    end_re = re.compile(
        rf"^(?:ok(?:ay)?[, ]+)?(?:that'?s all|that will be all|that'?ll be all|thanks?|thank you|"
        rf"thanks?,? that'?s all|thank you,? that'?s all|go to sleep|goodbye|bye|good night|"
        rf"never ?mind|nothing|no thanks?|no,? that'?s all|i'?m done|we'?re done)"
        rf"(?:[, ]+{name})?[.!]*$",
        re.I,
    )
    return name_re, lead, trail, mid, full, end_re


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def addressed(text: str, wake_phrase: str | None = None) -> str | None:
    """If the text addresses the assistant, return what remains once the call is removed.

    Returns "" for a bare call ("Hey Jarvis"), the remaining command otherwise, or None
    if the assistant was not addressed.
    """
    name_re, lead, trail, mid, full, _ = _compile_patterns(wake_phrase)
    if not name_re.search(text):
        return None
    if full.match(text):
        return ""
    rest = lead.sub("", text)
    rest = trail.sub("", rest)
    rest = mid.sub(" ", rest)
    rest = re.sub(r"\s+", " ", rest).strip(" ,.!?;:-")
    return rest if re.search(r"\w{2,}", rest) else ""


def is_stop(text: str) -> bool:
    return bool(_STOP.match(text.strip()))


def is_end(text: str, wake_phrase: str | None = None) -> bool:
    t = text.strip()
    _, _, _, _, _, end_re = _compile_patterns(wake_phrase)
    if end_re.match(t):
        return True
    words = _words(t)
    if len(words) <= 8 and _END_ANYWHERE.search(t):
        return True
    return len(words) <= 3 and bool(re.match(r"^(?:ok(?:ay)?[, ]+)?(?:thanks|thank you)\b", t, re.I))


def is_reset(text: str) -> bool:
    return bool(_RESET.match(text.strip()))


def is_noise(text: str) -> bool:
    t = text.strip()
    return not t or bool(_NOISE.match(t)) or bool(_HALLUCINATION.match(t))


def is_fragment(text: str) -> bool:
    """Too little to be a request when nobody said the wake word: a backchannel
    ("yeah, yeah"), only filler words ("and", "so um"), or one word that isn't a question."""
    t = text.strip()
    if is_noise(t) or is_backchannel(t):
        return True
    words = _words(t)
    if all(w in _FILLER for w in words):
        return True
    return len(words) == 1 and not t.endswith("?")


def is_backchannel(text: str) -> bool:
    t = text.strip()
    return not t or bool(_BACKCHANNEL.match(t))


def is_echo(heard: str, said: list[str], wake_phrase: str | None = None) -> bool:
    words = _words(heard)
    if not words or not said or addressed(heard, wake_phrase) is not None or is_stop(heard):
        return False
    spoken = set(_words(" ".join(said)))
    stems = {w[:3] for w in spoken if len(w) >= 3}

    def hit(w: str) -> bool:
        # "can't" for a spoken "can": the recognizer often bends the echo slightly.
        return w in spoken or (len(w) >= 3 and w[:3] in stems)

    hits = sum(hit(w) for w in words)
    return hits / len(words) >= 0.6
