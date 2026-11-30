---
name: ZumiBot
description: A friendly control room for your Claude Code agents, the same on desk and phone.
colors:
  accent-blue: "#2563eb"
  accent-blue-dark: "#2f6bf0"
  accent-text: "#1d4ed8"
  accent-text-dark: "#6ea1ff"
  canvas: "#eef1f6"
  canvas-dark: "#0a0c10"
  pane: "#ffffff"
  pane-dark: "#13161c"
  raised: "#f7f9fc"
  raised-dark: "#191d25"
  hover: "#eef1f7"
  hover-dark: "#21262f"
  selected: "#e3e8f0"
  selected-dark: "#2a303b"
  ink: "#121620"
  ink-dark: "#eef2f8"
  ink-muted: "#5a6478"
  ink-muted-dark: "#9aa3b5"
  hairline: "#e0e5ee"
  hairline-dark: "#262c36"
  selection-wash: "#e5edff"
  selection-wash-dark: "#142446"
  user-bubble: "#ececef"
  user-bubble-dark: "#2a2a2f"
  reply-wash: "#e6edfd"
  reply-wash-dark: "#1a2740"
  error: "#c62828"
  error-dark: "#f07171"
  success: "#1b7c2b"
  success-dark: "#4cb94b"
  warning: "#8f5f00"
  warning-dark: "#ffb700"
  agent-red: "#c4504f"
  agent-blue: "#3f96f2"
  agent-green: "#54ab38"
  agent-yellow: "#f2bb3a"
  agent-purple: "#8d5ade"
  agent-orange: "#de8440"
  agent-pink: "#dd5299"
  agent-cyan: "#2ca5b0"
  accent-teal: "#0f766e"
  accent-coral: "#c2410c"
  accent-graphite: "#18181b"
typography:
  display:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI Variable Text', 'Segoe UI', 'Ubuntu Sans', system-ui, 'Noto Sans', sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: "34px"
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: "28px"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "15.5px"
    fontWeight: 650
    letterSpacing: "-0.015em"
  body-reply:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "25px"
  body:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "22px"
    fontFeature: "'cv11', 'ss03'"
  label:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "12.5px"
    fontWeight: 500
  overline:
    fontFamily: "Inter, 'SF Pro Text', -apple-system, 'Segoe UI', system-ui, 'Noto Sans', sans-serif"
    fontSize: "11.5px"
    fontWeight: 600
    letterSpacing: "0.04em"
  mono:
    fontFamily: "'JetBrains Mono', 'SF Mono', ui-monospace, 'Ubuntu Sans Mono', 'Cascadia Code', Menlo, Consolas, monospace"
    fontSize: "12.5px"
    lineHeight: "21px"
rounded:
  xs: "6px"
  sm: "8px"
  control: "10px"
  card: "12px"
  row: "14px"
  pane: "16px"
  bubble: "20px"
  composer: "22px"
  pill: "999px"
spacing:
  "2xs": "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  "2xl": "24px"
  "3xl": "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent-blue}"
    textColor: "{colors.pane}"
    rounded: "{rounded.control}"
    padding: "6px 14px"
    typography: "{typography.label}"
  button-primary-disabled:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.control}"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 14px"
  button-secondary-hover:
    backgroundColor: "{colors.hover}"
  button-danger:
    backgroundColor: "{colors.error}"
    textColor: "{colors.pane}"
    rounded: "{rounded.control}"
    padding: "6px 14px"
  field:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "7px 10px"
  picker-chip:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "30px"
    padding: "0 10px"
    typography: "{typography.label}"
  rail-button:
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.card}"
    size: "38px"
  rail-button-current:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.card}"
    size: "38px"
  bubble-user:
    backgroundColor: "{colors.user-bubble}"
    textColor: "{colors.ink}"
    rounded: "{rounded.bubble}"
    padding: "10px 16px"
  bubble-reply:
    backgroundColor: "{colors.reply-wash}"
    textColor: "{colors.ink}"
    rounded: "{rounded.bubble}"
    padding: "12px 16px"
    typography: "{typography.body-reply}"
  approval-card-pending:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.row}"
    padding: "12px 16px"
  tool-card:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "8px 12px 8px 14px"
  composer:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.composer}"
    padding: "12px 10px 10px 20px"
  menu:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "6px"
  modal:
    backgroundColor: "{colors.pane}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pane}"
    padding: "22px 24px"
---

# Design System: ZumiBot

Source of truth: `zumi-bot-server/frontend/src/styles/tokens.css` (every color, both themes, every color theme) and `styles/studio.css` (the "Zumi Studio" layer, imported last, which sets shape, depth and type over the area files). The frontmatter lists the default Blue theme; light values carry the plain name, dark values the `-dark` suffix. In code each pair is one `light-dark()` token. The login page, desktop picker, desktop window background, file viewer and showcase site copy some of these values: change them together.

