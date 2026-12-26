# Live voice (Jarvis)

The Python voice engine in `voice-engine/` (started by `core/liveVoice/liveVoiceService.ts`) listens on the mic, transcribes, sends each turn to the `voice-assistant` chat over the control socket, and speaks the reply. The packaged app runs the copy in `zumi-bot-desktop/dist/linux-unpacked/resources/voice-engine/`; a source change needs copying there (or a rebuild) and a Jarvis voice restart.

## What becomes a turn (`voice_link.py`, listen loop)

In wake mode (`defaultMode: wake`) Jarvis is in standby until the wake word (openWakeWord, or "Jarvis, ..." seen by the fast recognizer in the first 4 s). That opens a conversation window (`conversationWindow`, 60 s), re-armed after every reply that is not `[ignore]`. Inside it, speech without the name is still sent, prefixed `[heard without the wake word]`, and the brain answers `[ignore]` when it is not meant for it (`buildVoiceAgentMarkdown`).

Before anything reaches the brain or interrupts a reply, the engine drops:

- **Noise** (`spotter.is_noise`): a lone "you", "uh", "yeah", "okay", and what Whisper-style recognizers invent in silence ("Thanks for watching", "Subtitles by ...", "you you").
- **Echo of Jarvis's own voice** (`spotter.is_echo`): only when the utterance began while Jarvis was speaking or within 0.5 s of it stopping (`Voice.last_heard()`), and at least 60% of its words were said in the last 20 s (a word also matches on its first 3 letters, since echo comes back bent: "I can" heard as "I can't"). The time check keeps a real reply that reuses Jarvis's words.
- **Fragments** (`spotter.is_fragment`): backchannels ("yeah, yeah", "mm-hmm"), filler-only speech ("And.", "so um") and single words that are not a question. They are dropped when unaddressed in wake mode, and in any mode while Jarvis is speaking or a turn runs, so they cannot cut a reply off. Stop phrases and anything with the name still pass.

Each drop logs `dropped <echo|fragment>, not a turn: '<text>'`.

`Voice.recently_said()` (`engine/voice.py`) is what the echo checks compare against: sentences still queued or playing, plus those last heard within the window. A sentence's time is re-stamped as its audio plays and when the reply ends or is stopped, because a long reply queues all its sentences seconds before the later ones are heard.

The barge-in check while speaking (`seg.started and tts.speaking`) uses the same echo and backchannel tests on a 0.4 s partial before interrupting.


## Text to speech (Kokoro worker)

`engine/voice.py` starts `engine/tts_worker.py` as a child (`nice -n 10`, `taskset` on `tts_cpus`, the venv's Python) and talks to it in JSON lines; `ttsBackend` (`JARVIS_TTS_BACKEND`) picks Kokoro on ONNX or on PyTorch. Its memory:

- **CPU-only torch without an NVIDIA GPU.** PyPI's Linux torch wheel is the CUDA build: ~4 GB of `nvidia-*`/`triton` packages on disk and ~300-400 MB of CUDA library pages resident in the worker, used by nothing on a CPU-only machine. `setup_local.py` (`ensure_torch_tts`, `torch_plan`) installs torch from `https://download.pytorch.org/whl/cpu` when `has_nvidia_gpu()` finds none (`/proc/driver/nvidia/gpus`, `/dev/nvidia0`, `nvidia-smi`), swaps an installed CUDA build for the same version's `+cpu` wheel and uninstalls the CUDA packages it pulled in. With a GPU it installs PyPI's wheel and leaves an installed torch alone. It runs with `--torch`, with `JARVIS_TTS_BACKEND=torch` (Settings' install passes `ttsBackend`), or when the venv already has torch. Same speed: the CPU kernels (MKL, oneDNN, OpenMP) are the same build.
- **`MALLOC_ARENA_MAX=2`** (`worker_env` in `voice.py`): glibc gives each allocating thread its own malloc arena and torch's threads keep freed memory there. A value already in the environment wins.

Measured on 2026-12-18 (i7-13620H, 4 threads on CPUs 4-11, torch 2.15.0): the CPU build cut resident file pages from ~390 MB to ~70 MB, startup from 13-24 s to 8-17 s and the venv from 6.0 GB to 1.7 GB, with synthesis no slower (paired runs: 2.1-2.2 s against 2.3-2.9 s per sentence). Private (anonymous plus swapped) memory stayed ~1.5 GB with either build; the arena cap took ~50 MB off it after 100 sentences at no latency cost. Back to CUDA: `uv pip install --python ~/.local/share/zumibot/jarvis-venv/bin/python torch==2.15.0 --reinstall-package torch`.

Tests: `voice-engine/tests/` (`~/.local/share/zumibot/jarvis-venv/bin/python -m unittest discover -s voice-engine/tests`).

## The brain's effort (`brainEffort`)

Settings > Voice > **Brain effort** sets the `--effort` of the voice chat's turns (`brainEffort` in `live-voice-settings.json`, default `medium`; a missing or unknown value loads as `medium`). It shows only for brain engines with effort (Claude, Antigravity: `voiceEffortOptions` in `state/runPickers.ts`). `ChatService.turnEffort` applies it to a `voice-assistant` chat that has no effort of its own (`ChatServiceDeps.voiceEffort`, wired from `liveVoice.getSettings()` in `app.ts`), and only when the engine takes that level; an effort picked in the voice chat itself wins, though picking Medium there stores none and so falls back to the setting. It takes effect on the next turn, with no voice restart. Lower effort means less thinking before the first spoken word. Side questions on the voice chat still use the chat's own effort (`wiring/side.ts`).

## Memory recall and turn timings

Before a turn is sent, `MemoryRecall.fetch` (`engine/recall.py`, on when `memoryRecall` is set) looks up facts for it, and the turn waits for them. So the lookup is bounded: its searches (mem0: the agent's own and the shared memories) run at once, and whatever has not answered within the budget (`ZUMIBOT_MEMORY_BUDGET`, default 0.8 s) is dropped. Utterances under 3 words (`MIN_WORDS`, "thank you") skip it. After 3 turns in a row where every search failed (`MAX_FAILURES`), lookups are skipped for 5 minutes (`BACKOFF_S`) with one warning in the log, so a wrong or unreachable `memoryUrl` does not cost every turn the full budget. mem0 behind Cloudflare Access also needs `ZUMIBOT_MEMORY_CF_CLIENT_ID`/`_SECRET` (inherited from the server's environment, sent as `CF-Access-Client-*` like `mem0AuthHeaders` in `semanticRecall.ts`); without them every path answers with the login page. The server's own per-turn recall skips the voice chat (`chatService.ts`, `isVoiceAssistant`), so this lookup is the voice chat's only one. Measured on 2026-12-19 against `mem0.markony.me`: one search takes ~0.7-0.8 s on a reused connection plus ~0.3 s to connect; the old sequential lookup took 1.5-4.4 s per turn and, lacking the Cloudflare headers, never returned a fact.

Each turn's line in the day's voice log (`conversations timings`) counts from the end of the user's speech: `first reply` (first audio), `full reply`, then `speech recognition`, `first text` (recognition plus Claude's wait for its first word) and the steps it leaves out: `end of turn` (the silence waited before the turn ended, `turn_silence`/`turn_wait`), `memory` (the lookup above) and `voice` (first text to first audio: chunking plus synthesis of the first piece). A step not measured is left out; `timings` averages each step over the lines that have it.
