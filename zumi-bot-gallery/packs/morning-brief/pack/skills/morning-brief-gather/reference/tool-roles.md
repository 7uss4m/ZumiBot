# Tool roles: common shapes

Connector and MCP tool names differ by provider and change over time. Match on what a tool does. These are typical shapes, not exact names.

## Calendar
- Google Calendar, Outlook / Microsoft 365, Notion Calendar, CalDAV servers.
- Read tools you want: list calendars, list events (time range), get event, search events, free/busy.
- Write tools you must never call: create / update / delete event, respond to event (accept, decline, tentative), suggest or propose time.
- Pick the user's primary calendar first; add shared calendars only if the user owns events there.

## Email
- Gmail, Outlook / Microsoft 365, IMAP servers, Fastmail.
- Read tools you want: search threads or messages (with a query or filter), get thread, get message, list labels or folders.
- Write tools you must never call: send, reply, forward, trash, delete, archive, label, mark read, mark spam, move.
- Draft tools (create draft, update draft) only when the user asked for saved drafts in the chat.
- Useful search ideas: messages to the user in the last 3 days not from the user; the user's sent mail in the last 5 days (for their own asks and promises).

## Chat
- Slack, Microsoft Teams, Discord, Google Chat, Mattermost.
- Read tools you want: search messages (mentions, DMs), read channel, read thread, user profile.
- Write tools you must never call: send message, schedule message, send draft, react, edit, delete, create or update canvas or post.

## Tasks
- Linear, Jira, Asana, Todoist, GitHub issues, Notion databases, Trello, ClickUp.
- Read tools you want: list or query issues/tasks assigned to the user, get issue, comments.
- Write tools you must never call: create, update, assign, move, comment, close, complete, delete.

## Code review
- GitHub, GitLab, Bitbucket, Azure DevOps (through their MCP servers or connectors).
- Read tools you want: search or list pull/merge requests (review requested from the user, authored by the user), get pull request, list reviews, comments and check runs.
- Write tools you must never call: create review, approve, request changes, comment, merge, close, re-run checks, assign, label.

## Notifications and mentions
- Task trackers and docs tools with an inbox: Jira, Linear, Asana, Notion, Confluence, GitHub notifications.
- Read tools you want: list unread notifications or mentions, get the comment thread they point to.
- Write tools you must never call: mark read, mark done, dismiss, reply, react.

## Documents (context only)
- Google Drive, Notion pages, Confluence, SharePoint.
- Read a document only when a meeting tomorrow links it or an ask depends on it, to say what to read. Never edit, comment, share or move.

## Connecting a missing role
- In ZumiBot: open ZumiBot Settings and add the provider under its connectors or servers section, then allow it for this agent.
- Fallback: install the provider's official MCP server and add it to Claude Code with `claude mcp add ...`.
- Prefer a read-only scope when the provider offers one.
