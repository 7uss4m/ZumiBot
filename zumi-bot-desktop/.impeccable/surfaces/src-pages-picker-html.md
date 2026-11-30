---
version: 1
slug: "src-pages-picker-html"
primary_target: "src/pages/picker.html"
related_targets: ["src/pages/rail.html","src/pages/sync.html","src/pages/error.html","src/pages/screen-picker.html"]
---

# Surface brief: desktop shell windows

## Scope and mode
The Electron shell's own pages in `zumi-bot-desktop/src/pages`: the server picker / connect screen (`picker.html`), the server rail (`rail.html`), the Sync window (`sync.html`), the connection error page (`error.html`) and the screen-share picker (`screen-picker.html`). The app UI itself is served by the server and is out of scope here. Mode: **Operate**.

## Audience and job
- Both audiences meet these windows at the edges of the app: first launch (choose Local or a server), switching servers, a server that cannot be reached, syncing, picking a screen to share.
Job: get connected and back to their agents quickly, and understand what went wrong when something fails.

## Primary task
- Pick or add a server and connect; recover from a connection error; choose a screen or window to share.

## Constraints
- Must feel like the same product as the app: same tokens, the Z mark, both themes, WCAG AA.
- Pages are plain HTML, CSS and JS with a preload bridge; no framework.
- Plain short copy; never show secrets (passwords, tokens) in errors or URLs.

## Unresolved
- None recorded.
