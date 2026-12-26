# Changelog

What changed in each ZumiBot release, newest first. The release notes on GitHub come from here.

## v0.9.2 — 2026-12-26

- My computer on Wayland: agents can use your screen on GNOME 45 to 49 after you set up the GNOME helper. GNOME asks before the first click or key, and you still approve each action in ZumiBot. Your pointer stays visible and stays where the agent leaves it. The helper also lets any program running as you take screenshots and switch windows without asking, so read the setup steps in the docs first.
- Hide the sidebar: the new button at the top of the list, or **Ctrl+B** (**⌘B** on a Mac), hides the list beside the icon rail to give your chat more room. Press it again, now at the top left of the page, to bring the list back. Each browser remembers its choice.
- Go back and forward: two arrows at the top left step through the chats and pages you visited. **Alt+←** and **Alt+→** do the same (**⌘[** and **⌘]** on a Mac).
- A whiteboard you send now shows in the chat as an attachment above your note, not as a long list of shapes. Click it to see the sketch as you sent it. The agent still gets every shape and arrow, and whiteboards you sent before show the same way.
- **Read aloud** moved from the buttons beside a reply into its **More** menu, so the buttons fit on one row again. While a reply plays, a stop button shows beside **Copy**. The setting that turns it off is now called **Read aloud on replies**.
- Commit from the Changes panel: it now works like Source Control in VS Code. Point at a file to stage, unstage or discard it, or use the buttons beside **Staged Changes** and **Changes** for all of them. Write a message at the top and press **Ctrl+Enter** or **Commit**; the sparkle button writes the message for you, in the style of your last commits. Discarding always asks first, and nothing is pushed.
- Fixed: when an agent can't use your computer, it now tells you what is missing and how to fix it. It used to say its rules forbid it.
- Fixed: asking an agent with computer use for your own Chrome now lets it work there with **Use my computer**, instead of insisting on the app browser.
- Fixed: the name tag beside an agent's cursor on your screen could catch a click the agent meant for the window below it.
- Fixed: after a server update in the desktop app's Local mode, the window could stay blank until you restarted the app. It now comes back to the page you were on.

## v0.9.1 — 2026-12-26

- Agents can use the tab beside the side panel: in Chrome's side panel, ask for something on the open page, such as "remove my phone number", and press **Allow** once. The agent reads, clicks and types in your own tab, with your sign-in, until its reply ends. A blue outline shows it at work, with a **Stop** button. It cannot read or fill in passwords, card numbers or one-time codes.
- **Falling snow**, **Undo send** and **Time left** are now one choice for all your devices, not one per browser. If you had turned one off somewhere, it is off everywhere after the update.
- Fixed: the Chrome extension ignored those three switches. It now follows them, and the new gear at the top of its panel changes them too.
- The Chrome extension tells you when a newer version is ready: a notice at the bottom of the side panel takes you to the download in **Settings**, **Chrome extension**. **Not now** hides it until the next version. Releases that leave the extension as it is show no notice. If you installed the extension from 0.9.0, download it once more to get this.
- In Chrome's side panel, the ZumiBot button now starts a pick only in a tab it already has access to. The first click in a tab gives that access. **Alt+Shift+Z** picks at once, as before.
- The Chrome side panel no longer has the button that opened a chat in the full app, because it did not work. Its footer now says **Paired with ZumiBot**; hover over it to see the server's address.

## v0.9.0 — 2026-12-25

- Sections in Routines and Workflows: group your routines, and your workflows, under names of your own, as in the Agents sidebar. Press **New section** at the top of the list, then drag rows in or use a row's **⋯** menu. Collapse, rename, reorder or delete a section any time; deleting one keeps everything in it. Your arrangement is the same on every device.
- ZumiBot in your own Chrome: a new extension puts your chats in Chrome's side panel, beside any page. Read replies, approve steps, and click any element on any site to tell an agent "fix this" or "build one like this". Of the sites you visit, only the elements you click are sent, with your message, and you see them first. Get it and connect it in **Settings**, **Chrome extension**.
- Local models: run an agent on Ollama or LM Studio, on the machine your ZumiBot server runs on, with no token bill. Save the address in **Settings**, **Local models**, then set the agent's engine to **Local** in Agent Studio. Its chats are private: ZumiBot never sends them to Claude or any other hosted model, so AI titles, suggested replies, voice and similar helpers are off there. Choose **Chat only**, or **Chat and simple cards** to let it work on task cards with file and command tools you approve. Needs a model with at least 8,000 tokens of context, or 32,000 for cards.
- Chats with any engine now show **Working…** when an agent has said something and then takes a while to write a file or a command. The chat used to look stuck.
- Fixed: the expand button on a routine's prompt now makes the box taller for long prompts too.

## v0.8.6 — 2026-12-24

- Agents can add subtasks: ask any agent to break a card on the task board into subtasks, and an agent working on a card can split it into steps itself and tick them off as it goes. Turn a card into a subtask of another one with **Make a subtask of…** in its menu, turn it back with **Make a task of its own**, or ask an agent to do either. They show in the card's **Subtasks** section with its progress bar.
- Card folders: every task card now has a **Folder**, where its agents work, whether you assign them or mention them in a comment. The card keeps it when you assign it to someone else, and new subtasks start with their main task's folder. Change it later and the next start, or your next message on the card, opens a new chat in the new folder.
- Task card changes show at once, with no wait for the server. If a change is refused, the card goes back to how it was and a message tells you why. Click it to open the card. Text you typed is kept.
- Your twin's report: every night at 21:00 a notification lists what your twin answered for you. Nothing is sent when it answered nothing. Pick every day, every week or every month, the day and the hour, or turn it off, in **Settings**, **Your twin**. Telegram and Slack can get the number of answers too.
- Search settings: a box at the top of **Settings** finds any setting on any page, by its name or by other words for it, and takes you right to it.
- Time left: hide the estimate shown while an agent works by turning off **Time left** in **Settings**, **General**. Set per device, on by default.
- Desktop app: when another ZumiBot server already uses your data folder, the error screen now offers **Force stop and restart**. It stops that server and starts again, so you no longer have to find and end it yourself. A downloaded server update is also no longer dropped when this happens.
- Chats moved with **Continue on Antigravity now** no longer ask before every command in Auto. They use Antigravity's own auto mode, which runs edits and safe commands and asks about the rest, and the **Auto** choice in the chat's options now says so.
- The **Check** button under the message box is gone. To keep an agent working until your tests pass, use `/reach-goal`. A chat that already has a check command, such as one Autopilot started, still shows its chip, where you can change or remove it.
- Every **Delete** and **Remove card** action is now red, in chat menus, the Inbox, review comments, the whiteboard and the task board.
- Fixed: **Save** and **Discard** in the "Unsaved changes" question now take you where you were going, instead of leaving you on the same page.
- Fixed: the **Add a subtask** box on a task card now fills the full width of its section.

