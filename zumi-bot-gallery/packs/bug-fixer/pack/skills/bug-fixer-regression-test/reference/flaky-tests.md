# Flaky tests and timing bugs

A flaky test fails sometimes with no code change. Treat it as a real bug until proven otherwise: in a meaningful share of cases the test is right and the code has a race.

## 1. Make it fail on demand
- **Repeat.** Run the single test many times in a loop and count failures: `for i in $(seq 1 50); do timeout 120 <test command> || echo FAIL $i; done`. Always give the loop an explicit count and each run a timeout. Many runners have a built-in repeat flag; use it if present.
- **Isolate vs suite.** Fails only in the suite: order dependence or shared state. Fails alone too: timing or a real race.
- **Shuffle order** with the runner's random order option and record the seed of a failing run so you can replay it.
- **Stress.** Run in parallel, pin to one CPU, add load, throttle network or disk. Timing bugs surface when things are slower or faster than usual.
- **Compare CI with local.** CPU count, parallel workers, time zone, locale, clean vs warm caches, file system, container resources.

## 2. Classify the cause
| Sign | Likely cause | Where to look |
|---|---|---|
| Passes alone, fails after a certain other test | Order dependence | Shared globals, caches, env vars, DB rows, files, unrestored mocks or fake timers |
| Fails more on slow CI machines | Fixed sleeps, too-short timeouts, assuming an async step is done | `sleep`, `setTimeout`, hard-coded timeouts, missing `await` |
| Fails around midnight, month end, DST, or in another time zone | Real clock or time zone | `now()`, date maths, local vs UTC, formatting |
| Fails with a different order of items | Unordered data assumed ordered | DB queries without `ORDER BY`, hash map or set iteration, parallel results |
| Fails with "address in use", "file locked", "too many open files" | Resource leak or collision | Fixed ports, fixed temp paths, handles not closed |
| Random values in the failure | Unseeded randomness | Random generators, UUIDs used for ordering, generated test data |
| Fails only under parallel workers | Shared external state between workers | One database, one temp folder, one port for all workers |
| Real wrong result now and then | A race in the product code | Check-then-act, read-modify-write, callbacks finishing out of order |

## 3. Fix the cause
- **Waiting:** replace sleeps with waits on the actual condition, or await the operation directly. Inject or fake the clock.
- **Order and state:** give every test its own setup and teardown; reset singletons, restore mocks and timers, use unique temp folders, database transactions rolled back per test, or unique names per test.
- **Time:** freeze time in tests; store and compare in UTC; test the edge dates explicitly.
- **Ordering:** sort before comparing, or assert on sets when order does not matter. Add `ORDER BY` in the product code if callers depend on order.
- **Resources:** ask the OS for a free port (port 0), close handles in `finally` or teardown, use per-test temp paths.
- **Randomness:** seed it and print the seed on failure.
- **Real race in the code:** fix the code (lock, transaction, atomic operation, idempotency key, cancel stale requests), then write a test that forces the bad interleaving: control the order with fakes, latches or deferred promises rather than hoping the timing lines up.

## 4. Prove it is fixed
- Run the test in the loop again: as many runs as fit in a few minutes, and well over the number it took to see a failure before. Say the count, e.g. "0 failures in N runs, was 7 in 50".
- Run it with the order shuffle and with the polluter test right before it.
- Run the full suite once.

## Not fixes
- Retrying the test automatically.
- Raising a timeout or sleep "until it passes".
- Marking it skipped or quarantined without a tracked follow-up the user agreed to.
Each of these hides the failure and leaves any race in the product code in place.
