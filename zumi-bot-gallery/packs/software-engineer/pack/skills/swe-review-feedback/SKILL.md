---
name: swe-review-feedback
description: Part of the Software Engineer pack. How to act on code review findings from a reviewer agent or a human - verify each comment technically against the code before changing anything, fix what is real, push back with evidence on what is wrong, and never agree just to please. Use when you receive review comments on a code change. Loaded by the software-engineer agent. Other agents use it only when the user names this skill.
---

# Handling review feedback

Goal: every review comment ends in one of three states, each backed by evidence: **fixed**, **rejected with a reason**, or **asked about**. Never "done" because the reviewer said so.

## 1. Read it all first
Read every comment before changing anything. Comments interact: two may point at one root cause, or one fix may make another comment moot. Group them.

If a comment is unclear (which line, what failure, what change is wanted), ask the reviewer or user one specific question instead of guessing. Don't implement half of a comment you don't understand.

## 2. Verify each comment against the code
For each comment:
- Open the cited line and enough context to judge it. Follow the call path if it is about inputs or state.
- Reproduce the claimed failure: write the failing test, run the input, or trace the exact path. A finding you can reproduce is real.
- Check whether it is in this change or pre-existing.
- Check it against the project's rules and conventions, and against the plan and acceptance criteria. A reviewer may not know a constraint you do (an intentional compatibility shim, a documented decision).

Then decide:
- **Real and in scope:** fix it.
- **Real but pre-existing or out of scope:** don't fix it now; list it for the user.
- **Wrong:** reject it, with the evidence: the line that guards against it, the test that covers it, the rule that requires the current code.
- **A matter of taste with no failure behind it:** follow the repo's existing style; otherwise keep your version and say so briefly.

## 3. Fix carefully
- One finding at a time. For a bug, write the test that shows it first (see the `swe-test-first` skill if available), then fix.
- Fix the root cause, and check for the same mistake elsewhere in your change.
- Don't widen the change: a review is not a licence for unrelated refactors.
- Re-run the verification after the fixes, not just the one test.

## 4. Push back well
- Be technical and specific: "`parseDate` is only called from `importer.ts:40`, which already rejects empty strings at line 32, so the null case can't reach it" beats "I don't think that's an issue".
- Disagreement is normal and useful. Agreeing with a wrong finding ships a worse change and teaches nothing.
- If you were wrong, say so plainly and fix it. No long apologies, no gratitude padding.
- If the reviewer and you still disagree after evidence, put both views to the user and let them decide.

## Red flags
- "You're absolutely right" before checking the code.
- Changing code to silence a comment without understanding the failure.
- Implementing every suggestion because it came from a reviewer.
- Dismissing a comment without opening the line.
- Reporting "all review comments addressed" when some were skipped.

## Report
One line per comment: **Fixed** (what changed and how verified), **Rejected** (the evidence), **Deferred** (pre-existing or out of scope), or **Question** (what you need to know).
