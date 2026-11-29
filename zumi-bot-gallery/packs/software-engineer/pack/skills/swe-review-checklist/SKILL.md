---
name: swe-review-checklist
description: Part of the Software Engineer pack. Method and checklist for reviewing a code diff against its plan or intent - completeness, correctness, errors, state, compatibility, security basics, tests and fit with the repo - with a concrete failure scenario per finding. Use when reviewing a change before it is reported done or merged. Loaded by the change-reviewer and software-engineer agents. Other agents use it only when the user names this skill.
---

# Reviewing a change

Goal: find the problems this change would ship, prove each one, and nothing else.

## Method
1. **Intent first.** In one sentence, what must this change do? Check it does all of it, end to end. "Half the feature is missing" is the most common serious bug: the server changed but not the client, the setting is read but never written, the new case is handled in one switch but not the other, the migration exists but nothing uses the column.
2. **Learn the local rules.** Read `CLAUDE.md`, `AGENTS.md` or `CONTRIBUTING.md` if present, and two or three files next to the changed ones. A break of a written project rule is a finding; a personal preference is not.
3. **Size.** `git diff --stat`. Generated files, lock files and vendored code: skim for surprises only. Over roughly 800 changed lines, review the riskiest files first and say the rest got a lighter pass.
4. **Hunk by hunk** run the checklist below. For each changed function, open its callers (`rg -n "name\("`) and the functions it calls: most bugs live at a boundary where a contract changed on one side only.
5. **Prove** each suspicion: *this input or state → these lines → this wrong result*. If you can't state it, drop it.
6. **Tests last**, judged against the failures you now know are possible.

## Checklist

**Completeness and plan**
- Every acceptance criterion and plan task is done. Nothing in the diff goes beyond the plan without a reason (drive-by refactors, reformatting, unrelated renames).
- Every item on the plan's "review focus" list is handled.

**Inputs and logic**
- null / None / undefined, empty string, empty list, zero, negative, very large, unicode, whitespace-only.
- Off-by-one: `<` vs `<=`, slice ends, last page of pagination, inclusive date ranges, time zones, DST, end of month.
- Inverted conditions, `&&` vs `||`, truthiness of `0` and `""`, float equality, money in floats.
- A new enum or union value not handled everywhere it is switched on (`rg` the type).

**Errors and resources**
- Errors swallowed (`catch {}`, `except: pass`), or logged and then execution goes on with bad state.
- Missing `await`, unhandled rejections, async callbacks in `forEach`.
- Partial failure without rollback; retries that are not idempotent (double charge, duplicate message).
- Files, connections, locks, subscriptions or timers not released on the error path.

**State and concurrency**
- Check-then-act and read-modify-write without a lock or transaction.
- Caches not invalidated on write, or keyed on too little.
- Out-of-order async responses, stale closures, double submission.

**Data and compatibility**
- Migrations: safe on existing rows and big tables, a default for old rows, deployed before the code that needs them, reversible where the project expects it.
- API, event, stored-data or config contracts changed on one side only; old clients or stored data that will break.
- New env vars or settings without a default, docs or presence in every environment.
- Public interface broken without saying so.

**Security basics**
- Untrusted input reaching SQL, shell commands, file paths, HTML, redirects or deserialization without the framework's protection.
- Missing or weakened auth and permission checks.
- Secrets in code, logs, URLs, error messages or test fixtures.
- New dependency that is unmaintained, unneeded or pulled from an odd source.

**Rollout and performance**
- Risky or user-visible behaviour behind a flag where the repo uses flags; both flag paths work; the default is safe.
- Schema or API changes deployable in steps (expand → migrate → contract) and undoable.
- Performance at scale: N+1 queries, unbounded queries or reads, missing pagination or indexes, work inside hot loops.

**Docs**
- README, docs, changelog, `.env.example`, API schema or generated types left stale by the change.

**Observability**
- New failure paths that fail silently, or log so much they hide real problems.

**Tests**
- New behaviour and its failure path are tested.
- The test would fail if the change were reverted (a test that can't fail proves nothing).
- No asserting on a mock's own return value, no test without an assertion, no snapshot updated blindly, no test rewritten to match wrong behaviour.
- No flaky ingredients: real time, randomness, network, order dependence, sleeps.

**Fit**
- Duplicates a helper, component or pattern the repo already has.
- Names, layout and error handling match the neighbouring code.

## Don't report
Formatting and style a linter would catch, taste-only opinions, hypothetical bugs with no reachable path, and "consider adding a comment".