## v0.8.5 — 2026-12-24

- Proof Reel: turn on **Record proof** on a task card and, when the agent finishes, it films itself using the new feature in its own browser. The clip shows on the card with clickable steps. **Approve** it, or **Send back** from the exact moment that looks wrong, picture included. Finished cards have a **Record proof** button too. Needs the agent browser on Linux, and `ffmpeg` for video.
- Move a chat to another server: closing your laptop? Send a chat with its worktree and unsaved changes to your VPS, let the agent carry on there, and bring it back the same way. ZumiBot first checks what is missing there: the repository, programs, vault items, MCP servers, skills and packages. Files git ignores, such as `.env`, go only if you tick them. Pair the two servers in **Settings**, **Peers** and turn on **May move chats here and back**.
- Diff tour: choose **Tour** in the Changes panel to have a big change laid out as up to 12 stops in the order that makes sense, core first and tests and docs last. Each stop shows the real lines, what changed and why, and you can comment as you go. The last screen lists every file the tour did not cover. It runs only when you press it, and its cost is counted in Usage.
- Why this line?: pick a line of code to see which agent wrote it, in which chat, from which prompt and what that reply cost. Jump to the edit with **Show in chat**, or **Ask** that agent about it. Open it from the side panel, or from selected lines in **Files** or **Changes**. A line ZumiBot cannot trace shows **Unknown**, never a guess.
- Outline: a side panel lists every message you sent in the open chat. Filter them, see which part you are reading, and click one to jump to it.
- Long chats stay fast while you type, send and jump around.
- Falling snow: piles now hug the message box's rounded corners with soft, rounded ends and no gap over its border. Just move the pointer through a pile to brush it off, no click needed. Each panel has its own snow, so only the one under the pointer changes.
- The terminal button under the message box is gone. Open a terminal from the side panel with **Open Terminal**.

## v0.8.4 — 2026-12-23

- Public preview links from your own computer: in the desktop app's Local mode, choose **Make public** in **Processes** to share an agent's running web app through a Cloudflare quick tunnel, with an expiry and an optional password. It needs `cloudflared`, which you install yourself. Up to five links can be public at once, and revoking one ends access. Servers without preview links set up can share this way too.
- Dev server card: ask an agent to see, open, check or share its app and it offers a card with **Open** and **Make public…**. Servers an agent starts only for its own checks are no longer announced, and agents never receive preview addresses.
- Subtasks on the task board: open a card and add subtasks in its **Subtasks** section. Each one is a full card you can give to an agent, comment on and move. They stay off the board, and the main card shows how many are done with a progress bar. Turn on **Show subtasks** in the filter bar to list them on the board and in the Grid. Removing a main task removes its subtasks.
- Conflict radar: the warning beside the branch chip is now a single icon that opens a **Conflicts** side panel with the shared files, a suggested merge order, the heads-up message and the pause buttons.
- Conflict radar no longer warns about work that is already merged: files that match `main` or `master` are left out, squash merges included.
- Falling snow: light snow drifts behind the app and the sign-in pages and slowly piles up on panels. Drag across a pile to brush it off. It is on by default, and stays off if your system asks for reduced motion. Turn it off per browser in **Settings**, **General**, **Falling snow**.
- Chat tables: the filter is now a search box with a clear button, and **Esc** clears it.
- The arrow on an approval card now turns down when the card is open.

## v0.8.3 — 2026-12-20

- Your twin: an agent that learns how you answer agents, from the question cards you answer, your short replies to an agent's question, your reply ratings and your corrections. When an agent asks you something, your twin answers it when it is sure enough and passes it to you when it is not, so long runs stop waiting on easy questions. A task card's agent gets the answer at once and goes on in the same turn. Questions about secrets, money, deleting or shipping, tool approvals and plans always come to you. Turn it on, set how sure it must be, and check its answers in **Settings**, **Your twin**.
- Live preview links: open an agent's running web app from Processes, copy a private link or show its QR code for another device, and make an expiring public link with an optional password. Server installs support separate preview subdomains or configured port slots; Local mode opens the dev server directly.
- Undo send: after Send, an Undo pill shows over the box for 5 seconds. Click it and the message goes back into the box, with its files and reply, before the turn starts. It saves you from typos and the wrong chat. Turn it off per device in **Settings**, **General**.
- Chat tables: click headings to sort, filter larger tables, copy the visible rows as CSV or download them as an Excel spreadsheet, where currency and percent cells stay real numbers you can sum.
- Running chats and room members show a time-left guess based on the agent’s past similar turns, once enough history exists.
- Shortcut sheet: press **?** or choose **Keyboard shortcuts** in the command palette to search keyboard shortcuts, built-in `/` commands and the open chat’s agent commands.
- Sign in again once: on https servers the session cookie now has a protected host-only name, so everyone signs in again after this update.

## v0.8.2 — 2026-12-18

