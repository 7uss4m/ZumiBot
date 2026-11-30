---
title: Passwords and login links
description: Answer sudo, ssh and git prompts and open login links from commands an agent runs, without the agent seeing your password.
sidebar:
  order: 15
---

Commands an agent runs have no terminal, so there's nowhere for them to ask you a question. When one of these programs needs you, ZumiBot shows a card in the chat instead:

- **sudo** asks for your password.
- **ssh** asks for a key's passphrase, a password, or whether to trust a new host.
- **git** asks for a username or password for an HTTPS remote.

The card says which program is asking and shows the command it is running, for example `sudo apt install jq`. Type your answer and choose **Send**, or choose **Cancel**. A password field hides what you type; choose **Show** to check it.

Your answer goes straight to the program. The agent never sees it, and ZumiBot doesn't store it in the chat or write it to a log. If the password is wrong, sudo asks again with a new card.

## Login links

When a command opens a browser to sign you in, for example `gh auth login --web`, `az login` or `gcloud auth login`, the link shows up as a card. Open it, finish signing in, and the command carries on.

## What to know

- **Read the command before you type.** The card shows what will run with your password. If it isn't something you asked for, choose Cancel.
- **A card waits up to 10 minutes.** The command usually times out sooner. If nobody answers, or you cancel, the program acts as if no password was given, and the agent tells you.
- **Only these programs.** Other prompts, such as an installer's yes/no, still get no answer. The agent should use a non-interactive flag or ask you to run the command yourself.
- **Not everywhere.** Cards appear in chats and rooms you're in, on Linux and macOS servers. Routines, workflows, sandboxed agents, Codex agents, the [Run button](/chatting/run-button/) and background processes don't get them.
- **On macOS**, only the system's own `git` and `ssh` count. Homebrew's versions get no card.