## Overview

**Creative North Star: "The Friendly Control Room"**

ZumiBot is where a person watches over several agents at once and answers what they ask for. The room is calm so the moments that need the user stand out: a waiting approval card glows in the accent, an unread dot sits on the rail, a failed tool call wears a red edge. Everything else stays soft and quiet. The friendliness comes from the people in the room, not the chrome: the Zumi Bot mascot, each agent's own icon and color, rounded bubbles that tuck a corner toward whoever is speaking, and plain words.

The feel is warm, playful and approachable, on a precise base. Shapes are generously rounded (10 to 22px) and never sharp. The navigation (rail and sidebar) sits on a tinted canvas and the main pane floats over it as a white card, so the work area reads as a sheet lifted off the desk. Agent color is identity, never decoration: it lives on icons, avatar tiles, names and mentions, while the theme's accent owns action and attention. Density is comfortable, not cramped: 14px body, 15px replies at 25px line height, 24px between turns.

The same screens serve a desk and a phone. Below 800px the floating pane goes full-bleed, the rail moves into a drawer and a five-tab bar takes over; nothing is a separate design.

**Key Characteristics:**
- Tinted canvas under the nav, a floating rounded pane over it (16px corners, soft shadow).
- Chat bubbles on both sides, each with one tucked 6px corner pointing at its speaker.
- One accent per color theme (Blue, Teal, Coral, Graphite) for action, focus and waiting cards.
- Eight agent hues for identity, each with a separate darker or lighter "ink" for text.
- Soft shadows in light, borders doing the work in dark.
- WCAG AA in every theme, enforced by tests.

## Colors

A cool, near-neutral base with a faint cast of the accent's hue, one confident accent, and a cheerful set of agent hues that carry identity.

### Primary
- **Zumi Blue** (`accent-blue` / `accent-blue-dark`): the fill for primary buttons, Send, badges, spinners, the waiting approval card's glow and the Zumi Z. White text sits on it at 4.5:1. Hover darkens it (`color-mix` 86% with black), never fades it.
- **Zumi Blue Ink** (`accent-text` / `accent-text-dark`): the same blue as text: the current rail icon, list markers, plan headings, the "New" divider, links.

### Secondary
- **Color themes** (`accent-teal`, `accent-coral`, `accent-graphite`): picked in Settings › General › Color. Each restates the accent, its ink, the selection wash, the reply wash and the neutrals with a faint cast of its own hue. Graphite has no hue: near-black fills in light, near-white in dark, and links keep their underline.

### Tertiary
- **Agent hues** (`agent-red` … `agent-cyan`): each agent's icon fill, unread dot, avatar tile tint and mention wash. Each has an `-ink` twin in code (`--agent-<c>-ink`) moved in OKLCH lightness until it keeps 4.5:1 on its own mention wash: use the ink for names, mentions and quotes, never the fill.
- **Status** (`success`, `warning`, `error`): done tool calls and task cards, the connection dot, failed or blocked calls and Stop. Task statuses reuse these plus the orange and yellow agent hues.

### Neutral
- **Canvas** (`canvas` / `canvas-dark`): the surface under rail and sidebar on wide screens.
- **Pane** (`pane` / `pane-dark`): the floating main pane, the composer, menus, dialogs.
- **Raised** (`raised` / `raised-dark`): tool cards, panels, secondary buttons, table heads.
- **Hover / Selected** (`hover`, `selected`): row hover and neutral active states (segmented tabs, disabled primary).
- **Ink / Muted ink** (`ink`, `ink-muted`): text. Muted keeps 4.5:1 on every surface up to Selected and both bubbles.
- **Hairline** (`hairline`): borders and dividers, often mixed to 70% for quieter heads.
- **Selection wash** (`selection-wash`): a picked option in the palette, the phone tab pill.
- **User bubble** (`user-bubble`): plain gray in every theme. **Reply wash** (`reply-wash`): the theme's own soft tint, so an agent's long report stays readable.

### Named Rules
**The Identity Versus Action Rule.** Agent hues say who; the accent says what to do. Never paint a button, link or focus ring in an agent hue, and never paint an agent's name in the accent.

**The Ink Twin Rule.** Text in an agent hue always uses that hue's `-ink` token. The fills fail contrast on white (yellow is 1.8:1).

**The Darker-Not-Paler Rule.** Hover on a filled control darkens it. Fading it drops white text below 4:1.

## Typography

**Display / Body Font:** Inter (with SF Pro Text, Segoe UI Variable, Ubuntu Sans, system-ui, Noto Sans). Inter is not bundled: machines without it fall back to their system UI face, which the stack is ordered for (Noto Sans before Helvetica, since Linux maps Helvetica to a print face).
**Mono Font:** JetBrains Mono (with SF Mono, ui-monospace, Cascadia Code, Menlo, Consolas), for code, tool commands, diffs and file paths.