- ZumiBot Wrapped: a recap of your week, month or year with your agents. See your agent hours, top agents, what you spent, your busiest night, your longest Night Shift, the replies you loved and a personality for each agent. It ends with a share card to download or copy. Open it with **Ctrl+K**, "wrapped", or **Settings › Usage › Your Wrapped**.
- Read replies aloud: a play button beside each agent reply reads it in an ElevenLabs voice through OpenRouter, with the same key as voice input. Pick the voice, model and speed in **Settings**, **Voice input**, **Read replies aloud**, and preview it there. Code blocks are skipped, and a reply you play again is not billed again.
- Welcome back card: after three hours or more away, one card over the current view shows what your agents shipped, what waits on you, what failed and what it cost while you were gone. Each line opens its chat, card, report or run. Turn it off in **Settings**, **General**.
- Agent reminders now work: ask any agent "remind me tomorrow at 5pm to send the invoice" and it sets a real ZumiBot reminder, shown under its reply. It notifies you on your devices and in Telegram or Slack, and fires even after the chat ends. Agents can no longer use Claude Code's own schedulers, which stopped when the reply ended.
- An agent's command now runs from anywhere in a message, not only at the start: `Please /card make one for the login bug` runs `/card`. This works in chats, in a card's title or notes when it starts as a task, in a comment that mentions an agent, and when one agent asks another. Routines still need the command first.
- A card's link in a chat opens the card in a panel over the chat, so you stay where you were. The undo notice after removing a card stays after the panel closes.
- Slack: a thread message that mentions someone else and not the app is left for that person, with no agent reply. Asks now match an agent by its display name, always answer with a real agent, and treat a command you typed in quotes or brackets, such as "/create-card", as yours.
- Vault: agent names are no longer hidden in channel messages, even when a saved secret matches part of a name. Saved secrets are still hidden from the chat titles a channel shows. The Vault form warns you when a secret is a plain word or part of an agent's name, since every place that word appears would be hidden.
- The server no longer stops when the system kills one of an agent's background processes (such as `ng serve`) for using too much memory.
- Trays, the pausing line, composer strips, the autopilot card and the cold notice now line up with the left edge of the prompt box on every screen size.

## v0.8.1 — 2026-12-17

- The desktop app now updates itself. On Linux (`.deb` and AppImage) and Windows, a notice or **Settings**, **About** offers the new version, downloads it, checks it came from the ZumiBot publisher, installs it and restarts the app. A `.deb` asks for your system password. A Mac shows a **Download** button instead. If agents are working or an editor has unsaved changes, ZumiBot asks first. Cancelling leaves everything as it was.
- One last update by hand: desktop apps up to 0.8.0 cannot update themselves, so install this release once from the download page, with the command shown there. From then on the app updates itself.
- When your server needs a newer desktop app than yours, **Settings**, **About** says so and links to the download.
- Codex agents now have Plan mode with a plan card to approve, memory, computer use, background processes and Sandboxed isolation (in Auto or Plan mode).
- Antigravity, Grok and other ACP agents now have Pause and Resume, Edit, Resend and Fork, memory, computer use, background processes, a model picker, and ZumiBot's to-do, Vault, ask and browser tools. Compact and side questions (`/btw`) work too when the agent has a plan or read-only mode, and run with your files read-only. Grok also shows plan cards. Remote agents can now be paused.
- An agent's memory is the same on every local engine, so it keeps what it learned when you change its engine.
- Computer use is faster: an agent can send a known sequence, such as filling a form, as one request. One approval card lists every step in order, and if a step fails, the steps after it do not run.
- The **More** menu on a message now opens above the sidebar instead of being hidden behind it.

## v0.8.0 — 2026-12-16

- My computer: in Local mode on Linux (X11), agents with computer use can now work on your own screen, not only their own desktop. They borrow your mouse and keyboard briefly for each approved action, one agent at a time, and draw their cursor as a circle in the agent's color with its name, with a spark on each click. Every action asks first, and an approval card brings the ZumiBot window forward.
- Whiteboard: open **Whiteboard** from a chat's side panel menu to sketch boxes, notes, UI screens and labelled arrows, send the board to the agent, and **Apply** the diagrams the agent draws back onto it. A drawn UI screen can become a Mini-App in one click.
- Conflict radar: when two chats or rooms in different worktrees of the same repository change the same files, both get a warning chip. Its popover lists the overlapping files and how many there are, links the other chat, suggests which branch to merge first, and has **Send heads-up** and **Pause** buttons.
- Autoskill: ZumiBot notices multi-step requests you keep typing across three or more chats and offers, in the Inbox, to turn each into a skill or a `/command` that Zumi Bot drafts from those chats. It is on by default; switch it off in **Settings › General**.
- Ask an agent from Slack: mention the bot in a channel thread with `ask <agent> to <request>` and it reads the post and its replies, starts a chat with that agent in the thread, and echoes what it asked. Other people's messages are only read on this path and never start a turn themselves.
- Share to ZumiBot from your phone: an installed ZumiBot web app shows in the phone's share sheet, and shared text, links and files land in a new chat's composer, even if you have to log in first.

## v0.7.5 — 2026-12-15

- Branch map: a side panel shows a chat's versions and forks as a tree. Click a branch to jump to it, or pick two to compare side by side; forks now remember the chat they came from.
- Revert an agent's file changes: **Revert to here** on a reply previews every file it will restore, skips files you edited by hand, and leaves a revert notice in the chat that the agent sees on its next turn.
- **Turn into app** on chats with data asks the agent to pin a dashboard Mini-App and schedule its refresh.
- Images and file links in replies load through the media route, including Antigravity images from its brain folder; local paths are rewritten, and SVG stays blocked.
- Agent packs no longer get refused for naming a plain word under twelve letters that matches a weak vault password.
- The site keeps search engines out of `/cdn-cgi/` and `/releases/`, and release links are `nofollow`.

## v0.7.4 — 2026-12-14

- Share a Mini-App by link: choose **Share app** in a pinned app's `⋯` menu to give someone without a ZumiBot login a private, read-only link to the running app. ZumiBot first scans the app's code and data for secrets, email addresses, private network addresses and file paths, and an AI review adds what viewers will see; **Ask agent to fix** sends the fixes to the app's chat, and a serious issue left open needs a tick before **Share anyway**. Links expire after 1 hour, 1 day, 7 days or 30 days, pause when the app's code changes until you review again and **Resume**, stop sending data when an update looks like it holds a secret, and can be revoked at any time. Viewers get new data about every 30 seconds; buttons that read files, ask the agent, send a prompt or run a workflow are off. In Local mode the link only opens on your own computer.
- Remember loose ends: switch it on in **Settings** and your agents quietly note open questions from your chats, such as a launch you are waiting for, and check on them about once a week in the background. When something genuinely new turns up, the agent writes one short message in the same chat. It posts between 09:00 and 21:00, outside quiet hours, at most twice a week across all chats and once a month per chat. It uses a small weekly budget you set (default $2), and the list under the switch has **Forget** for each remembered thread.
- Mission Control on phones uses the full screen width, laying offices out in as many columns as fit instead of one shrunken column, with tighter padding that respects notch safe areas.
- Inbox cards keep the source icon on the first line beside its name, and their link buttons and the Coach **Undo** button no longer break mid-word.
- **Teach** frames show in the sent message right away, before the server has filed them.

