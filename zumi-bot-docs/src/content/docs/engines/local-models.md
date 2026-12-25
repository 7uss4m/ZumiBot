---
title: Local models
description: Run an agent on Ollama or LM Studio, on your own machine, with chats that are never sent to a hosted model.
sidebar:
  order: 4
---

A Local agent runs on a model on your own machine, through Ollama or LM Studio. There is no token bill, and ZumiBot does not send its chats to Claude or any other hosted model.

Small models are good for chat and simple cards. Expect them to struggle with long work that needs many steps.

## Before you start

- Install [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) on the computer that runs your ZumiBot server, and download a model. ZumiBot does not install or start either one.
- Keep Claude Code installed and up to date. ZumiBot uses it to run the model, and your other agents still need it.
- Raise the model's context. Ollama starts at about 4,000 tokens on many computers, which is too small.

| Context | What works |
| --- | --- |
| Under 8,000 tokens | Nothing: the message is refused |
| 8,000 to 32,000 | Chat only |
| 32,000 or more | Chat and simple cards |
| 64,000 or more | Best for longer cards |

In Ollama, set the context length in its settings, or start it with `OLLAMA_CONTEXT_LENGTH=32000`. In LM Studio, set **Context Length** when you load the model.

## Set it up

1. Start Ollama, or the server in LM Studio.
2. Open **Settings**, **Local models**. Pick **Ollama** or **LM Studio** to fill in the address, then **Save**. Add a token only if your server asks for one.
3. Press **Test**. It lists your models and the context of each loaded one.
4. Open an agent in [Agent Studio](/agents/agent-studio/) and set **Engine** to **Local**.
5. Pick the model, then what the agent can do: **Chat only**, or **Chat and simple cards**. The second gives it file and command tools, and it asks before it uses them.

Lower on the same page, **Ollama server** and **Ollama models** let you start and stop Ollama, pull a recommended or custom model, and unload one from memory, without a terminal. **Local speech runtime** sets up offline speech-to-text and read-aloud for Live Voice.

If an agent file still says `provider: ollama` (from an older version of this fork), it now runs as a Local agent. Open it in Agent Studio and pick one of your installed models.

The address must be on the same machine as the ZumiBot server. The first reply can take a few minutes on a computer without a graphics card, and the chat says that the model is reading until it starts. **Chat only** is faster, because the model has no tool instructions to read.

## What private means

A chat with a Local agent is private for good. If you later move the agent to another engine, the old chat stops there, and you start a new one.

Some features need a hosted model, so they are off in a private chat:

- AI titles and **Rename with AI**, suggested replies, catch-up, **Rewrite** and the diff tour
- Voice input and read-aloud
- `/btw` side questions and **Continue on**
- Opening a pull request from the chat, guest invites and shared pages

Other agents can't read the chat either, and only you can start one: Local agents can't join rooms, routines, workflows, Autopilot, Night Shift or Telegram and Slack. Search, export and archive work as usual.

## What private does not cover

- **The task board is shared.** Your other agents can read a card's title, notes and comments, even when a Local agent works on it.
- **Commands you approve can use the network.**
- **Chats are files on your disk.** Another agent that may read files there could open them.
- **Your model server decides where it runs a model.** ZumiBot refuses Ollama's cloud models, but it can't tell when LM Studio uses a model on another device.
- **Earlier messages.** If you switch a Claude agent to Local, what you already sent in its chats has already gone to Claude.

## If something goes wrong

| Message | What to do |
| --- | --- |
| Can't reach your local model server | Start Ollama or LM Studio, and check the address in Settings |
| This model isn't installed on your local server | Download it, or pick another in Agent Studio |
| This model's context is too small | Raise it as described above, then load the model again |
| ZumiBot can't read this model's context size | Enter it in Agent Studio |
| Local agents need a newer Claude Code | Update Claude Code |
