# Terminal input

**Goal.** An agent's Bash command has no terminal (the CLI runs it with no tty), so `sudo` failed with "a terminal is required", git and ssh could not ask for a password, and a login command that opens a browser opened nothing the user could see. Now those programs ask the user through a card in the chat, and the answer goes straight to the program: the agent, the model, the stored chat and the logs never hold it.

## How it works

The standard hooks those programs already have, pointed at one helper:

| Env | Set to | Who calls it |
| --- | --- | --- |
| `SUDO_ASKPASS` | `<dir>/askpass` | sudo 1.9 calls it by itself when there is no terminal (no `-A` needed) |
| `SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE=force` | `<dir>/askpass` | ssh (OpenSSH 8.4+), also under git |
| `GIT_ASKPASS` | `<dir>/askpass` | git's HTTPS username and password |
| `BROWSER` | `<dir>/browser` | `gh auth login --web`, `az login`, `gcloud auth login`, Python's `webbrowser` |

`<dir>` is the IPC's private `/tmp/cb-i-*` folder (0700). The two scripts there (0700) `exec` the server's node (`ELECTRON_RUN_AS_NODE=1` under the desktop shell) on `inputHelper.mjs` with `ask` or `link`: the programs exec a path, never a command line. Each attempt also gets `ZUMIBOT_INPUT_CAPABILITY` and `ZUMIBOT_INPUT_IPC` (a token bound to `{chatId, turnId, agent}`, revoked when the attempt ends, both in `privateValues`). Env only: no tool and no MCP server.

**Which runs.** `inputable` in `ChatService`: the runs the screen share gets (single chats and room members the user drives; never a routine, workflow, asked run, Zumi Bot or Compact), on the Claude engine only, and only with isolation `off` (a sandboxed or contained agent's Bash cannot reach the host socket, and sudo cannot raise a sandboxed process anyway). Windows gets none (`createInputApplication` returns null). Background processes and the Run button still get stdin `/dev/null` and no helper env: they run outside a turn, so there is no attempt to show a card in.

**Helper** (`inputHelper.ts`). `ask <prompt>`: reads its parent process (`inputParent.ts`): Linux `/proc/<ppid>/{exe,comm,status,cmdline}`, macOS `ps`. `programOf` accepts only sudo with effective uid 0 (sudo runs as root, so its exe link is unreadable and is known by name and uid, which no user process can fake), or a root-owned `ssh`, `git-remote-http` or `git-remote-https` executable. Plain `git` is refused, because `git credential fill` prints the answer to whoever ran it. Anything else exits 1 with no card. The program and its command line (`sudo apt install jq`) come from the parent, never from the helper's arguments. On an answer it prints the value and a newline and exits 0; on cancel, expiry, interruption or any error it exits 1 and prints nothing, and the program reads that as no password. `link <url>`: a card when `inputLink` accepts the URL (http or https, no user info, up to 2 048 characters), exit 0; otherwise exit 1.

**Server.** `inputIpc.ts` (the screen IPC's framing, auth and cancel, `ipc/lineIpc.ts`) and `InputRequests` (`inputRequests.ts`, built like `ScreenRequests`). A prompt is a pending `InputRequest` (`shared/src/terminalInput.ts`): `kind` `secret` (sudo always, or a prompt that names a password, passphrase, PIN, token or code) or `text` (a username, a host key's yes/no), the cleaned prompt (300 characters), the program and command (300). It waits up to 10 minutes (`INPUT_WAIT_MS`), at most 3 at once per turn. The helper's socket closing (Bash's timeout, Stop) aborts it as `interrupted`. A link is a card with status `link` and nothing to answer.

**Card.** Chat item `input-request` (`InputRequestCard.tsx`, pure parts in `state/terminalInput.ts`): "sudo needs a password for a command @agent ran", the command, the prompt over a masked field with Show, Send and Cancel, and a note that the answer goes only to the program. Ended: "Sent to sudo.", "Cancelled…", "Nobody answered in time.", "The command ended before an answer." A pending card counts as waiting wherever vault and screen cards do: `pendingOf`, the `approvals` push, the badge and notification, `liveState`, council rounds, `pendingFromItems`; a crash, a fork or the end of the attempt (`closeInputCards`) leaves it `interrupted`; `release` calls `inputStopChat`; a channel says the agent is waiting with a link to ZumiBot, never the card. `input:answer (chatId, requestId, value | null)` answers only a prompt pending for that very chat (false otherwise), checks `inputValueError` (one line, no NUL, 4 096 characters) and quotes the value in no error. The card clears its field once sent.

**Prompt.** `INPUT_SYSTEM` (`inputPrompt.ts`), fixed text after `SCREEN_SYSTEM`, only when `inputable()`, and in the Claude side base under the same rule (`sideScreenable` and isolation `off`), so the prompt cache holds: run sudo, ssh and git as usual, never `-S` or a password typed into the chat, give the Bash call up to 10 minutes, links show as a card, a cancel means no password (no retry loop), other interactive prompts still get no input.

## Honest limits

- A speed bump, not a wall. The agent runs as the server's user and can read the capability from its env, so it can open a card itself and claim any prompt over the socket. The card's program and command are checked only by the helper. A prompt-injected agent could fake "sudo needs a password", just as a script in a terminal can fake sudo's prompt. Read the command on the card before you type.
- The answer reaches the program and nothing else ZumiBot keeps. A program that echoes it (some ssh hosts, a bad script) puts it in the Bash output, which the agent reads and the CLI's session log keeps. It is not scrubbed.
- Only the parents above get a card. macOS Homebrew's git or ssh are not root-owned, so they get none (use the system ones). Other interactive prompts (apt's yes/no, wizards) still get EOF.
- Commands launched through the Run button or as background processes get no helper; `RUN_SYSTEM` still sends those to the user's terminal.

## Tests

`shared/tests/terminalInput.test.ts` (rules), `backend/tests/core/inputRequests.test.ts` (waits, statuses, limits, the answer never in a card), `inputParent.test.ts` (`programOf`, `/proc` on Linux), `inputHelper.test.ts` (builds the helper: script quoting and modes, the socket answer, `$BROWSER` link and refusal, a non-sudo parent refused with no card, a disposed turn), `frontend/tests/terminalInput.test.ts` (card text, pending count). sudo 1.9.15 calling `SUDO_ASKPASS` with no terminal was checked by hand; the real sudo-to-helper path has no automated test, since it needs sudo on the test machine.