## v0.7.3 — 2026-12-14

- Agent Coach in the Inbox: a **Coach** chip shows only Coach suggestions, filtered to **👎 This week** or one agent, with **Apply all** and **Dismiss all** in one click; each card still gets its own **Undo** row. **Review all 👎 this week** runs an on-demand pass over unreviewed 👎 ratings from the last 7 days, bare ones with no note included, and drops new suggestions into the Coach view.
- Morning brief agent pack: the brief now leads with a needs-you-first list, then linked tables per source with counts, and adds code review and mentions as sources.
- Phone composer: the text takes the full width, and attach, polish, mic and send sit in the options row inside the box, with a smaller send button. Composer text lines up with the Send button, including the side-question box, with 44px touch targets.
- Single chats no longer show the agent icon beside each reply; group rooms keep it, and only rooms indent the suggested replies card.
- Narrow panels: task board card controls stay on one row (only the assignee name shrinks), Routines and Workflows filter tabs no longer wrap on phones, and the attempts hint wraps under **Run attempts** instead of squeezing beside it.
- Invite dialog fields, its expiry select and link box, and the export share link use the app's own field style instead of the browser's grey default.

## v0.7.2 — 2026-12-11

- Website chat: agent and **Support team** replies now render markdown (headings, lists, quotes, tables, code, bold, italic and links). On phones 480px wide or less the chat fills the whole screen, hides the bubble while open and respects notch safe areas. The composer is one rounded box with the send button inside, and the support reply box matches the normal composer width and stacks its button under the text on narrow screens.
- Task board cards: comments take up to four images (paste, drop or pick); thumbnails open the viewer, agents see them, and deleting the comment removes the files. Comments show at once and post in the background, with **Retry** and **Discard** if posting fails.
- Clicking a row in the to-do panel opens the card in the board dialog instead of expanding it inline.

## v0.7.1 — 2026-12-11

- Grok agents: choose **Grok** as an agent's engine in Agent Studio to run it on the Grok Build CLI (`grok`), in single chats and rooms, with Grok's own models in the model picker. Grok asks before edits and commands with ZumiBot's approval cards, offers **Ask permissions** and **Plan mode** only, and has no effort setting.
- **Continue on … now** when Claude hits a usage limit: a button for each other engine that is installed and signed in (Codex, Antigravity or Grok) moves the same chat to that engine and sends "continue" for you. The chat keeps its agent, folder and history, with no handoff summary or new chat, and when ZumiBot knows the reset time the next message after it runs on Claude again. A moved Antigravity chat never runs in Turbo.
- Replies now end with a short line naming the Mini-Apps the agent changed in that turn, such as **Created app: Sales** or **Updated data in Sales**; click the name to open the app.
- When a command has a part that can never be allowed, such as `python3` writing a file, the approval card says so: with nothing else left to allow it has no button and names that part, and otherwise it warns that allowing the rest will not let the command run and tells the agent to retry without that part. Zumi Bot and **/make-friendly** give agents a rule to read JSON with `jq` instead of piping it into `python3`.

## v0.7.0 — 2026-12-10

- Put an agent on your website: in **Settings › Website** pick a Claude agent and a folder, list the sites that may show it, set daily spend caps, and paste the script tag it gives you. Visitors chat with the agent in a bubble; it answers only from that folder, with read-only tools, and every visitor chat appears in a **Website** section of the sidebar. Jump in and reply as **Support team**, then hand the chat back to the agent. Caps (per site, per visitor, per address) stop a runaway bill and lift by themselves the next day, website spend shows under **Website** in Usage, and it never counts toward an agent's own daily cap. It needs a server visitors can reach (a VPS install); Local mode shows "Needs a VPS or Tailscale-served server". Visitors share the server's Claude login and its usage limits.
- Share a chat or an agent with a guest: create an invite link from the chat or agent, and the guest opens a page of their own with only what you shared. Guest turns run without ZumiBot's own bridges, count against a spend cap you set, and you can revoke the link any time. Invite links have an expiry picker that uses the app's own dropdown.
- Side questions (`/btw`) now open each thread as its own tab, like terminal tabs: an **All** tab, a new-thread button, closable tabs, and the open tabs are remembered per chat.
- Workflow run input and output panels have a **Copy** button beside expand that copies the raw markdown text.
- Comments on task board cards now take multiple lines: **Shift+Enter** starts a new line instead of being ignored.
- Link buttons on the error, picker and sync pages keep their thin link look on hover instead of turning into a tall blue button.

## v0.6.1 — 2026-12-09

