# Wake word: "Hey Zumi" on the desktop app

Date: 2026-11-28. Status: design, awaiting approval. Approach 1 and the live-test-first order were picked by the user.

## Intent

Say "Hey Zumi, ask Work Assistant to set a meeting with Obada tomorrow after 3pm" at the desk, hands busy, in one
breath, and get the same result as pressing the voice shortcut (`Ctrl+Alt+Space`) and then speaking: the request is
transcribed, routed to an agent, sent to a new chat, and that chat opens in the island popup. The wake word is detected
on the PC itself; no audio leaves the PC until the wake word has been heard locally.

Today the desk path is shortcut-only ([Voice requests](../../architecture/voice-conversations.md), "Not built: ... a
wake word"). This adds a second trigger for that same path.

## Goals

- One breath: no pause or cue needed between "Hey Zumi" and the request. A pause also works (the request may follow
  a few seconds later).
- Detection runs locally in the desktop shell, the same in Local and VPS mode.
- A saved on/off setting, "Live listening", off by default, in Settings › Island and the tray (quick off for meetings).
- A false wake must never send anything to an agent.
- Works on Linux (the main target: Ubuntu 24.04, GNOME 46, X11), and builds for Windows and macOS like the rest of the
  shell.

## Non-goals

- Another wake phrase or a user-chosen one. The phrase is fixed: "Hey Zumi".
- Far-field use (across the room); a spoken or audible reply; a sound cue.
- The phone page (`/voice`) or a browser tab. Desktop shell only.
- A locked screen (stays not built, see Pausing).
- A microphone picker: the default input device only (the user's desk mic is wired or built-in; a Bluetooth headset's
  mic held open all day would keep it in call quality).
- Group rooms, switching agents mid-talk (unchanged from voice requests).

## Anti-goals (a failure even if it technically works)

- A false wake that sends junk to an agent, which then acts on it.
- Audio, transcripts or detections written to disk, logs, URLs or errors.
- Noticeable CPU drain while the desk is quiet.
- The island stealing focus, or a wake word that keeps triggering during a voice request it started.

## Constraints

- The shell never bundles the app UI (it loads pages from the connected server), but it does ship its own static
  `file:` pages (`src/pages/`). The frontend may come from an older VPS server.
- Node has no microphone: capture must happen in a renderer (`getUserMedia`).
- Dependencies pinned to exact versions; every workspace shares one version number.
- Secrets/audio never in logs, URLs or error messages.
- macOS already has the mic entitlement and `NSMicrophoneUsageDescription` (its text should now mention the wake word).

## Approaches (chosen: 1)

1. **The shell records, the island gets a finished clip (chosen).** A hidden shell page holds the mic; a shell process
   runs the keyword spotter on a rolling buffer. On "Hey Zumi" the island popup opens at once on "Listening…", the
   shell keeps recording, cuts the clip with the same end-of-speech rules the island uses, and hands the finished clip
   to the island, which picks up at transcription. One mic, no gap, and the island's own recorder is untouched. Cost:
   the endpointer moves to `shared`, and there are two places that record (shell for wake, island for the shortcut).
2. **The shell streams raw audio, the island records.** Buffered then live PCM goes over a port to the island page,
   which gets a second recorder path. Keeps endpointing in the frontend, but adds a live audio stream between two
   windows and a second recorder for the same result. Not chosen.
3. **Feed the buffered audio into a synthetic mic for the island's current MediaRecorder.** Dropped: MediaRecorder
   records in real time, so ~2 s of buffered audio adds ~2 s of latency to every request.

Engine options considered: **sherpa-onnx keyword spotting** (chosen: Apache-2.0, pinned npm package, pure WebAssembly
so one build runs on Linux/Windows/macOS with no native ABI, open-vocabulary so "Hey Zumi" needs no model training);
openWakeWord (needs a custom training run, model licensing is mixed); Porcupine (needs a Picovoice AccessKey per user,
validated online); Vosk grammar mode (40 MB model, unmaintained browser build). Cloud transcription of every utterance
breaks "detected locally".

## Spike findings (2026-11-28, throwaway, in the session scratchpad)

- Package `sherpa-onnx@2.0.3` (npm, Apache-2.0): Node WebAssembly build, 15.6 MB `.wasm`, includes `createKws`. It
  reads model files by real path (NODERAWFS), and checks `process.type != "renderer"`, so it runs in a utility process.
- Model `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` (Apache-2.0), int8 files: encoder 4.8 MB, decoder
  0.28 MB, joiner 0.16 MB, plus `tokens.txt` (5 KB). 16 kHz mono input.
- Keyword tokens must exist in `tokens.txt` (an unknown token aborts the WASM module with `exit(-1)`). The model hears
  "Zumi" as "ZOOMY": `▁HE Y ▁ Z O OM Y` caught 5 of 6 synthesized "Hey Zumi ..." clips (3 speeds, 1 voice);
  `▁HE Y ▁ Z UM I` and `▁HE Y ▁ Z U M I` caught almost none; `▁HE Y ▁ Z O O M I` caught 2. "Hi Zumi" was caught 1 of 3.
- Zero false fires across 24 look-alike clips: "Hey Sammy / Suzy / Tommy / Jimmy / Siri", "I asked Sumi about the zoom
  meeting", "Hey, could you send me ... the museum", "Miami". Default threshold 0.25, score 1.0; lowering the
  threshold did not raise recall.
- Detection lands about 1.0 s after speech starts (right after "Hey Zumi"). `start_time` in the result was always 0,
  so result timestamps are not usable for cutting the clip.
- CPU: real-time factor 0.045 to 0.08 of one core (1 to 8 keyword lines), decoding continuously.
- Caveat: synthetic speech from one low-quality voice. Real voices, accents and room noise need live tuning.

## Design

### Overview

```
hidden wake page (file:)        wake process (utilityProcess, Node)          main process              island page (server)
getUserMedia, 16 kHz PCM  --->  ring buffer, energy gate, KWS (sherpa)  ---> orchestration:  ------>  VoiceTalkView in
AudioWorklet, no logic   port   on wake: capture + endpointer + WAV     IPC  settings, pause,   IPC   "wake" mode: levels,
                                                                             island, fallback         then clip -> transcribe
```

### 1. The wake page (shell, `src/pages/wake.html` + `wake.js` + a worklet file)

- A hidden `BrowserWindow` (`show: false`, `backgroundThrottling: false`, sandboxed, no node integration) made only
  while Live listening is running (see Running), and destroyed when it stops (turned off, locked, asleep), so the OS mic indicator goes
  off with it.
- Opens the default mic with `echoCancellation`, `noiseSuppression`, `autoGainControl` (same as the talk), into an
  `AudioContext({ sampleRate: 16000 })` and an `AudioWorklet` that posts Float32 blocks (about 100 ms) through a
  `MessagePort` straight to the wake process (`MessageChannelMain`: one port to the page via its preload, one to the
  utility process). The page has no other logic.
- Its preload branch exposes nothing but the port hand-off and a status call (mic refused / device lost), like the other
  `file:` page branches. The permission handler allows audio-only `media` for this one page URL.
- A mic failure is reported to main, which shows it in Settings › Island ("Microphone not available") and retries
  on the next turn-on, not in a loop. The page reopens the mic on `devicechange` when the default input changed (a
  headset plugged in), and the page is rebuilt on resume and unlock anyway.

### 2. The wake process (shell, new electron-vite entry, run with `utilityProcess.fork`)

Pure decisions in a separate module (`wakeEngine.ts`) with a machine like the frontend's: `step(state, event) ->
{state, effects}`, unit-tested; the process file only does I/O (port, sherpa, messages to main).

- **Ring buffer**: the last 3 s of 16 kHz PCM.
- **Energy gate** (keeps a quiet desk near zero CPU): blocks under a low RMS are not decoded. When a block crosses the
  gate, the previous 0.5 s from the ring buffer is fed first, then live blocks; after 2 s under the gate the KWS stream
  is reset and decoding stops. (Values are starting points, tuned live.)
- **Keyword spotter**: `sherpa-onnx` `createKws` with the int8 model, `modelingUnit: 'bpe'`, and keyword lines that all
  carry one label, for example `▁HE Y ▁ Z O OM Y @HEY_ZUMI`, `▁HE Y ▁ Z O O M I @HEY_ZUMI`, `▁HE Y ▁ Z UM I @HEY_ZUMI`.
  Every token is checked against `tokens.txt` at start (a test does too), since an unknown token kills the module.
  Threshold and score start at 0.25 / 1.0, tuned live.
- **On a wake**: KWS stops (no second wake during capture). The clip starts 2.0 s before the detection (covers the wake
  word, which detection follows by about 1 s, plus margin), then live audio. The endpointer runs from the moment of
  detection only, so "Hey Zumi" itself never counts as the request's speech: one breath ends after the usual 1 s of
  quiet once the request has 300 ms of speech; a pause after "Hey Zumi" waits up to 8 s for the request (then
  no-speech); 60 s cap. While capturing, it sends main a level every 50 ms (RMS, for the island's wave).
- **Endpointer**: `frontend/src/state/endpointer.ts` moves to `shared/src/endpointer.ts` unchanged (the frontend
  imports it from there; its tests move too), fed from block RMS with the block's own audio time, not wall time.
- **Clip**: 16-bit PCM WAV, 16 kHz mono (`wav.ts`, pure, tested). 10 s is about 320 KB; the 60 s cap is about 1.9 MB,
  under `VOICE_MAX_BYTES` (8 MB).
- After the clip (or no-speech, or a cancel) the process waits for main to say "listen again" before KWS resumes.
- Never writes audio anywhere; logs only state names and errors without audio or text.
- **Tuning readout**: in an unpackaged dev run with `ZUMIBOT_WAKE_DEBUG=1` only, the process prints gate levels and
  keyword hits with their scores to the console (never audio or text). A packaged build never prints them.

### 3. Main process orchestration (`liveListening.ts`, pure parts in `wakeState.ts`)

- **Setting "Live listening"** (asked for by the user: one on/off the user controls): `liveListening: boolean` in
  `island.json` (default false; lenient parse in `islandPrefs.ts`; saved, so it survives a restart; same on every
  server, like `voiceHotkey`). `IslandSettings` gains `liveListening?: boolean`; `desktop:islandSet` accepts it. The
  Settings switch and the tray checkbox both read and write this one value; there is no separate pause.
- **Running** (page + process exist) when: `liveListening` is on, a server is connected, and the screen is not locked
  or asleep. Otherwise both are torn down.
- **Listening** (KWS active) additionally needs: no voice request running on the island (`IslandHost` `voice` flag)
  and no wake capture in progress. So a wake never fires during a voice request (shortcut or wake), and never on the
  request's own words.
- **On a wake**: `IslandHost.wakeStart()`, a sibling of `voicePress()` that only starts (never stops): sets `voice`,
  makes or shows the island the same way, and sends `island:wake` `{ phase: 'start' }` once the page is ready and has
  said it understands wake clips (below). Levels go as `island:wake` `{ phase: 'level', level }`; then exactly one of
  `{ phase: 'clip', wav: ArrayBuffer }`, `{ phase: 'noSpeech' }`, `{ phase: 'cancel' }`. A page that is still loading
  gets `start` and then the latest state when it is ready (levels in between are dropped; the clip is held until then).
- **Server support, and no fallback** (a wake never reaches an agent without the wake check): the main window's app
  page reports `wakeUsable` through a new optional `IslandSettingsBridge.reportWake?(usable: boolean)`
  (`desktop:wakeUsable`, answered only for the app page's main frame, `fromAppMain`): true when its build handles wake
  clips and voice requests are usable there (`useTalkShown`), re-sent when that changes, reset to false on every main
  page load and server switch. **Running** also needs `wakeUsable`. An older server never reports it, so the wake word
  simply does not run there (the setting stays on in `island.json` and applies again on a newer server). The island
  page is the same server build, so it handles `island:wake`; if it is ready but has not subscribed (`onWake`, which
  sends `island:wakeListen`, reset on every page load) when a wake fires, the capture is cancelled and nothing is sent.
  There is never a fallback to `voicePress()`.
- **Shortcut interplay**: the shortcut pressed during a wake capture cancels it (`cancel`, then the island's existing
  `voice false` path). The shortcut while a wake-started talk runs stops it, as today.
- **Pausing**: `powerMonitor` `lock-screen` / `suspend` tear down; `unlock-screen` / `resume` bring it back. Where the
  OS does not report locking (to be checked on Ubuntu 24.04 GNOME X11), also treat
  `powerMonitor.getSystemIdleState(...) === 'locked'` (polled every few seconds while running) as locked; if neither
  works, no pause on lock, and the doc says so.
- **Tray**: a checkbox item "Live listening", always in the menu, ticked when the setting is on; clicking it flips
  and saves the setting (the quick way to turn it off for a meeting and back on after). An open Settings page shows the
  change (the shell sends the new settings to the app page, or Settings re-reads them on focus).
- A wake process that crashes is restarted at most 3 times in 10 minutes, then it stays down for the session with a
  line in Settings › Island (the setting itself stays on); a crash never touches the voice request in flight.

### 4. The island page (frontend, served by the server)

- `IslandBridge` gains `onWake?(cb: (e: IslandWakeEvent) => void): () => void` (types in `shared/src/island.ts`, the
  preload validates each event: phase string, finite level, `ArrayBuffer` of at most `VOICE_MAX_BYTES`).
- `IslandView` treats `{ phase: 'start' }` like `onVoice(true)`, but mounts `VoiceTalkView` with a `wake` source.
- `useVoiceTalk` / `voiceTalk.ts`: a new start event `{ type: 'start', wake: true }` puts the machine in `listening`
  without asking for the mic (`acquire` gets `mic: false`: wake lock and listeners only); `level()` returns the latest
  shell level; the shell's `clip` becomes the `clip` blob (`audio/wav`) and dispatches `clipDone`; `noSpeech` and
  `cancel` map to the existing `noSpeech` and `stop`. Everything after `clipDone` is unchanged.
- **Wake check (second gate), on the server before any cleanup**: the wake clip is uploaded with a new header
  `X-ZumiBot-Voice-Wake: 1`. The route runs `stripWake` on the *raw* transcript, before the AI rewrite ("Fix mistakes
  with AI" could drop or respell "Hey Zoomy" and make a real request vanish), then cleans only the remainder in the
  clip's usual mode (`full`). `stripWake(text)` (`shared/src/voiceWords.ts`) looks in the first four words for a
  greeting (hey, hi, hay, hei, هاي, هي) followed by a spelling of "Zumi" from an exact list (zumi, zoomy, zoomie, zoomi,
  zumy, zummy, zumie, zuumi, soomi, sumi, and Arabic زومي / زوومي; no edit distance, so "hey zoom" never matches; the
  list grows from what Scribe actually writes), or that name alone as the first word; it returns the text after
  the name (dropping a following comma), or null. Null answers `{ ok: true, text: '', notWake: true }` and skips the
  rewrite. The machine's `heard` gains `notWake`: a false wake ends the talk with a new `NOT_WAKE` ending (no notice).
  Empty after the strip is `NO_SPEECH_NOTICE`. The remaining text goes to `routeUtterance` as today.
- **A failed transcription of the wake clip retries the same clip once** (the hook keeps the wake clip until the talk
  ends); a second failure ends with "Couldn't understand that." The wake path never falls back to listening with the
  island's own mic for the first utterance, since that audio would skip the wake check.
- "What should I ask X?" (the wake was already checked and the agent named) listens with the island's own mic, as today.
- **A wake while the popup shows a chat** takes over like the shortcut, but the island remembers what the popup showed
  (agent and chat; drafts already live in the page). A false wake, no speech, or a cancel puts the popup back on that
  chat instead of closing it; a sent request opens its new chat as today. With no popup before, those endings close at
  once (`talkEndAction`, like "Didn't hear anything").

### 5. Server

- `VOICE_TYPES` gains `'audio/wav': 'wav'` and `VoiceFormat` gains `'wav'` (OpenRouter's transcription endpoint lists
  wav; Scribe takes it). `contentTypeOf` in the frontend passes `audio/wav` through.
- The transcribe route takes `X-ZumiBot-Voice-Wake: 1` and runs the wake check before cleaning (see the island page
  part); the answer gains `notWake?: true`. Without the header nothing changes.

### 6. Settings (`IslandSettings.tsx`)

- Under the voice shortcut: a switch **Live listening**, with "Say “Hey Zumi” to start a voice request." under the
  label, and one more line: "Listens on this computer. Nothing leaves it until you say Hey Zumi." Shown wherever the
  shell supports it (`liveListening` present in `get()`), so it can always be turned off. Where voice requests are not
  usable on this server (`useTalkShown` false) the switch still works and a line says "Voice requests are off on this
  server, so ZumiBot isn't listening." The mic error and crash lines show here too.
- Turning it on starts the page and process; turning it off tears them down (the OS mic indicator goes off).

### 7. Packaging

- `zumi-bot-desktop` gets `sherpa-onnx` (exact version) as a dependency, shipped through `extraResources` (its `.wasm`
  is loaded by `__dirname`, so it is not bundled), and the four model files, fetched at build time by a script with
  pinned URLs (Hugging Face mirror of the model, pinned to a revision) and SHA-256 checks, cached in a gitignored folder,
  copied to `resources/wake/`. The largest tracked file today is 548 KB, so the 4.8 MB encoder is not committed.
- About 21 MB added to the unpacked app (15.6 MB wasm, 5.3 MB model).
- `NSMicrophoneUsageDescription` mentions the wake word.

## Privacy

- Audio stays inside the shell (page, process, main) until a wake is detected; only the clip around a wake goes to the
  island and then to the transcription route, exactly as a shortcut request's clip does. The clip includes up to 2 s of
  pre-roll before the detection (so the server's wake check can hear "Hey Zumi" itself) and runs to the end of the request.
- No audio, transcript, keyword hit or level is written to disk or logs; logs carry state names and error names only.
- The mic is open only while Live listening is on and running; the OS mic indicator shows it.

## Testing

- Unit (vitest, `node` env): `wakeEngine` (gate, wake, capture window, endpointer timing on audio time, resume),
  `wav.ts`, keyword tokens all exist in the shipped `tokens.txt`, `wakeState` (running/listening rules, fallback,
  crash budget), `islandPrefs` `liveListening` parse, permission allow for the wake page only, `stripWake` (English, Arabic,
  misspellings, leading filler, false wakes), the machine's wake start / clip / false-wake paths, the preload's event
  validation where it is pure.
- E2E: extend the desktop e2e (`zumi-bot-desktop/e2e/local.e2e.mjs`) with Chromium's fake mic fed a synthesized
  "Hey Zumi, ask ... " WAV (`--use-file-for-fake-audio-capture`), the fake OpenRouter answering with a transcript that
  starts with "Hey Zumi", and check a chat is created and opened in the island. Plus a fake mic of a look-alike
  sentence that must not open the island.
- **Live test first (go/no-go, decided by the user)**: before the wake page, island, server and packaging work, a
  dev-only listener (the wake process with the tuning readout, fed from the real desk mic) is built and tuned on the
  user's own voice; the user does the speaking. Pass: at least 9 of 10 normal "Hey Zumi"s caught, and at most one false
  wake in an hour of work that includes a meeting. If it misses after tuning (threshold, score, gate, keyword lines),
  stop and go back to the user before building the rest (openWakeWord with a trained model is the likely fallback, a
  separate project).

## Docs

- `docs/architecture/voice-conversations.md`: wake word moves out of "Not built"; the wake mode of the machine.
- `docs/architecture/desktop-shell.md`: a "Wake word" part (page, process, orchestration, pausing, tray, limits).
- `docs/architecture/data.md` / desktop-shell's `island.json` line: `liveListening`.
- User docs: `zumi-bot-docs/src/content/docs/voice/voice-requests.mdx` (a "Say Hey Zumi" section) and
  `desktop/island-and-tray.mdx` (the tray item).

## Calls made without asking (check these)

- No sound cue: the popup opening is the cue at the desk.
- One fixed sensitivity; a setting only if live tuning shows one is needed.
- The setting is named "Live listening" (the user left the name open); the tray checkbox flips the same saved setting.
- Pause while the screen is locked or the machine sleeps.
- The transcript must contain the wake phrase near the start, else the request is dropped silently.
- Model files fetched and checksummed at build time rather than committed.
- No fallback to the shortcut's flow on older servers: the wake word just does not run there.
- The wake check runs on the server before the AI cleanup; a failed transcription retries the same clip once.
- A false wake while the popup shows a chat puts that chat back.
- Mic reopened when the default input device changes.
- Not paused while the main window's composer dictation runs (rare overlap; the shell cannot see it today).

## Left to the builder

- Exact gate level, pre-roll and reset times, KWS threshold/score and final keyword lines, after live tuning.
- Worklet vs `ScriptProcessorNode` if an `AudioWorklet` module will not load from the `file:` page.
- How main relays the port (`MessageChannelMain` wiring) and the utility process's entry naming in electron-vite.
- The exact Hugging Face URLs/revision and the fetch script's place in the build.
- Whether the Linux lock detection needs the idle-state poll (check on Ubuntu 24.04).
