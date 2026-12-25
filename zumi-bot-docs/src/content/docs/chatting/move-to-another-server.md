---
title: Move a chat to another server
description: Closing your laptop? Send a chat with its worktree and unsaved changes to your VPS, let the agent carry on there, and bring it back later.
sidebar:
  order: 16.5
---

You are about to close your laptop, but the work is not done. **Move to another server** sends the chat to another of your ZumiBot servers, such as your VPS. Its messages, its git worktree and your unsaved changes go along, and the agent carries on there. Later you bring it back the same way.

The chat can be used in one place at a time. While it is away you can still read it here.

## Before the first move

1. **Pair the two servers.** On the server that can be reached over the network, such as your VPS, make a code in **Settings**, **Peers**. Paste it on the other one. See [Ask an agent on another server](/rooms/peer-asks/). Turn on **This server is mine** on both.

2. **Allow moves.** On the server that made the code, open **Settings**, **Peers** and turn on **May move chats here and back** for the other server. It is off by default, because a moved chat brings files that agents then work with.

3. **Have the repository there.** The other server needs its own clone of the repository, on any branch. It also needs the agent and the program it runs on, signed in.

## Move a chat

1. **Wait for the reply to finish.** A chat moves between replies, not during one.

2. **Open the dialog.** Choose the globe at the top of the chat, or right-click the chat in the left column and choose **Move to another server…**.

3. **Read the check.** ZumiBot asks the other server what it has. In red is what stops the move, such as a missing repository. If the repository is there but was not found, type its folder and choose **Check**. The list below names what will be missing there: programs, vault items, MCP servers, skills or installed packages.

4. **Tick ignored files you need.** Files git ignores, such as `.env`, stay behind unless you tick them. They may hold secrets.

5. **Choose Move.** A bar shows how far it is, and **Cancel** stops it until the other server has everything. Then it reads "This chat is on vps", with **Open there** to go on in the browser.

On the other server the chat runs in a worktree of its own, so the files you have checked out there are not touched.

## Bring it back

Open the chat and choose **Bring back…**. The new messages and changes come back into the folder the chat left from. If you changed that folder in the meantime, the chat comes back in its own worktree instead. Nothing is overwritten, and a line in the chat says so.

## Start from the server

You can also start on the VPS and send a chat to your computer. The VPS cannot call your computer, so the chat waits: "Moves to pc when it is online". You can keep using it until then. Your computer collects it when ZumiBot runs there.

- A chat that came from your computer can always go back this way.
- For a chat that was started on the VPS, turn on **Chats there may move here** for the VPS in **Settings**, **Peers** on your computer.

## Tips and limits

- Only ordinary chats with one agent can move. Rooms, chats with Zumi Bot, and chats made by a workflow, an ask, your website or a channel cannot.
- Running processes and terminals do not move. They are stopped, and the check says how many.
- "Allow for this chat" approvals stay behind. The agent asks again on the other server.
- If the folder is not a git repository, only the chat moves and its files stay.
- Submodules, repositories inside the folder and Git LFS files do not travel.
- Chats on engines other than Claude start a new session there. The agent reads the visible messages first.
- If the connection drops at the last step, the bar reads "Checking whether vps has this chat…". It settles by itself when the server answers.
- If the other server is gone for good, choose **Unlock here…** to use the copy you have. Work done there after the move is not in it.
- Both servers need the same version of this feature. If the check says the versions differ, update both.

## Related

- [Ask an agent on another server](/rooms/peer-asks/)
- [Continue with another agent](/chatting/continue-with-another-agent/)