**Character:** One friendly, open sans in a few weights does all the work; hierarchy comes from size, weight (600 to 700) and slightly tightened tracking on headings, not from a second display face. Character variants `cv11` and `ss03` are on.

### Hierarchy
- **Display** (700, 26px/34px, -0.025em): the new-chat greeting and an empty chat's agent name.
- **Headline** (700, 19px/28px, -0.02em): sidebar, Settings and Inbox titles; markdown h2. Settings page titles go to 24px.
- **Title** (650, 15.5px, -0.015em): the chat header's title; agent names over replies use 650 at 13.5px.
- **Body reply** (400, 15px/25px): an agent's reply, capped at 720px (about 90 characters a line).
- **Body** (400, 14px/22px): UI text, user bubbles, list rows (agent names at 14.5px).
- **Label** (500, 12.5px): pickers, approval heads, secondary lines; 12px and 11.5px for detail text.
- **Overline** (600 to 700, 11.5px, +0.04 to 0.07em, uppercase): folder labels and the plan card's head. Rare.

### Named Rules
**The One Face Rule.** Inter for everything readable, JetBrains Mono only for things a machine reads (code, commands, paths, JSON). A thought's preview is prose, so it uses the sans.

## Layout

On wide screens (800px and up) the window is a 64px labelled rail, a sidebar, and the main pane floating with an 8px gap on top, right and bottom. The thread is a centered 820px column (32px side padding) with 24px between turns; user bubbles stop at 580px, replies at 720px, and a reply holding a table or diagram may take the full column. The composer shares the column (884px including padding) and sits 20px off the bottom. The thread fades out under the header and into the composer (18px and 22px mask) instead of a hard cut.

Below 800px (`NARROW_QUERY`): the pane is full-bleed, the rail and sidebar slide in together as a drawer, and a 58px five-tab bar (Agents, Inbox, To-dos, Routines, Workflows) closes the screen. The tab bar steps aside while a typing field has focus. All fixed layers pad for `safe-area-inset-*`. The composer is a container query: under 620px its picker chips drop their outline and tighten.

Spacing runs on small steps: 2, 4, 6, 8 (the most used gap), 10, 12, 16, 24, 32px. Row padding is typically 7px by 10 to 12px.

## Elevation & Depth

A hybrid: tonal layering does most of the work (canvas, pane, raised), and two soft shadows lift what floats. In light the shadows are faint and wide; in dark they go deep and a 1px hairline carries the edge.

### Shadow Vocabulary
- **Pane lift** (`--shadow-pane`: `0 1px 2px` + `0 10px 30px -14px`, about 5% and 14% ink in light, 40% and 75% black in dark): the main pane, the current rail tile, the picked sidebar row, attachment thumbs, the search box, side panel tiles.
- **Pop** (`--shadow-pop`: `0 12px 32px -8px` + `0 2px 6px`): things over the page: the composer, menus, dialogs, the palette, a reply's floating action bar.
- **Accent glow** (`0 0 0 4px` accent at 11% + pane lift): a pending approval, question or plan card. The only colored halo.
- **Status edge** (`inset 3px 0 0`): a tool card's left edge, green when done, red when failed or blocked; a reply strip's edge in the quoted agent's color.

### Named Rules
**The Lift Means Here Rule.** Selection is shown by lifting, not tinting: the current rail tile and the picked sidebar or Settings row become a pane-colored tile with the pane shadow.

**The One Glow Rule.** Only something waiting on the user glows. Nothing decorative gets a colored halo.

## Shapes

Soft, rounded and friendly throughout, scaled to size: 6px for inline code and tiny buttons, 8px for small buttons and menu rows, 10px for controls, fields, rail-sized buttons and chat rows, 12px for cards and menus, 14px for agent rows and approval cards, 16px for the pane and dialogs, 20px for bubbles, 22px for the composer, and full pills for picker chips, count badges and run headers. Avatars and dots are circles; an agent's avatar in the thread is a 32px tile at 10px. Bubbles tuck one corner to 6px toward the speaker (user top-right, agent top-left).

Tables are one rounded card with row rules and no cell grid. A thought is a dashed card.

## Components

