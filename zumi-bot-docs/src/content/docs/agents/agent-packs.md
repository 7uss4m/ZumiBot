---
title: Share an agent as a pack
description: Export an agent with its skills, workflows and routines as one file, and import a pack from someone else after reviewing everything in it.
sidebar:
  order: 6
---

An agent pack is one file, ending in `.zumipack`, that carries an agent to another person or another machine. It holds the agent and, if you choose, the skills it uses and the workflows and routines that run it. Whoever opens it sees a review of everything inside before anything is installed.

## Export a pack

1. **Open the agent** in [Agent Studio](/agents/agent-studio/), choose the **⋯** button, then **Export pack…**. The pack is made from the saved agent file. If you have unsaved changes the dialog says so, and they are not in the pack.

2. **Name the pack** and, if you like, add a short description (up to 300 characters). The name is also the file's name.

3. **Tick what to include.** **Skills** lists your own skills. **Workflows** and **Routines** list the ones that use this agent. If a workflow or routine uses other agents, or calls another workflow, those come along, and the dialog says "Also adds" with their names. Anything that cannot go in a pack is greyed with the reason.

4. **Look at the key names.** If your agent uses saved keys, the dialog lists their names under "Key names the importer will be asked for". Only the names are shared. A key your agent file refers to has to stay; a key that was only granted to the agent can be unticked.

5. **Read "What you are sharing".** This is the same list the other person will see, with the exact commands, hooks and servers. Look for anything private. If your home folder or user name appears somewhere, the dialog lists the files so you can change them first.

6. **Choose Download.** The file is saved like any other download.

### What is in a pack, and what is not

In a pack: the agent file with its commands, hooks and servers, the skills you ticked with their files, and the workflows and routines you ticked.

Never in a pack: the values in your Vault, your agent's memory, remembered approvals, isolation settings and your chats.

Secrets are only blanked in two places: the values under `env` and `headers` of the agent's own servers, and the headers of HTTP steps whose name looks like a credential (token, key, secret, password, auth or cookie). There only a reference to a Vault key stays, never its value. Everything else goes into the pack as written: command arguments, hook commands, URLs, HTTP bodies, prompts, skill files and comments. Check those yourself in "What you are sharing". As a last safety net, if a value saved in your Vault is found anywhere in the file, the export stops and names the file. Very short values, and a password that is one plain word of under 12 letters, are not checked: they would match ordinary text in every agent. If your Vault cannot be opened, the dialog warns that the pack was not checked for saved secrets, so look through the list yourself.

Things that only make sense on your machine, such as folders, chats, email accounts and HTTP keys, are replaced by a name the importer fills in. A workflow's folder shows only as the folder's last name. A group-room step that used a saved room is shared with its members instead, and its section in the left column is not kept.

## Import a pack

1. **Choose New** in the left column, then **Import agent pack…**, and pick the file. You can also drop a `.zumipack` file on the list of agents. Nothing is written yet.

2. **Read the review.** It starts with a warning: hooks, MCP servers and skills run commands on this machine, so only install packs you trust. Open each agent, skill, workflow and routine to see what it does: the tools an agent may use, its commands and prompts, each hook and server with its exact command, the files of each skill (and which of them run as programs), and the steps of each workflow. An HTTP step shows its address as written, the names of its headers and whether it sends a body. The prompt of every step that runs one is there to open; a Chat step posts its prompt in the chat you pick as if you had typed it.

3. **Tick what you want.** Everything starts ticked except step rules and network access, described below. Unticking something that another item needs unticks that too, and a line says which.

4. **Fill in the choices.** If an agent with the same name exists, give the new one another name. If you already have a skill with the same name, tick **Replace mine** to swap it (yours goes to the Trash), or leave it to skip the pack's. Pick a folder for each one the pack uses with **Pick…**. For **Keys**, **HTTP keys**, **Chats** and **Email accounts**, choose one of your own, or leave **None**: nothing is given away by default. A server that needs a key you left at none is skipped when it runs. Under each choice the review says where it goes: for a key, which agent reads it and from where (an MCP server, a remote endpoint's sign-in, or only the pack's word that the agent reads it as an environment variable); for an HTTP key, which HTTP step sends it and to which host; for a chat, the prompts posted there. Picking a key gives that agent's tools, hooks and skills its value, so choose with that list in front of you.

5. **Choose Install.** It stays off until everything required is filled in, and any reason it is off is listed above the button. If something fails part-way, whatever was written is undone. When it finishes, the main agent opens in Agent Studio.

### What the review protects you from

- **Hooks and servers are shown with their exact command** and have a box each. Untick any you do not want.
- **Workflows and routines are installed switched off.** Turn them on after you have checked them.
- **Step rules are not on.** A pack can carry tool calls a step lets through without asking you. Each one is shown and unticked, so the step still asks first unless you tick it. The same goes for an HTTP step that may reach your own machine or network.
- **A pack cannot set an agent's permission mode**, and a remote or ACP agent still asks you to confirm its launch the first time it runs.
- **Some values were blanked** when the pack was made: the values under `env` and `headers` of the agent's servers that were not a Vault reference, and credential-looking headers of HTTP steps. A server marked "needs a value, set it in Agent Studio after install" is waiting for you to fill it in. Other text in the pack, such as arguments, URLs and prompts, is exactly what its author wrote, so read it.

### Limits to know

- **Skills go into `~/.claude/skills`**, so every agent on this machine, and every `claude` you run in a terminal, can load them, not only the agents in the pack.
- **Packs are not signed.** Nothing says who made one, so the review is your check.
- **Make packs with Export.** A file zipped by hand may be refused.
- A pack is at most 25 MB, and a pack you opened but did not install is forgotten after 30 minutes.
- Each import is a fresh copy. Importing again later does not update what you installed.

## Pack gallery

[zumibot.run/packs](https://zumibot.run/packs) has ready-made packs: a code review crew, a bug fixer, a repo caretaker, a research desk, a morning brief, a video maker, a content studio and a software engineer. Each pack has its own page showing exactly what it contains. Download it and import it as described above; you get the same review before anything is installed. Workflows and routines arrive turned off, and the first run asks you to approve the tools they use. Sharing your own packs in the gallery is coming soon.

## Related

- [Agent Studio](/agents/agent-studio/) for the editor you export from.
- [Servers, plugins, skills & hooks](/agents/extensions/) for what hooks, servers and skills are.
- [Vault](/safety/vault/) for the keys a pack asks you to choose.
- [Workflows](/automation/workflows/) and [Routines](/automation/routines/) for what a pack's automations do.
