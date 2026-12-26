# My computer on Wayland: design

Status: approach A approved on 2026-12-26. Nothing is built yet. The spike ran on 2026-12-26: see [Spike results](#spike-results). How it works today (X11 only): `docs/architecture/my-computer.md`.

## Intent

An agent with computer use should be able to work on the user's own screen when they are signed in to a Wayland session, as it already can on X11. Today those tools disappear on Wayland, and Wayland is the session GNOME starts by default. Signing in with "Ubuntu on Xorg" works on Ubuntu 24.04, but newer GNOME releases drop the X11 session, so that way out is temporary.

**The rule that must survive:** the agent's keys go to the window the agent chose, or nowhere. Every choice below serves it.

## Goals

- On GNOME 45 to 49 on Wayland, the same `my_computer_*` tools, approval cards and one-agent-at-a-time lock as on X11.
- One system permission dialog the first time, then none unless the user takes the permission back.
- When something is missing, the agent and the user get the reason and the fix.
- X11 behaviour does not change.

## Non-goals for this version

- KDE, Sway, Hyprland and other desktops.
- GNOME 50 and newer (see "The GNOME 50 problem").
- More than one monitor: the agent sees and controls the one the user shares.
- Working in a covered window, or while the screen is locked.
- Installing the GNOME helper without asking.

## What would make this a failure

- Text typed into a window the user was using.
- A permission dialog on every turn or every app start.
- The desktop session crashing because of the helper.

## What was checked

On the user's PC (Ubuntu 24.04, GNOME Shell 46, one monitor at scale 1, US and Arabic layouts), read-only, before the spike:

| Fact | Source |
|---|---|
| The RemoteDesktop portal (version 2) and the ScreenCast portal (version 5) run and offer keyboard and pointer | D-Bus |
| `python3-gi`, `libxkbcommon` and the GNOME portal backend are already installed | dpkg, import test |
| cua-driver 0.38.0 has a Wayland mode, off unless `CUA_DRIVER_RS_ENABLE_WAYLAND=1`. On GNOME it needs its Shell extension `winrects@cua`, which was not installed at that point | cua docs, binary, extension list |
| The extension lists windows with position, stacking and focus, activates a window and reports whether it got focus, captures the screen, and draws its own cursor | its `extension.js` |
| The extension does not check who calls it | its `extension.js` |
| It supports GNOME 45 to 49 and refuses 50, after reports of session crashes | its README |
| cua's own Wayland clicks refuse held modifier keys, and its tool text says left button only | binary messages |
| Mutter 46.2 types a character only when the **active** layout has it; otherwise it logs a warning and does nothing. The caller gets no error | `meta-virtual-input-device-native.c` |
| Restore tokens work once; each start returns the next one | portal docs |
| Absolute pointer moves need a ScreenCast stream in the same session | portal docs |
| Electron windows cannot place themselves on a Wayland screen, so today's drawn cursor cannot work in the app's own process. The installed app runs as a native Wayland client | Electron blog, process arguments |

## Approaches considered

| Approach | For | Against |
|---|---|---|
| **A. cua's GNOME helper for looking and focus, ZumiBot's own portal helper for input (recommended)** | Keeps the focus rule; consent goes through GNOME's own dialog; reuses the current adapter shape; no extension of ours to maintain | An extension to install and one sign-out; tied to the GNOME versions cua supports |
| B. Portal only | Nothing to install; could reach GNOME 50 and KDE | The portal lists no windows and does not say which has focus, so the focus rule cannot be proven |
| C. ZumiBot's own GNOME extension | Full parity: puts the pointer back, a Stop button on the cursor | Code inside the user's desktop shell that we must fix for every GNOME release; cua still needs its own helper for element positions |
| D. cua for everything, including input | Least code | No held modifiers, probably left click only; separate consent handling we do not control |
| E. Keep telling users to choose Xorg | Free, and works today on 24.04 | Ends as distributions drop the X11 session |

## Design

### Pieces

`hostMissing` stops treating Wayland as missing and picks a backend, `x11` or `gnome-wayland`. The manager, lock, IPC, tools, cards and stamps stay shared. Only two things differ on Wayland:

1. **Looking and windows:** the same `cua-driver mcp --direct --no-overlay`, plus `CUA_DRIVER_RS_ENABLE_WAYLAND=1` and the session's Wayland variables, for the host surface only. The agent's private desktop must never receive them.
2. **Hands:** a new `portalPointer.ts` beside `hostPointer.ts`. It speaks the same JSON lines and returns the same codes, so `hostPlan` stays as it is. Its Python helper uses `/usr/bin/python3` with `gi`, because a Python from pyenv or conda usually lacks it.

### Session

The session type is read when a turn is planned, from `systemctl --user show-environment`, not once at server start: a local server can outlive a sign-out, and the next sign-in may be the other session type.

### Input

The helper opens one RemoteDesktop session with keyboard and pointer, plus one monitor from ScreenCast, and sends the portal's `Notify*` calls. libei is not needed: action rates are low, and those calls cannot be mixed with it in one session.

- **Pointer:** absolute moves in the stream's logical coordinates. The helper maps screenshot pixels to them and refuses a point outside the shared monitor.
- **Buttons:** left, middle and right, double click, drag, scroll and held modifiers.
- **Keys:** before each `type` or `key`, activate the agent's window through the helper extension and confirm it has focus, else `focus_lost`. Then check again before **every** character and stop at the first loss. A check costs about 0.5 ms. In the spike at most 1 character reached the other window, against 19 when checking every 20 characters. X11 checks only once per action.
- **Release:** every held key and button is released when an action ends, fails or is cancelled.

### Typing in two layouts

With Arabic active, Mutter silently drops English letters. So the helper:

1. reads the user's layouts from GNOME's `input-sources` and works out with `libxkbcommon` which one has each character;
2. types directly when the active layout has them all;
3. otherwise switches layout, confirms the switch, types, and switches back, also after a failure;
4. returns `untypable` before typing anything when no layout has a character, such as an emoji.

The switch is GNOME's own shortcut (`switch-input-source`, Super+Space by default), confirmed through `mru-sources`. It must be read from settings, since the user can change it. The spike switched 20 of 20 times, each confirmed within 60 ms. The clipboard is not used, because pasting would replace what the user copied.

### Permission

- The first input action opens GNOME's dialog; looking never does. The wait for the user is separate from the 30-second command limit and lasts up to 2 minutes. In the dialog, the user picks the monitor, allows control and can let GNOME remember it. The chat shows "Waiting for you to allow control of your screen".
- The next restore token replaces the old one after each start, in `<data>/host-desktops/portal.json`, mode 0600. It is never logged, synced or backed up. Sync already skips that folder; the backup's own skip list (`backupScope.ts`) names only `desktops`, so check it and add `host-desktops`.
- One session serves all agents, since the lock already lets only one act. It closes when idle, so GNOME's sharing indicator does not stay on all day.
- Refused or cancelled returns `permission_denied`, and the agent must not ask again in that turn. Stopping the share from GNOME's top bar ends the session and the agent's action, deletes the saved permission, and counts as a refusal for the rest of the turn (the hand test showed that the saved permission otherwise brought the share back without a dialog).
- ZumiBot's card for every action stays. GNOME's permission does not replace it.

### What the user sees

**The cursor must look and behave exactly as on X11**: the same arrow, colour, name, Stop link, sparks and finish check. The user asked for this on 2026-12-26. The extension's own cursor is hard-coded and cannot be restyled beyond its colour, so ZumiBot does not use it.

- The shell keeps `agentCursor.ts` unchanged and, in a Wayland session, runs it in a small second process of the same app with `--ozone-platform=x11`. Its windows go through XWayland, where GNOME lets them place themselves and keeps them on top.
- The spike ran that unchanged code this way. Against the same code on a plain X server, the arrow, sparks, name tag, Stop link and finish check matched. A click at the tip reached the window below, Stop worked, and the user's focus did not move.
- Without XWayland, no cursor is drawn and actions still work.
- **The user's own pointer moves with the agent and stays where the last action ended, and it stays visible at the arrow's tip.** The portal can neither read the old position nor hide the pointer. This is the remaining visible difference from X11.

### Setup

Agent Studio's computer use section gets a "My computer" line: ready, or what is missing and the fix. For a missing extension it shows cua's own `install.sh` command to copy, and says to sign out and in once. ZumiBot never runs it.

Before installing, the user must be told this: **the extension lets any program running as you take screenshots and switch windows without asking**. X11 allows the same today, but Wayland normally prevents it.

### Errors

| Case | Result |
|---|---|
| Extension missing or not active | The host surface is unavailable, with the reason and fix |
| GNOME version outside 45 to 49 | The same, naming the version |
| Permission refused | `permission_denied` |
| Share stopped by the user | The action fails; the next one asks again |
| Focus cannot be confirmed | `focus_lost`; nothing more is typed |
| Screen locked | Refused before any look or input. ZumiBot checks this itself, because the extension's full-screen capture does not |

## The GNOME 50 problem

cua refuses GNOME 50 for now, and that is what newer Ubuntu releases ship. This design therefore covers Ubuntu 24.04 well but not those. Choices for later, not now: wait for cua to lift the block, build approach C, or offer approach B with pointer actions only and no typing.

## Spike results

A throwaway test on the user's PC, 2026-12-26. Input went only to test windows that logged what they received. The scripts are not in the repo.

| Question | Result |
|---|---|
| 1. Does cua's `get_desktop_state` work without a dialog of its own? | **Yes.** No dialog, about 0.2 s. `get_window_state` took 0.06 s |
| 2. Do clicks land in GTK, Chrome and an XWayland app? | **Yes.** 15 of 15 left clicks, exact to the pixel |
| 3. Does the token survive a restart and a reboot? | **Restart: yes**, a new process started in 0.02 s with no dialog. **Reboot: not tested** |
| 4. Can the layout be switched and confirmed both ways? | **Yes.** 20 of 20, with correct text in both. Arabic also arrived correctly in Chrome and XWayland. Without the switch, Arabic, accented letters and emoji vanished with no error, as expected |
| 5. Do activation and the focus check hold? | **Yes.** 20 of 20 focus thefts stopped the typing; see Input for the leak. Focus was taken by a script calling `Activate`, not by a real click |
| 6. Is the shell stable, and is the cursor out of screenshots? | **Yes over one hour:** 1,751 captures, no errors, slowest 0.71 s, the same shell process throughout, no extension errors in the journal. Shell memory rose from 480 to 678 MB in the first 30 minutes, then stayed at 652–662 MB. The extension's cursor is out of window captures, and out of full-screen ones when hidden first; ZumiBot no longer uses that cursor |

In two early typing runs ZumiBot's own window took focus and the guard stopped the typing. Eight later runs did not show it again, and the cause was not found; the user may have clicked it.

Not tried: right and middle click, drag, scroll, held modifiers, several monitors, display scaling, and the lock screen.

**Stop if** question 1, 2 or 5 fails: the focus rule or basic use would be broken, and approach C is the next candidate. If only 4 fails, ship typing for the active layout and return `untypable` for the rest.

## Testing

- Unit: backend choice by session and GNOME version, coordinate mapping, layout planning, token replacement, and codes from a fake helper.
- The child environment: Wayland variables reach the host cua-driver and never the private desktop.
- The existing X11 tests pass unchanged.
- By hand on GNOME 46: the spike list again on the built version, then once in an Xorg session.

## Order of work

1. Spike: done, except the reboot check.
2. Backend choice, reasons and the Agent Studio line.
3. Portal helper: permission, pointer, buttons.
4. Keys: focus check and layouts.
5. Cursor process, docs and the hand test.

## Decided

On 2026-12-26 the user chose to build this after reading its limits: what the extension lets other programs do, the user's own pointer moving and staying, and GNOME 45 to 49 only. They asked for the agent's name on the cursor, and for the cursor to look exactly as on X11.

Everything else here is a proposal by the author, and can be changed in review.

Why it stopped working on the user's PC: a new kernel arrived without its NVIDIA module, so GDM started Wayland instead of Xorg. X11 therefore stays a supported path, and both backends must keep working on the same machine.

## Hand test (2026-12-26)

Run on the user's own screen (GNOME Wayland, 1920x1080, 100%) through the built app with its own data folder and a scripted agent.

- **Worked:** clicks within half a pixel (left, right, middle, double), drag, scroll, shortcuts with either layout active, and English, Arabic and mixed text in GTK, XWayland and Chrome windows. Emoji was refused before anything was typed. The permission survived an app restart. The user's own click stopped the typing with no stray character; a script taking the focus stopped it 12 of 12 times with at most one. Stop on the cursor's label ended the turn.
- **Fixed:** a held Ctrl, Shift or Alt reached the window after the click, so the helper now waits 40 ms before the button.
- **Fixed:** after the user ended the share, the saved permission brought it back without a dialog. It is now deleted, and the turn stays refused.
- **Unexplained:** one click right after the first approval was reported as done but never reached the window. It did not happen again in 12 repeats of the same click or in the later ones.
- **Not tested:** scaling other than 100% (see below), several monitors, and a reboot.

## Scaling test (2026-12-26)

Run in a separate headless GNOME 46 with a virtual 1920x1080 monitor, its own buses, settings and home, so the user's screen was not touched. Same built app and scripted agent.

- **Fixed:** at 125% every click landed 1.25 times too close to the top left corner, and was reported as done.
- **Fixed:** positions in the right and bottom fifth of a 125% screen were refused by the portal (half of the screen at 200%).
- **Fixed:** when the scaled screen is at most 1024 wide, the agent got a picture in physical pixels that did not match its coordinates.
- **Fixed:** zoom showed a smaller part of the window than asked for.
- **Fixed:** changing the scale while the agent worked made clicks land in the wrong place, or at the previous point.
- **Fixed, the likely cause of the unexplained lost click above:** the name label glides ahead of the arrow on moves down and to the right, and could take the click. With a cursor process slowed on purpose, 2 of 14 such clicks were lost before the fix and 0 of 28 after; moves up and to the left never lost one.
- **After the fixes:** at 100, 125, 150 and 200%, clicks within a pixel, drag, scroll and typing in GTK and XWayland windows. At 125% and 200% also the screen's far corners, zoom and element clicks.
- **Not tested:** a real scaled display, Chrome at these scales, and several monitors with different scales.