### Buttons
- **Shape:** gently rounded (10px), 6px by 14px padding, weight 500; small buttons 3px by 10px at 8px corners.
- **Primary:** Zumi Blue fill, white text, a soft accent-tinted drop shadow (`0 4px 12px -6px`).
- **Hover / Focus:** primary darkens; secondary takes the hover surface; focus shows a 2px ring in `--ring`. Background eases over 0.12s.
- **Disabled primary:** a solid muted button (Selected surface, muted ink), never a faded accent.
- **Secondary:** raised surface, 1px hairline. **Danger:** error fill; **danger-outline:** error text only.
- **Send:** a 34px accent circle with a soft glow, scaling to 0.94 when pressed; Stop is the error red. Held (typed, but something is missing) it looks disabled yet stays pressable, and a press shows the reason in a muted 12.5px line over the box.

### Chips
- **Picker chips** (agent, mode, effort, model, folder under the composer): 30px pills, 12.5px/500, a 1px inset hairline when set. On the new-chat screen model, mode and effort fold into one **Options** chip until one is set.
- **Touch sizes:** on a coarse pointer chips and pills are 40px tall and Send, Attach and header buttons 44px square (set in `studio.css`, which loads last).
- **Starter pills** (first run, Zumi Bot's empty chat): 32px pills (40px on touch), 13px/500, pane surface with an inset hairline that warms toward the accent on hover; laid out in pairs so they wrap two and two.
- **Count badges and question chips:** pills on a light ink wash (8%), tabular numbers.

### Cards / Containers
- **Tool card:** raised surface, 12px corners, hairline, a 3px status edge inside the left side.
- **Approval / question / plan card:** 14px corners; while pending, a pane-colored card with an accent-tinted border, the accent glow and pane lift. Its actions are 8px by 16px buttons at 10px.
- **Inbox card:** raised, 12px, pane lift; the card inside drops its own frame.
- **Internal padding:** 12 to 18px.

### Inputs / Fields
- **Style:** pane surface, 1px hairline, 10px corners, 7px by 10px.
- **Focus:** border turns to the ring color with a 3px ring-tinted halo (22%).
- **Composer:** one 22px card holding the text box (24px line height) with its picker row joined as a bottom strip; on focus the border mixes 55% toward the ring.

### Navigation
- **Rail:** 64px column of 56px-wide buttons at 12px corners: a 20px icon with its name under it (10.5px/500, 600 on the current page), muted ink. Hover is a 7% ink wash; the current page is a lifted pane-colored tile with icon and name in accent ink. Dots and counts sit on the icon's corner and wear a 2px ring of the canvas. Usage is the plan's ring, labelled Usage.
- **Sidebar:** 64px head with a 19px/700 title; agent rows at 14px corners with a 12px gap to the icon; an open agent's chats hang off a thin tree line.
- **Phone tab bar:** five labelled tabs, 58px tall; the open tab's icon sits in a pill of the selection wash.
- **Tooltips:** never the native `title`; a small raised card, 12px text, at most 320px wide, after 500ms.

### Chat Bubbles (signature)
User bubbles are plain gray with a faint ink border (`20px 6px 20px 20px`). Agent replies take the theme's reply wash with an accent-tinted border (`6px 20px 20px 20px`), 15px/25px, next to a sticky 32px avatar tile tinted 14% with the agent's hue. Hover reveals a floating action bar over the reply's bottom-right edge (pop shadow); touch screens keep the row below.

### Agent Icons and the Zumi Mark
Each agent is a small bot glyph in its own hue (`botShapes.ts`); Zumi Bot's Z mark takes the color theme's own hue (`--bot-zumi`). The new-chat greeting shows Zumi on a 64px raised tile at 20px corners; an empty chat shows the agent on an 88px tile at 26px.

## Do's and Don'ts

### Do:
- **Do** read every color from `tokens.css`; add a new color there as a `light-dark()` pair and to each `data-accent` block that tints it, so `palette.test.ts` checks it.
- **Do** keep text at 4.5:1 and dots and edges at 3:1 on every surface they sit on, in both themes and all four color themes, and honor `prefers-contrast: more`.
- **Do** show "picked" by lifting a row onto a pane-colored tile with `--shadow-pane`.
- **Do** keep corners in the 6 to 22px family by size; pills only for chips, badges and status heads.
- **Do** give every transition a `prefers-reduced-motion: reduce` fallback; keep durations to 0.1 to 0.15s ease.
- **Do** design each screen for the phone layout too: tab bar, drawer, safe-area insets, touch-sized targets.
- **Do** use `data-tip` for tooltips and an `aria-label` on every icon-only control.

### Don't:
- **Don't** use an agent hue for actions, or the accent for an agent's identity.
- **Don't** put text in an agent's fill color; use its `-ink` twin.
- **Don't** fade a filled button on hover or when disabled; darken it, or switch to the muted solid style.
- **Don't** add colored glows to anything that is not waiting on the user.
- **Don't** use a native `title` attribute (a test fails on it).
- **Don't** bring in a second display typeface; hierarchy comes from Inter's weights and sizes.
- **Don't** draw hard edges where the thread meets the header or composer; it fades.
