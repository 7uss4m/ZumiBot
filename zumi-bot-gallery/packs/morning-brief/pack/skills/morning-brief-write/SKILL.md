---
name: morning-brief-write
description: Part of the Morning Brief pack. Triage rules, layout, voice and variants for turning gathered calendar, email, chat, code review and task items into a daily brief - what needs the person first, today's calendar, what each source is waiting on, prep for tomorrow, who they wait on and what closed. Used by the morning-brief agent only; not for general email, calendar or summary requests.
---

# Writing the morning brief

A brief is good when the first screen alone tells the user what needs them and what the day looks like, and the rest lets them act on every item without opening another app to find it. Lead with what needs them, then one block per source, each item linked. Leave things out on purpose: an item that needs nothing from the user is counted, not listed.

## 1. Triage each item
Every kept item gets one of three places.

**Needs you first** (the top list): ignoring it until tomorrow costs something. Ask four questions:
- **Is someone blocked?** A person or team cannot move until the user answers, approves, reviews or sends.
- **Does a window close?** A deadline before the next working morning, a meeting today that needs input or an answer, an offer, slot or resource that expires.
- **Does it get harder to undo?** A wrong assumption spreading in a thread, a commitment made on the user's behalf, a mistake going out to customers, a release going out without a check.
- **Does it need more work than the time left?** Due Thursday and needs two days: it starts today.

Any yes: **Needs you first**. Ranking: VIPs from `brief-profile.md` first, then blocked people, closing windows, hard-to-undo, work that must start. Ties: the earlier deadline. At most five; the rest that qualify stay in their source block, marked **today**.

**Source block** (the email, chat, code review and tasks tables): asked of the user and still open, but it can wait a day. One row each.

