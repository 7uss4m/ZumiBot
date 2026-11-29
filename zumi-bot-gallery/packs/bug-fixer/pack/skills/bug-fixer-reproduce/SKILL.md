---
name: bug-fixer-reproduce
description: Used by the Bug Fixer agent - procedure for turning a bug report into a reliable, minimal reproduction, and for gathering data when a bug will not reproduce (boundary logging, environment comparison, recent-change review, git bisect in a throwaway worktree). Use when starting to debug a reported bug, before forming theories or changing code.
---

# Reproducing bugs

A bug you can trigger on demand is half fixed. A bug you cannot trigger can only be guessed at. Do not move on to fixing until you have a reproduction, or until the data you gathered points to the cause directly.

## 1. Define the bug
Write it down in this shape before anything else:
- **Steps:** exactly what is done (command, request, click path, input data).
- **Actual:** what happens, with the exact error text.
- **Expected:** what should happen, and how you know (docs, test, previous behaviour, the user).
- **Where:** version or commit, OS, runtime version, environment (local, CI, staging).

If any part is unknown, find it out from logs, the issue, the user, or by trying. A wrong "expected" sends you fixing the wrong thing.

## 2. Reproduce it
Pick the cheapest level that shows the bug:
1. An existing failing test. Run just that test.
2. A new test or a small script calling the code directly.
3. A command line or HTTP request against a local run.
4. The full UI or end-to-end path, last.

Run it several times (an explicit count, with a timeout). A server the repro needs is started detached with a log file and PID, polled until ready, and killed afterwards. Note whether it fails every time, sometimes (a timing or order problem: see the `flaky-tests.md` file in the `reference` folder of the bug-fixer-regression-test skill's directory (find it with Glob if unknown)) or only in one environment.

## 3. Shrink it
A minimal repro makes the cause visible. Cut until nothing more can be removed and the bug still shows:
- Remove input data by halves (delta debugging): half the file, half the rows, half the fields.
- Remove steps, options, middleware, plugins, config flags one at a time.
- Replace real services with the smallest fake that still fails.
- Keep a note of each cut that made the bug disappear: that cut points at the cause.

## 4. When it will not reproduce
Do not guess. Gather data until the bug has nowhere to hide.

**Compare environments.** List what differs between where it fails and where it works:
- Runtime and tool versions (`node -v`, `python --version`, compiler, OS, architecture).
- Dependency versions: lock file differences, a fresh install vs a cached one.
- Environment variables and config files (names and whether set; never print secret values).
- Data: size, encoding, time zone, locale, specific records, empty vs full state.
- Timing and load: CPU count, concurrency, network latency, clock.
- Permissions, file system case sensitivity, path separators, line endings.

**Log at every boundary.** In a system with several components (client → API → service → database, or build → package → deploy), add temporary logging where data enters and leaves each layer: the values going in, the values coming out, the config each layer sees. Run once. The first boundary where the value goes from right to wrong is the failing layer. Then investigate inside that layer only.

**Use what already exists.** Error trackers, server logs, core dumps, CI artifacts, request IDs. Correlate by time and request ID. Find the first error in the window, not the loudest.

**Make it fail more often.** Run in a loop, under load, with a slower or throttled resource, with randomised test order, with a fixed random seed you can replay.

## 5. Check what changed
Most bugs are recent. Before reading old code in depth:
- `git log --oneline -20 -- <paths involved>` and `git log -p --since=<when it last worked>`.
- `git diff <last good>..HEAD -- <paths>`.
- Dependency changes: lock file diff, transitive upgrades, a new major version.
- Config, infrastructure, data or feature flag changes around the time it started.

## 6. Bisect a regression
When a known good commit exists, let git find the bad one. Never bisect in the user's checkout: it would move their branch and their uncommitted work.
1. Make a throwaway worktree: `tmp=$(mktemp -d)` and `git worktree add --detach "$tmp" <bad>`. Work only there.
2. Write a check script outside the repo that runs the repro with a timeout and exits `0` when good, `1` when the bug shows, and `125` for any failure that is not the bug itself (build break, missing dependency, timeout). It never installs dependencies without the user's OK.
3. Verify it: bad on the bad commit, good on the good one. A wrong check script bisects to a random commit.
4. In the worktree: `git bisect start <bad> <good>` then `git bisect run <script>`.
5. Read the first bad commit's diff: the cause is usually in it, but it may only expose an older bug.
6. `git bisect reset`, then `git worktree remove --force "$tmp"`, even after an error.

If old commits cannot build without installing dependencies, stop and report the suspect range from `git log <good>..<bad> -- <paths>` instead.

For flaky bugs, make the script run the repro several times and call it bad if any run fails.

## Done when
- One command or test shows the bug reliably, and it is as small as you can make it, or
- You have data that names the failing component and the input or condition that triggers it.

Temporary logging or a scratch test inside the repo is fine while investigating. Remove all of it before you finish and check that `git status --porcelain` matches the baseline you took at the start.