- Live Mini-Apps now run their scripts reliably inside their sandbox instead of rendering static HTML only, and links inside a Mini-App open in a new tab.
- Agents can now create and pin a Mini-App directly to the **Apps** tab with its initial data, set up a scheduled **Refresh** with saved refresh steps (asking for your approval first), and read back a widget's last error when you tell them something looks wrong.
- On phones, the pinned app options menu now stays visible inside the **Apps** drawer instead of hiding behind it, and hovering a pinned app on desktop reliably reveals its options button.
- Terminal input cards (such as password prompts) now use a themed answer box that matches dark mode, with the **Show**/**Hide** toggle beside the input and full-size **Send** and **Cancel** buttons.

## v0.6.0 — 2026-12-09

- Pin chats and rooms to the top of the sidebar from their row menu: pinned chats move into a foldable **Pinned** block above your sections and agents, synced across devices.
- Rate replies: hover an agent's reply and choose 👍 **Good reply** or 👎 **Bad reply**, with an optional note. Agent Coach reads a rated reply's note as a correction and suggests lasting rules from it, and ratings are kept and synced across devices — the first piece of Proving Ground.
- A shorter message toolbar: **Add reaction**, **Resend**, **Fork**, **Turn X-ray**, **Export reply** and **Send to board** now live in a **More** (⋯) menu on each message, so the row keeps only the buttons you use most.
- Live Mini-Apps: an agent can reply with a working widget, such as a dashboard, form, tracker or calculator, that runs right in the chat. Pin it to the new **Apps** tab to keep it. A pinned app saves its own state, can show live data that its agent or a scheduled **Refresh** (every 15 min to daily) pushes into it, and can ask its agent a question and show the answer. Apps run sandboxed with no network access, sending a prompt or running a workflow needs your click and OK, and an agent changing an app's code always asks first.
- Browser tabs show how many approvals or questions are waiting: every open tab, including popped-out chats, prefixes its title with the total waiting cards (such as `(2) ZumiBot`) and shows an amber number badge on the tab icon (`9+` past nine).

## v0.5.2 — 2026-12-08

- Send to Board and Night Shift: turn any chat message or selected text into a task board card from the message toolbar or selection menu, with pre-filled title, notes, agent, folder, priority, and Night Shift status. Clicking a card's source chat link jumps straight to the originating message.
- Antigravity (`agy`) models, effort, and execution modes: Antigravity agents now show deduplicated base models in Agent Studio and the chat Model picker, a standalone **Effort** picker (`Low`, `Medium`, `High`, `Extra high`) in chat Options, and all four execution modes (**Auto** Turbo, **Ask permissions**, **Accept edits**, **Plan mode**). Interactive Antigravity chats with no explicit mode default to **Auto** when the server runs Auto, while unattended runs (rooms, workflows, autopilot) stay in Ask permissions.
- Faster Kanban task board: dragging cards across columns now updates optimistically without flicker, and large columns paginate with virtualized rendering.
- Closing the last terminal tab in a chat no longer automatically opens a new shell.
- The chat Options menu now sizes itself to active option groups and hides search when only one option is available.
- Agent and peer `@`-mentions are now hidden in Zumi Bot chats where they do not apply.

## v0.5.1 — 2026-12-07

- Native Antigravity CLI (`agy`) engine support: choose Antigravity as an agent's engine in Agent Studio, pick from its available models and thought levels, and use Antigravity agents in single chats and rooms.
- Agents can now read images and files attached to task board cards from any chat or room.
- Task board cards now include links when shared with or listed for agents in chats and rooms.
- Opening a dropdown inside a popover (such as a schedule or time picker) now keeps the enclosing popover open instead of closing it.

## v0.5.0 — 2026-12-07

- Autopilot: type `/autopilot` and describe a feature. It writes a spec, a planner splits it into cards, and agents build each card in its own worktree with a check and a review, then open stacked pull requests and a report. A spend cap keeps it in budget, and it can run overnight.
- Peer asks: agents can ask agents on another ZumiBot server you paired with. Pair servers in Settings → Peers. A reply to a server that is not yours waits for your OK before it is sent, unless you turn on **Send replies without my OK**.
- Teach by showing: share your screen, talk through a task, and pick the key frames. Zumi Bot turns the demo into a skill or a workflow.
- Share a chat or a single reply as a read-only page anyone with the link can open, no sign-in needed. Pick when it expires and revoke it any time; deleting the chat ends the link.
- Give a chat a check command, like `npm test`: it runs after each turn, and when it fails the agent gets the output and keeps fixing until it passes.
- `/reach-goal <goal>` keeps the agent working on its own, turn after turn, until it says the goal is met or 15 tries run out. A failing check reopens a reached goal.
- The Run button on a code block opens a terminal tab in the chat, runs the command there and sends the output and exit code back to the agent.
- When Claude hits a usage limit, the notice offers Continue on Codex: Codex writes a handoff summary and a new chat carries on with the same agent on Codex.
- Routines and workflows can start on a watch. Editing a watch replaces it, stopping one deletes it, and a watch with next steps becomes a workflow that ends itself.
- The composer has a Rewrite button that turns a rough draft into a clear task, using the agent's description and its last reply. You see the result before it is sent.
- A turn that ends on a thinking block alone gets one nudge, so the agent writes its reply instead of leaving only a thought.
- The task comment box posts on Enter and adds a line on Shift+Enter, like the composer.
- On a phone, the mention menu fits the screen instead of running off the right edge.

## v0.4.5 — 2026-12-05

- Ask an agent to watch something, like a price or a product coming back in stock. It checks quietly on a schedule, speaks only when something changes, and ends by itself after the days you set. A **Watching** chip lists a chat's watches, and Routines has Quiet and Ends for your own.
- Chats and rooms have terminal tabs: a real shell on the server, opened in the chat's folder or worktree, that only you use. Idle terminals end on their own, and a Settings switch turns them off.
- After you approve commands for an agent five times, the approval card offers an always-allow rule for their shared prefix, which you can edit first.
- Agent Studio's More menu has Duplicate: it saves a copy as `<name>-copy` without the original's approvals or memory.
- Approval card buttons sit in one row at the same height, with Deny on the right and the scope line shown once below.
- Agents reply in the language of your latest message, and search again for prices and other changing facts, citing how recent the source is.
- On a phone, reply buttons wrap instead of pushing the bubble off screen, and settings rows put wide controls under their text.

## v0.4.4 — 2026-12-04

- Mute a chat or a room, and set quiet hours on a schedule that syncs across devices, with a morning summary of what came in. Night Shift chats stay silent until their report.
- Settings has Backup and restore: download the data folder and `~/.claude` as one zip, and restore it on another machine at the next restart. The old data is kept aside.
- Settings has a Diagnostics page with the claude and codex versions, MCP server health, data size, free disk and uptime. Failed MCP servers list first.
- File tool rows, Changes rows and previews have an Open in VS Code button: local files open directly, VPS files through Remote-SSH with the host set per browser.
- Continue with… hands a chat to another agent, either starting over or with a summary written for that agent.
- New chats get a name from Haiku after the first reply; a manual rename wins. Rename with AI is in the chat row menu, and a Settings switch turns naming off.
- Opening a long unread chat shows a one-line catch-up summary under the New marker.
- Folder headers in the sidebar fold their chats, remembered per browser. A folded folder still shows open and waiting chats and an unread dot.
- `/learn` sends a chat to Zumi Bot to merge your corrections into the agent's instructions, and `/remember` makes the agent save a memory.
- The Council note sits right under the new-chat box, and the Council panel shows before the final answer.
- Room live turns show as one timeline in time order, with thinking and streaming always last.
- An agent's first text replaces the acknowledgment bubble instead of repeating it, and narration between tools shows as a normal bubble.
- Claude Code now follows shell allow rules, so a refusal names the rule.

## v0.4.3 — 2026-12-03

- Set reminders on cards and messages from the bell or the command palette. A reminder chip shows on the card, finishing a card closes its reminders, and clicking a reminder notification opens the card.
- Reminders reach Telegram and Slack too, with Done and snooze buttons, and `/remind` and `/reminders` work in channels.
- Agents can edit a to-do card's title and notes in place, up to 50 cards at once, keeping its comments and status.
- The card tools for asking you a question and marking a card ready for review now work from any chat. They post as a card comment, and replying to the question moves the card on.
- Routines and workflows no longer need a folder: leave it empty and each run gets a fresh scratch folder.
- The chat menu in the sidebar and in Archived has Copy chat link.
- The `/` menu opens mid-text after a space, lists only the skills the agent's engine can use, and inserts a plain `/name` or `$name`.
- Text an agent writes before running a tool now shows as a plain muted line instead of a bubble; the final reply keeps its bubble.
- The caret on tool and thought rows turns down when the row is open.
- Message times line up with the bubble text, and on touch screens they sit on the same row as the message buttons.
- On touch screens, composer text is centered with the attach, mic and send buttons.
- On phones, dropdown menus fit the screen width, folder paths shorten before the name, and the search box no longer lets scrolled rows show above it.
- Card comment buttons and agent chips no longer wrap mid-word on narrow screens.

## v0.4.2 — 2026-12-02

- Screenshots an agent takes with a tool now show as thumbnails under that tool run. They appear live while the agent works, stay with the chat, and open in the viewer when clicked.
- Every message shows the time it was sent, with the full date in its tooltip. On a reply the time hides on hover, so the toolbar no longer covers it.
- Right-click a link in a chat to open it in the agent's browser, open it in your own browser, or copy its address. Opening it in the agent's browser takes control of that browser and goes to the page.
- The Import agent pack dialog is easier to read: a calmer header and banner, agent cards with a label column and dividers, setting values shown inline, and themed scrollbars.
- In the agent list, the options and expand buttons no longer cover an agent's description, including on touch screens with larger buttons.
- Sign out everywhere now lands on the plain login page every time.
- Reconnecting after a dropped connection no longer fills the browser console with WebSocket warnings.

## v0.4.1 — 2026-12-01

- Opening a dropdown now closes any other one that is open, instead of leaving two menus on screen.
- Sidebar menus flip above their button when there is no room below, and the row menu and its submenu now sit above the rail, so they no longer hide on narrow windows or in the phone drawer.
- On a phone, the grid shows each record as a card, with the title on top and status, priority, assignee and dates wrapping below. Sort chips sit in the header, and there is no more sideways scrolling.
- An agent's folder path in its loadout gets its own full-width row, with no ugly mid-word wrapping.
- In Settings › About, a long license name sits under its label, so the hint no longer gets squeezed on a phone.
- A correction made in a Coach room goes only to the agent whose reply was corrected, so one message no longer makes a duplicate card per member.
- A list item in a question card no longer shows blank lines, and its bullet sits beside the text.
- Security: updated cross-spawn to close a critical Windows command-injection advisory.

## v0.4.0 — 2026-11-30

- Teach a website task by showing it. In an agent's browser, switch on Record, do the task once by hand, and ZumiBot writes it down as plain steps, such as Click button "Sign in". Passwords you type are never kept: text that matches a Vault login becomes a reference to it, and any other password has to be matched to a Vault item before the recording can be used.
- Ask Zumi Bot to make a workflow from a recording. It adds a Browser step that repeats your steps with no model, so each run is fast and costs nothing, and a backup Agent step that takes over in the same browser, on the same page, if the site has changed and a step no longer fits.
- The Browser step hands the next step the page it ended on, any text you grabbed with Grab text and the files it downloaded. You can mark a typed value or an address as asked on each run, edit the steps later, try one step on its own with Run step, and replace them with Record again.
- Point and tell: switch on Pick in an agent's browser panel and click parts of the page to add them to your message as chips, marked as the thing to change or as a reference. The agent gets each one's selector, styles and a cropped picture. After the reply, ZumiBot takes a fresh picture of each one, and a slider in the Changes panel compares before and after.
- A Recent menu in the browser panel reopens an agent's recordings, so you can still review one after the connection dropped or the panel was closed.
- Passwords for sudo, ssh and git: when an agent's command needs one, a card in the chat asks you for it, and your answer goes straight to that program. The agent, the model and the saved chat never see it, and it is never stored. A login command that opens a browser, such as `gh auth login --web`, shows a card with the link to open.
- Videos and audio files an agent names in a reply, such as a finished render, play right in the chat, with their size and a Download button. Only files inside the chat's folder are served.
- A friendlier first run. The new-chat screen asks "What should we work on?", offers starter ideas and picks Zumi Bot for you. Model, mode and effort fold into one Options chip until you change one, and each mode says in plain words what it does. A chat no longer needs a folder: "Fresh folder" makes one for it. If Send can't go yet, pressing it says why instead of doing nothing.
- The rail shows each icon's name under it, the Usage ring is labelled, and the token settings in Settings › General sit under a folded Advanced section.
- Phones: bigger tap targets, 40 to 44 px.
- The desktop app's own windows (connect, Sync, errors) match the app's look. An error page offers to fix a wrong address or port in place, and the add-server form gets Cancel and closes with Esc.
- The docs at docs.zumibot.run look like the app, with sharper screenshots you can zoom, versions for phones, and easier-to-read text.
- The folder picker now opens above other dialogs, such as the pack install dialog, instead of behind them.
- A chat title with an emoji no longer makes its sidebar row taller than the others.

## v0.3.0 — 2026-11-29

- Night Shift: give task cards a priority, an agent and a folder, set a window such as 01:00 to 07:00 and a budget, and agents work through the board while you sleep, highest priority first, a few at a time, each in its own copy of the project. A finished card gets a pull request and a failing check goes back to its agent. In the morning one report in the Inbox (and on Telegram, if you connected it) says how the night went, with a **Retry** button on each card. Night Shift never merges anything. Open it with the moon button in the board's head.
- Mission Control: one screen that looks like a small office floor, with an office for each agent, a meeting room for each running group chat, and what each turn has cost so far. You see at a glance who is working, who is asleep and who is waiting for you. Open it from the rail or Ctrl+K, or pop it out to a second monitor.
- Council mode: a group room where every message runs one round. Each member answers on its own, then critiques the others' answers without knowing who wrote them, and a final answer is written from all of it, with the points they disagreed on. It works best with members on different engines.
- Share your screen: an agent can now ask to look at your real screen. A card in the chat says why, and you approve every look with a click. You pick a window or the whole screen once; while the reply runs, each later look is one click on Allow. A window is shared the moment you click; a whole screen counts down 3 seconds first, so you can switch to the right app. The agent gets one picture, never control, and ZumiBot does not save it. You can stop sharing at any time. It works in a browser and in the desktop app, but not on a phone.
- Eight ready-made agent packs in the gallery and on zumibot.run/packs: code review, bug fixer, repo caretaker, research desk, morning brief, video maker, content studio and software engineer. Each is imported with the same review as any pack.
- Sidebar submenus stay open while you move the pointer diagonally towards them, so crossing another item on the way no longer closes them.
- Task cards look cleaner: more room between lines, a rounder status pill and a bigger title.

## v0.2.1 — 2026-11-29

- `/later`: type `/later 9am check CI on this PR` and the chat gets that message at that time, as if you had typed it then, and the agent gets to work. It reads times like `9:30pm`, `tomorrow 9am`, `mon 9am` or `in 2h`, up to 30 days ahead. Waiting messages show in a **Later** list above the message box, where **Send now** sends one at once and **×** cancels it.
- Say "Hey Zumi" to start a voice request on your computer: with **Live listening** on (in Settings › Island & startup, or the tray menu; it is off until you turn it on), the desktop app hears the wake phrase and opens the voice popup, so you can speak your request without touching the keyboard.
- Agent Coach: your agents can now learn from your corrections. After a chat goes quiet, ZumiBot reads the times you corrected an agent, such as "no, use pnpm", and suggests a short rule for the agent's instructions, its memory or a `CLAUDE.md`. Each suggestion waits in the Inbox as a before-and-after; nothing is written until you press **Apply**, and you can undo it for a day. It is on by default, with a switch for each agent in Agent Studio.
- Paste a long text, more than about 4 KB, into the message box and it is attached as `pasted.txt` instead of filling the box, so the box stays small and the agent still gets the whole text. Shorter text pastes as before.
- Diagrams in a reply now have a **Fullscreen** button. It opens the diagram over the whole window: scroll or pinch to zoom, drag to pan, and press `0` or double-click to fit it again. **Download SVG** and **Download PNG** save the diagram as a file.
- A tone when a card is waiting: turn on **Tone when a card is waiting** in Settings › Notifications › Sound and an open ZumiBot tab plays a short chime whenever an approval or a question starts waiting. It is off by default and applies only to the device you set it on. **A different tone per agent** gives each agent its own pitch, so you can tell who is waiting without looking.
- Split view: on a wide window (1200 px or more), right-click a chat in the sidebar and choose **Open in split view** to show a second chat beside the open one, so you can follow two agents at once. Each side has its own message box and side panel. **×** in the right chat's header closes it, and it comes back after a reload until you close it.

## v0.2.0 — 2026-11-29

- The desktop app can now keep several servers, such as this PC, a VPS and a Mac, open in one window. A server rail on the left switches between them with a click or Ctrl+1 to Ctrl+9 (Cmd on a Mac), shows what waits, replies or is new on each, and the first server in the list is home: its Inbox also shows what waits on the other servers, so you answer them there. With one server the window looks as before, except that a Local view that fails to load now retries on its own.
- Share an agent as one file: in Agent Studio's More menu, **Export pack…** saves the agent with the skills, workflows and routines you pick as a `.zumipack`, and **Import agent pack…** in the New menu (or dropping the file on the agents list) shows everything in it that would run before anything is installed. Your keys and other secrets are never in a pack.
- zumibot.run/packs is the new home for ready-made agent packs, coming soon: each pack will get its own page that shows everything it contains, imported in ZumiBot with the same review as any pack.

## v0.1.5 — 2026-11-28

- Make repeatable: when a finished chat did something you will want again, choose **Make repeatable** above the chat or in its menu in the sidebar, and Zumi Bot turns it into a slash command, a skill, a routine or a workflow, or picks the one that fits. What stays the same is kept, and what would change next time, such as a pull request number, a link or a date, becomes a parameter.
- Turn X-ray: choose it beside an agent's message to see that reply as a timeline, with every model request, tool call, subagent and approval wait, plus the time, tokens, cache share and cost of each step. It works on a reply that is still running too.
- Recall: in Agent Studio, an agent can now look up earlier chats when you ask about something said before, such as "what did we decide last week?". Choose **Own chats** or **This folder**; it is off by default, and the agent can only search and read those chats, never change them.
- Hold Ctrl (Cmd on a Mac) and click a chat or room, click it with the middle mouse button, or choose **Open in new window** from its menu to open it in a window of its own, in the desktop app and in the browser. In the desktop app that window can stay on top of your other windows.
- Sync now keeps only your agents, skills, agent memory and plugins the same on your computer and your server by default, without restarting anything. Tick **Sync with chats and projects** to merge chats and the rest too, as before.
- Sync stops early with a clear message when the server folder it is given has no ZumiBot server in it.
- When an agent changes into another folder and runs git there, the Allow card now offers the git parts as `git -C <folder>`, which Auto mode can allow, and tells the agent to run git that way. If the agent still uses `cd`, the card's **Ask to use git -C** button asks it again.
- Each routine in the Routines list now has an On/Off switch, like workflows, which applies at once, and a routine's menu matches a workflow's.

## v0.1.4 — 2026-11-27

- A message you send into a running reply now gets its own short line confirming it, such as "Got it, I'll get only the unread notifications.", right under your message, so you see the agent took it before it carries on.
- The line confirming your message now reads the agent's last reply too, so a short answer, such as picking one of the choices it offered, is confirmed as an answer to its question rather than taken as a new request.
- A skill, command or plugin you add outside ZumiBot, in your Claude Code folder or in a chat folder's own `.claude` folder, joins the slash menu of open chats within a few seconds, with no restart.
- Suggested replies now show in the chat itself, right under the agent's last reply and lined up with it, instead of sitting over the message box.
- On a card, the assignee menu now opens above everything, so the comment box no longer hides part of it.
- ZumiBot's license is now MIT with the Commons Clause: anyone may use, change and share it, and the one thing it rules out is selling it. If ZumiBot saves you time, you can sponsor it at zumibot.run/sponsor, also reached from Settings › About and the desktop app's tray menu.

## v0.1.3 — 2026-11-26

- While an agent replies, Enter now sends your message into the reply that is running: the agent reads it at its next step and carries on with it, without stopping. Ctrl+Enter (Cmd+Enter on a Mac), or holding Send, lines it up in the Tasks list for after the reply, as Enter did before. If the reply stops before the agent reads your message, it moves to the top of the Tasks list, so nothing is lost. This works in single chats with Claude agents; in group rooms and with other agents, a message sent while the agent works still joins the Tasks list.
- When an agent makes a git worktree of its own and works there, the git chip and the Changes panel follow it and show that worktree's branch and changes. Since start lists everything since the agent made its branch, so you still see its work after it commits.
- Suggested replies stay above the message box while you type your own answer, until you send. Choosing one sends only that choice and leaves what you typed, your files and your quote in the box.
- In the processes panel the dot is green only while a process runs, red when it failed and gray once it ended any other way, so a finished run no longer looks stuck.
- A forked group room now sits right under the room it came from, in the same section of the left column.
- On a phone, typing in the browser panel is smoother: tap a field to type in it, the page keeps that field in view above the keyboard, and Enter submits as usual.
- On a phone, dropdown menus no longer pop the keyboard open, and the status menu stays next to its button when the keyboard opens.
- On a phone or in a narrow window, the pickers under a new chat's message box stay on one row, and the agent shows only its icon there.
- docs.zumibot.run links now show a preview picture when you paste them in Slack, X, iMessage or LinkedIn.

## v0.1.2 — 2026-11-25

- One-line shell commands in an agent's reply get a Run button. Choose it and ZumiBot runs the command in the chat's folder; when it ends, the agent gets the command and its output and carries on. You can follow or stop each run in the processes panel, and every run is in the audit log.
- Suggested replies: when a reply asks you to choose or confirm, the choices show as buttons above the message box, with a line on what the agent did and the question it asks. A single likely answer, such as "Yes, commit it", waits in the empty message box: press Tab to use it. Switch them off in Settings › General.
- The slash menu now lists what the agent's own engine can run: Claude Code commands and skills for a Claude agent, Codex skills for a Codex agent.
- When Auto mode refuses a command that first changes into another folder, the Allow card can allow that folder too, so the agent may read it and change into it. Your home folder and folders near the top of the disk are never offered.
- In Agent Studio you can add a remembered rule by hand: the start of a Bash command, or a folder the agent may read and change into.
- When the only part of a refused command still blocked is one no rule can allow, such as python3 writing a file, the Allow card names that part instead of offering a button that would not help.
- A chat waiting for a usage limit to reset now continues first, before a background process wakes its agent.
- The expanded browser panel no longer slips under the sidebar and header, so its restore button and address stay in view.
- zumibot.run links now show a preview picture when you paste them in Slack, X, iMessage or LinkedIn.

## v0.1.1 — 2026-11-23

- When a card comment mentions an agent, the agent's chat now shows your comment with the card above it (its status, title and a link back to the card) instead of a long block of text. Full prompt still shows everything the agent read.
- A card comment now asks only the agents it is addressed to: "thanks @a" asks nobody, and "ask @b to check" leaves @b alone. The comment posts at once while ZumiBot picks who to ask.
- In group rooms, the Thinking line sits where the Working line does, so nothing jumps sideways between the two.
- On a phone, a workflow run's step header wraps, so a long step name keeps its own row and the step number and time never split.
- The routine editor's Save button, and Ctrl+S, stay off until you change something, as in the workflow editor.
- In the desktop app's island, agent icon tooltips are no longer cut off at the window edge.

## v0.1.0 — 2026-11-22

The first ZumiBot release.

- Chat with your Claude Code agents one at a time, or bring several into a group room where a moderator picks who answers next.
- Approve or deny each tool an agent wants to use, right in the chat, with plan, accept-edits and ask-every-time modes.
- Routines and workflows run agents on a schedule, from a webhook or by hand, with approvals, conditions and loops on a canvas.
- An encrypted vault for logins, cards and keys, filled into forms without sending the agent the password or card number.
- Voice requests, to-dos and cards, message search, chat export, usage and spend caps, and a files panel with restore.
- Pick one of 20 icon shapes and a color for each agent in Agent Studio.
- Use it from any browser through your server, on your phone, or with the desktop app for Linux, Windows and macOS (a preview for Apple silicon and Intel Macs). The desktop app runs ZumiBot right on your computer or connects to your server.
- Install it on your own server with the install script, or with Docker on Intel and ARM machines. The installer checks each release against its signature before anything runs.
- ZumiBot updates itself. It checks for new versions on its own, shows a notice when one is out, and Settings › About can install it and roll back.
- The website at zumibot.run offers the desktop app for your system and the steps to install ZumiBot on your own server, and docs.zumibot.run has guides for every part of the app.
