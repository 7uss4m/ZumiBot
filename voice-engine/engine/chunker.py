"""Cuts Claude's streamed reply into pieces the voice can start on straight away.

Kokoro makes audio about three times faster than it plays (on the P-cores), so the
delay before Jarvis starts talking is the time to synthesise the *first* piece; after
that it stays ahead. So the first piece is kept short (the first sentence, or the first
clause of a long one), and later pieces are whole sentences, which sound more natural.

It also strips the control tags SOUL.md asks Claude for ("[ignore]", "[end]"), even
when a tag arrives split across stream deltas."""
import re

TAGS = ("[ignore]", "[end]")
# Words that end with a dot without ending the sentence.
ABBREV = {"mr", "mrs", "ms", "dr", "st", "vs", "etc", "e.g", "i.e", "approx", "jr", "sr", "prof"}
SENTENCE_END = ".!?…"
CLAUSE_END = ",;:—"


class Chunker:
    FIRST_CLAUSE_MIN = 20   # a comma only ends the first piece after this many characters
    FIRST_MAX = 100         # no punctuation by then: cut the first piece at a word
    LATER_MIN = 25          # later sentences shorter than this merge into the next one
    LATER_MAX = 200         # a later sentence longer than this is cut at a clause
    TAG_HOLD = 20           # an unclosed "[" longer than this is just text

    def __init__(self):
        self.buf = ""
        self.started = False    # the first piece has been emitted
        self.ignore = False     # Claude said "[ignore]": nothing more is spoken
        self.end = False        # Claude said "[end]": the user is done

    def feed(self, delta: str) -> "list[str]":
        if self.ignore:
            return []
        self.buf += delta
        self._take_tags()
        if self.ignore:
            self.buf = ""
            return []
        return self._split(final=False)

    def flush(self) -> "list[str]":
        """The reply (or one text block of it) is complete: emit whatever is left."""
        if self.ignore:
            return []
        self._take_tags()
        open_at = self.buf.rfind("[")
        if open_at != -1 and "]" not in self.buf[open_at:] and \
                any(t.startswith(self.buf[open_at:].lower()) for t in TAGS):
            self.buf = self.buf[:open_at]  # a tag cut off mid-way
        out = [] if self.ignore else self._split(final=True)
        self.buf = ""
        self.started = False  # the next block (e.g. after a tool call) starts short again
        return out

    # -- internals ----------------------------------------------------------------
    def _take_tags(self):
        low = self.buf.lower()
        for tag in TAGS:
            while tag in low:
                i = low.index(tag)
                if tag == "[ignore]":
                    self.ignore = True
                else:
                    self.end = True
                self.buf = self.buf[:i] + self.buf[i + len(tag):]
                low = self.buf.lower()

    def _ready_len(self) -> int:
        """How much of the buffer can be cut: everything before an unclosed "[" that
        might still turn into a tag."""
        i = self.buf.rfind("[")
        if i != -1 and "]" not in self.buf[i:] and len(self.buf) - i <= self.TAG_HOLD:
            return i
        return len(self.buf)

    def _boundaries(self, text: str):
        """(index after the punctuation, kind) for each place the text may be cut.
        A boundary needs the following character, so "3." waits to see "3.5"."""
        for i, ch in enumerate(text):
            if ch == "\n":
                yield i, "sentence"
                continue
            if i + 1 >= len(text) or not text[i + 1].isspace():
                continue
            if ch in SENTENCE_END:
                if ch == "." and self._abbrev_before(text, i):
                    continue
                yield i + 1, "sentence"
            elif ch in CLAUSE_END:
                yield i + 1, "clause"

    @staticmethod
    def _abbrev_before(text: str, dot: int) -> bool:
        m = re.search(r"([A-Za-z.]+)$", text[:dot])
        return m is not None and m.group(1).lower() in ABBREV

    def _split(self, final: bool) -> "list[str]":
        out = []
        while True:
            ready = self.buf if final else self.buf[:self._ready_len()]
            cut = self._find_cut(ready)
            if cut is None:
                break
            piece, self.buf = self.buf[:cut].strip(), self.buf[cut:].lstrip()
            if piece:
                out.append(piece)
                self.started = True
        if final and self.buf.strip():
            out.append(self.buf.strip())
            self.started = True
            self.buf = ""
        return out

    def _find_cut(self, text: str) -> "int | None":
        if not text.strip():
            return None
        if not self.started:
            for i, kind in self._boundaries(text):
                if kind == "sentence" or i >= self.FIRST_CLAUSE_MIN:
                    return i
            if len(text) > self.FIRST_MAX:
                space = text.rfind(" ", 0, self.FIRST_MAX)
                return space if space > 0 else None
            return None
        clause = None
        for i, kind in self._boundaries(text):
            if kind == "sentence" and len(text[:i].strip()) >= self.LATER_MIN:
                return i
            if kind == "clause":
                clause = i
            if clause and i > self.LATER_MAX:
                return clause
        return None
