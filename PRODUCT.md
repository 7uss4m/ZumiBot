# Product

<!-- impeccable:product-schema 1 -->

Scope: the whole product. This one file covers the server UI (`zumi-bot-server/frontend`), the desktop shell (`zumi-bot-desktop`), the showcase site (`zumi-bot-site`, zumibot.run), the user docs (`zumi-bot-docs`, docs.zumibot.run) and the pack gallery. Surfaces differ by mode (the app is Operate, the docs are Read, the site is Persuade), not by product truth.

## Platform

web

The desktop app is a thin Electron shell that loads pages from the connected server; it never ships its own UI. Installed on a phone, the same web UI runs as a PWA.

## Users

Two primary audiences, served together:

- **Claude Code power users.** Developers who already use Claude Code every day and run several agents (`~/.claude/agents/*.md`). They self-host: on their own computer (Local mode) or on a server they reach from any browser or their phone. Their job: talk to agents, let agents work together, answer what agents ask for (approvals, questions, plans), and keep long-running and scheduled work moving without sitting in a terminal.
- **Everyday AI users.** People who use AI chat in daily life and work but are not developers and do not live in a terminal. Their job: chat with capable agents, have them do real tasks (files, browser, routines), and stay in control of what the agents do, without learning Claude Code's command line.

Design for both at once: the everyday user must get started and succeed without terminal knowledge, and the power user must never lose depth, speed or control to make that happen.

## Product Purpose

ZumiBot is a free, self-hosted chat app for Claude Code agents, alone or in group rooms where they work together. Every reply is a real `claude` CLI run, so agents keep their tools, skills, MCP servers, plugins and hooks. ZumiBot adds what one terminal session lacks: agents that talk to each other, one place to manage them, and automation around them. Success: the user trusts it as their daily surface for agent work, on desk and phone.

## Positioning

- Runs the real Claude Code for every reply, not an API reimplementation. Whatever works in the user's Claude Code works here.
- Self-hosted: chats, agents and keys stay on a machine the user controls. ZumiBot hosts nothing.
- Agents work together: group rooms with a moderator, agents asking each other mid-reply, dispatched helpers, one shared task board.
- Permissions are never bypassed: every risky step comes back as a card the user answers.

## Operating Context

- Two places, same UI: Local mode (server inside the desktop app; agents stop when the computer is off) and a server (VPS or Mac, behind an HTTPS proxy; agents keep going). Optional sync between them.
- Used at a desk on Linux, Windows or macOS, and from a phone, often away from the machine running the agents, to answer approvals or check progress.
- Many things run at once: several chats, rooms, routines and workflows; the Inbox, unread marks and notifications pull the user back to what waits.
- Sign-in: password plus authenticator code on a server.

## Capabilities and Constraints

- Chats with one agent; group rooms with a moderator, queue and hop cap; Codex agents as room members.
- Approval, question and plan cards; Edit, Resend and Fork; mid-turn messages; `/btw` side questions; Pause and Resume.
- Agent Studio, agent memory, remembered approvals, per-agent servers, plugins, skills and hooks; Zumi Bot, the built-in assistant that sets things up.
- Routines (scheduled prompts), Workflows (visual canvas of steps and triggers), Inbox, Night Shift, Mission Control.
- Projects: files panel and Restore, git worktrees, to-dos and task board, background processes, Run button on shell blocks.
- Voice input and voice requests, computer use and agent browsers (Linux only), screen share, vault for secrets, usage, spend caps, chat export, message search.
- Constraints: server listens on 127.0.0.1 only; never `--dangerously-skip-permissions` or `bypassPermissions`; one owner per server (no multi-user accounts); a dropped connection or stopped server always shows visibly, never as a frozen screen; secrets never appear in logs, URLs or error messages.
- Terminology: "chat", "group room" (or room), "agent", "Zumi Bot" (the assistant; "ZumiBot" is the product), "Local mode", "server", "card", "routine", "workflow", "Inbox".

## Brand Commitments

- Name: ZumiBot (product), Zumi Bot (the built-in assistant).
- Identity: the Zumi Bot mascot and the Z mark (`design/zumibot-icon/`, `zumi-bot-docs/src/assets/zumi-z.svg`, drawn in-app by `BotIcon`) stay the identity.
- Voice: plain, short sentences. No marketing hype, in docs, UI and site alike.
- Free to use, change and share; the license (MIT + Commons Clause) only rules out selling it. Money comes only from sponsoring at zumibot.run/sponsor. No paid tiers.

## Evidence on Hand

- User docs at docs.zumibot.run (`zumi-bot-docs/src/content/docs/`), with real product screenshots in light and dark (`zumi-bot-docs/src/assets/shots/`).
- `CHANGELOG.md` with real release history; signed releases for Linux, Windows and macOS.
- Agent pack gallery (`zumi-bot-gallery/packs/`).
- No customer testimonials, user counts, benchmarks or press exist. Do not invent them.

## Product Principles

1. Claude Code stays the engine. ZumiBot adds a surface around it and never changes or weakens how it runs.
2. The user stays in control: anything risky waits for an answer, and nothing fails silently.
3. Phone is first-class. Every flow, especially answering what waits, works on a small touch screen.
4. One UI everywhere: Local, server, browser, desktop and phone show the same screens.
5. Their machine, their data: nothing is hosted, tracked or sold.
6. Approachable on the surface, deep underneath: plain words and sensible defaults first, power features one step away, never removed.

## Accessibility & Inclusion

- WCAG AA in both themes and every color theme (teal, coral, graphite and the default): text 4.5:1 on every surface it sits on, dots and edges 3:1. Enforced by `palette.test.ts`.
- `prefers-contrast: more` is honored; keyboard navigation and screen-reader names (`aria-label`, `aria-current`, `aria-activedescendant`) are required on custom controls.
