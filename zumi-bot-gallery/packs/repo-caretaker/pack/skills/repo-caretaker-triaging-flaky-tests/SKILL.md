---
name: repo-caretaker-triaging-flaky-tests
description: Method used by the Repo Caretaker pack for flaky tests and suite health - find pass-on-rerun failures, measure the failure rate, classify the cause (order, time, async race, network, shared state, resources), quarantine with a tracking note instead of deleting, fix the root cause. Load only when the Repo Caretaker agent or the user asks for it by name.
---

# Triaging flaky tests

Goal: for each flaky test, a measured failure rate, a named cause with evidence, and a fix that removes the cause. Never a deleted test, never a longer sleep.

## 1. Find candidates
- CI history, when `gh` works: `gh run list --status failure --limit 50 --json databaseId,headSha,name,conclusion`, then `gh run view <id> --log-failed`. A test that failed on a commit and passed on a rerun of the same commit is flaky by definition.
- Runs that passed only on a rerun: `gh run list --limit 100 --json databaseId,attempt,conclusion,headSha` and keep `attempt > 1` with `conclusion` success; their first attempt's failed tests are candidates.
- Test reports in the repo or CI artifacts (JUnit XML, retry plugins' output).
- Retry markers already in code: `retry(`, `@flaky`, `pytest.mark.flaky`, `jest.retryTimes`, `test.describe.configure({ retries`, skipped tests with a "flaky" comment.
- The user's list, if given.

## 2. Measure
Rerun each candidate in isolation, N times, with the repo's test runner. Start with N = 20; go to 50 for a rate under 5%. Stay within budget on a scheduled run.

| Runner | Repeat one test |
|---|---|
| Jest | `npx jest --ci -t "<name>" <file>`, run 20 times |
| Vitest | `npx vitest run <file> -t "<name>" --retry=0`, run 20 times |
| pytest | `pytest <file>::<test> --count=20` (pytest-repeat) or a loop; `-p no:randomly` to fix order |
| Go | `go test -run '^TestName$' -count=20 ./pkg` (add `-race`) |
| Rust | loop `cargo test <name> -- --exact` |
| Playwright | `npx playwright test <file> --repeat-each=20 --retries=0` |

Use the runner from the lockfile (`npx` only resolves the installed copy here); never fetch a runner. On a scheduled run: at most 5 tests × 20 runs, each command under `timeout 300`.

Then run it **with its neighbours** (the whole file, and the suite in random order if the runner supports it: `--sequence.shuffle`, `-p randomly`, `-shuffle=on`). A test that only fails with neighbours is order-dependent.

Record: runs, failures, rate, and the distinct error messages. If 0 failures in 50 isolated runs and 0 in the full suite, report "not reproduced" with the commands; do not guess.

## 3. Classify the cause
Read the test, the code it covers and the failure messages. Name one primary cause:
- **Order / shared state:** passes alone, fails after another test. Look for globals, singletons, module-level caches, env vars, a DB or temp folder not reset, mocks not restored.
- **Time:** real `Date.now()` / `datetime.now()`, midnight or month boundaries, DST, time zone of the CI machine (`TZ=UTC` vs local), timeouts close to the real duration.
- **Async race:** assertions before the work finishes, fixed sleeps, unawaited promises, event order assumed, UI tests that do not wait for a condition.
- **Network / external:** real HTTP, DNS, ports already in use, third-party sandboxes.
- **Randomness:** unseeded random data, hash or set iteration order, generated ids compared literally.
- **Resources:** parallel workers fighting over a port, file or DB; memory or CPU limits on CI; slow cold starts.
- **Test bug:** the assertion itself is wrong half of the time (float equality, unordered list compared as ordered).

Prove the cause when you can: force it (`TZ=Pacific/Auckland`, run with the neighbour first, add a delay in the code under test locally, fix the seed) and show the test now fails every time.

## 4. Quarantine (only if it cannot be fixed now)
Mark it skipped or moved to a quarantine group using the runner's own mechanism, with a comment that has: the failure rate, the cause, the date, and a link to a tracking issue (or "tracking issue needed" if you may not create one). Never delete the test. Never raise a global retry count to hide it. Quarantine is a change: do it only with the user's go-ahead.

## 5. Fix the cause
- Replace sleeps with waits on a condition (`waitFor`, `expect.poll`, `Eventually`, polling with a deadline).
- Inject the clock and freeze time; set `TZ` explicitly in the test setup.
- Isolate state: fresh fixtures per test, restore mocks, unique temp dirs and ports, transactions rolled back.
- Seed randomness and print the seed on failure.
- Fake the network at the boundary.
- Sort before comparing unordered results; compare floats with a tolerance.

After the fix, rerun with the same N and show 0 failures, plus the full suite once. A fix you cannot verify is a proposal, not a fix.

## 6. Suite health
Alongside flaky tests, report:
- Skipped or disabled tests (`.skip`, `xit`, `@pytest.mark.skip`, `#[ignore]`, `t.Skip`) with their age from `git log -1 --format=%cr -S<marker> -- <file>` or `git blame`.
- Test files CI never runs (outside the test globs or job filters in the CI config).
- Global retry settings (`retries:` in config, `--reruns`, `retryTimes`) that hide flakiness.
- The slowest tests, from the runner's own report or durations flag (`--durations=10`, `--reporter=verbose`).

## Report
Per test: name and file, runs / failures / rate (isolated and with neighbours), cause and evidence, proposed fix (or applied fix and its rerun result), quarantine status. Sort by rate × how often CI runs it.
