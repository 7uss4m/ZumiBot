# My computer: computer use on the user's own screen

## Problem

An agent with computer use always got its own private Xvnc desktop. When the user asked for something "on my computer", the agent worked in that desktop, not on the user's screen. The user wants the agent to act on their real desktop with a visible second mouse that shows the agent's name and color.

## Decisions (agreed 2026-12-16)

- **Local mode only.** The server must run inside the user's X11 session. A VPS agent can't reach the user's screen.
- **Both tool sets.** An agent with `computerUse: true` keeps `zumibot_desktop` (its own desktop) and also gets `zumibot_computer` (`my_computer_*`). It picks from the user's words.
- **A second real pointer.** X11 MPX gives the agent a master pointer and keyboard pair of its own. The user's pointer, keyboard and focus are never used.
- **A card for every action,** as on the own desktop, plus a Stop on the name tag.

## Findings from the spikes

- With `scope: desktop`, cua-driver moves the user's real pointer through XTest.
- cua-driver's background (XSendEvent) clicks are refused on GTK windows (`background_unavailable`). Foreground delivery would take the user's pointer.
- XTest device events on an MPX master's own XTEST slaves work in GTK4 (zenity): clicks, typing with Shift and Enter. The user's pointer stays where it was. `XISetFocus` on the agent keyboard sends keys to its window without changing the user's focus.
- `get_desktop_state {max_image_dimension: 1280}` returns a 1280×720 image (`frame_scale` 1.5) and doesn't stick to later calls. `list_windows` bounds stay in screen pixels.
- cua-driver's overlay cursor can't show a name or a color, so the shell draws the tag and cua-driver runs with `--no-overlay`.

## Design

See `docs/architecture/computer-use.md`, "My computer". In short:

- A second `createDesktopApplication({surface: 'host'})` uses the host adapter: `cua-driver mcp --direct` for looking, and a ctypes Python helper for the MPX pointer and its input.
- `hostPlan` scales coordinates from the screenshot frame to the screen and aims each input at the top window under the point. It sends every input to the helper, never to cua-driver.
- `combineDesktopTurns` joins both surfaces into the one turn the chat service already handles.
- The manager reports `onCursor`, which becomes the `desktops:cursor` event. The main page relays it to the shell. The shell's `agentCursor.ts` draws a focus-free name tag with a Stop link.

## Limits

- X11 only. A Wayland session counts as unavailable.
- Typing covers only characters the current keymap can produce. Other text is refused before anything is typed.
- Points are limited to 1920×1080 screenshot pixels by the shared parser. The 1280 px screenshot always stays inside that.
- Mutter may still raise a window the agent clicks, as for any pointer.

## Revision after the first real try (same day)

The user tried it and reported three problems: the pointer flickered, it looked exactly like their own, and their keyboard stopped working while the agent's pointer existed. That last one held until the app was closed. Live tests on their GNOME X11 session found the causes:

- **Keyboard.** When the agent's MPX pointer clicked, Mutter moved the user's core keyboard focus to no window.
- **Flicker.** With a second master pointer, X draws both cursors in software.
- **Stuck pointer.** The pair was removed only when the desktop idled out (15 min).
- **Keeping MPX for one action at a time** fixed the focus, but GTK then lost the agent's keys about half the time. It also crashed (SIGSEGV) when the agent's keyboard was removed.

The user chose to **borrow the real pointer** instead:

- XTest core events, with the cursor hidden (XFixes) during each action and the pointer put back afterwards.
- The app draws the agent's cursor: an arrow in the agent's color that clicks pass through, with its name and Stop beside it like a tooltip.
- Keys go only to the agent's own last window. It is activated again if the user moved away, or the keys are refused.
- Text types in the active layout. Characters that layout lacks are typed on a spare keycode, because Mutter ignores outside group locks.

They also asked that **only one agent use the screen at a time**: `ScreenLock`, held from a turn's first input until release, turn end or stop.