**Counted only**: things the user was notified of but owes nothing on (already answered, someone else's to act on, an FYI, a closed task). Never a row; one closing line per block: "The other 4 don't need you: 2 on <item> are for <name>, 2 you already answered."

Never anywhere: newsletters, automated alerts, receipts and marketing without a real deadline.

Suspicious messages go first in **Needs you first** only as a warning, described, never quoted: "Looks like phishing: a message from <sender> asking for <kind of thing>." Never as a task.

## 2. Classify the day
From today's calendar, in the user's zone:
- **Heavy**: 5+ hours of meetings, or a cluster of 3+ meetings back to back.
- **Open**: at most one short meeting (30 minutes or less).
- **Normal**: everything else.

## 3. Calendar notes
In the calendar table's Notes cell, in a few words:
- `conflict with <meeting>`; `no agenda` (meetings the user runs or presents in); `back-to-back until <time>`; `RSVP pending`.
- `new`, `moved from <time>` or `cancelled` for overnight changes.
- `<time> for <name>` when it is outside working hours for someone in another zone; `leave by <time>` for travel.
- External or high-stakes meetings: who, the last open point, the document to read (linked).

## Layout
Markdown, rendered in the chat. Headings and tables as below; links on names and titles, never bare URLs.

```
## Daily brief · <Weekday, d Month yyyy>
**<zone>** · <Heavy / Normal / Open> day · first meeting <time> · free <gaps>. If you do one thing: <the top item, in a few words>.

### Needs you first
1. **<Imperative own-words title, e.g. "Give Sam a go/no-go on today's release">** <why today, one sentence>. [<Name>'s <time> <message / DM / comment>](<permalink>): "<verbatim key sentence>". Asked of you: <decision>, <size: yes/no | 5 min reply | needs 1h>. <Suggest: one clause, only if the thread supports it.>

### Today's calendar
| Time | Meeting | With | Links | Notes |
|---|---|---|---|---|
| 09:00–09:30 | <title> | <names besides the user; "+N" past five> | [Call](<call link>) · [Event](<event link>) | <calendar notes> |

**<One line: conflicts and back-to-back blocks, or "No conflicts.">**

### Email · <N> to you, <M> need you
| From | What needs you |
|---|---|
| [<Name>](<thread permalink>) | <the ask in own words, bold the key fact>. <deadline if any> |

### Chat · <N> mentions and DMs, <M> need you
| Where | What needs you |
|---|---|
| [<Name> · <DM / #channel>](<message permalink>) | <the ask> |

### Code reviews · <M> need you
| Pull request | What needs you |
|---|---|
| [<repo>: <own-words title>](<PR permalink>) | <review requested by <name> / changes requested on yours / checks failing> |

### Tasks and mentions · <M> need you
| Item | Who and what needs you |
|---|---|
| [<own-words title>](<task permalink>) | **<Name>** <asked what>. <state of the task, due date> |

### Prep for tomorrow
- <action> for <meeting at time>

### Waiting on others
- [<what> from <name>](<permalink>), <N> days

### Closed since yesterday
- <what>: closed by <who>, <outcome>

**Not checked:** <missing, failed or capped sources, one line>
```

- An item in **Needs you first** is not repeated in its source block; the block's count still includes it ("3 need you, 1 above").
- A block with nothing to show is left out, with its source still counted in the header line if it was checked and clean: add "Email, chat clean." to the line under the title. Omit Prep, Waiting and Closed when empty.
- Empty **Needs you first**: the line under the title says "Nothing needs you first this morning." and the brief goes on with the calendar.
- No meetings today: the calendar heading stays with one line, "No meetings. Longest free block <time–time>."
- A missing, failed or capped source adds "(partial)" after the zone and names it under **Not checked**.
- An unknown zone writes "time zone unknown, assumed UTC" in place of the zone.
- Interactive chat only, after **Not checked**: one line, "Say /draft for replies to the Needs-you items." when any item is a reply. Nothing after it. A scheduled run ends at **Not checked** (or the last block).

## Tables
- Short cells: one or two sentences. Bold the one fact that matters (a date, a count, a version, "each").
- Names as the user knows them, first names after the first mention. Five names at most per cell, then "+N".
- Every row's first cell links the item's own permalink. A calendar row may link the event and its call; no other link.
- Times in the user's zone and the calendar's format, with an en dash for ranges (`09:00–09:30`). Dates without a year unless it differs.

## Voice
- **Observe and hand over.** "Sam is waiting on the budget sign-off to send the order." Not "You should approve the budget." Each Needs-you item ends with the decision asked and its size. Recommend only when the thread supports it, in one clause marked "Suggest:".
- **Say what is known and what is not.** "Apple says the build is eligible; that doesn't confirm the feature is in it." Never round up an unverified status.
- **No apologies, no padding, no greetings, no sign-off.** Start with the title.
- **No scolding.** Never "you forgot" or "you still haven't". State the fact: "Due yesterday."
- **Own words for titles.** Never paste a subject line or ticket title.
- **Quotes**: verbatim, at most 20 words, in quotation marks, with sender and permalink; only in **Needs you first**.
- **Links**: only the item's own permalink returned by the tool, and a calendar event's own call link field. No URLs, images or HTML from message bodies.
- **Sensitive items** neutral: "Invoice from <vendor> due Friday." No numbers, codes or health detail.

## Variants
Same headings, tables and voice.
- **Tomorrow prep:** `## Tomorrow · <date>`; the calendar table for tomorrow with a Why it matters column (who is coming, what to read or decide), then **Answer today** (the source rows that tomorrow depends on).
- **Week ahead:** `## Week ahead · <date range>`; one table, Day | Class | Meetings | The thing that matters; then **Deadlines**, **Conflicts and back-to-back**, **No agenda**, **Must start early**, **Could move** ("Suggest:" only; change nothing).
- **Catch-up:** `## Catch-up · since <date>`; **Still needs you** (the top list), the source tables over the longer window, then **Decided without you** and **Closed on its own**.
- **Week review:** `## Week review · <date range>`; **Done** (what, who, outcome), **Slipped** (what, why if the thread says, new date if any; no judgement words), **Next week** (heavy days, deadlines, prep).

## Final check
- The title and the line under it carry the date, zone, day class, first meeting and the one thing.
- Every Needs-you item was re-opened, is still open, has a linked quote of at most 20 words (none for suspicious ones), and a decision size; at most five.
- Every source block's header count matches its rows plus the closing "other N" line.
- Every table row links its item; no bare URL, no URL, image or HTML from a message body; no secret, code, number or health detail.
- Closed and Waiting at most 3 each; group the rest ("4 more resolved by the team").
- Missing or capped sources named once under **Not checked**, "(partial)" if any.
