---
name: repo-caretaker-updating-dependencies
description: Procedure used by the Repo Caretaker pack for dependency updates - patch and minor updates in small batches, majors alone after reading the changelog and migration guide, lockfile-first transitive fixes, pins and bots respected, every batch proven by the repo's own build, typecheck and tests or restored from a snapshot. Load only when the Repo Caretaker agent or the user asks for it by name.
---

# Updating dependencies

Goal: newer, safer dependencies with a build exactly as green as before. An update that breaks the build is worse than no update.

## 0. Preconditions
- `git status` is clean, or the only changes are yours. If not, stop and report.
- You know the repo's build, typecheck, lint and test commands and ran them once **before** any change. Record the baseline. A red baseline is reported first; you cannot prove an update safe against it.
- If a bot is configured (Renovate, Dependabot), list its open PRs first: `gh pr list --author app/renovate --author app/dependabot`. Prefer reviewing or merging those and fixing the bot config over a competing branch; never include a package that has an open bot PR.
- Record the starting branch (`git branch --show-current`), then `git switch -c caretaker/deps-<yyyy-mm-dd>`; if the name exists, add `-2`. Never update on the default branch.

## 1. Plan
List what is outdated: `npm outdated --json`, `pnpm outdated`, `uv pip list --outdated` or `pip list --outdated`, `poetry show --outdated`, `cargo update --dry-run`, `go list -m -u all`, `bundle outdated`, `composer outdated --direct`, `mvn versions:display-dependency-updates`, `dotnet list package --outdated`, `mix hex.outdated`.

Sort each candidate:
1. **Security fixes** (from the audit): first, smallest fixing version.
2. **Patch**: one batch per workspace.
3. **Minor**: one batch per workspace, or per area (build tools, test tools, runtime libraries) when there are many.
4. **Majors**: one per change, never batched. A minor bump of a `0.x` package is a major: plan it alone.
5. **Held**: pinned on purpose, has an open bot PR, needs a newer runtime, or published under 7 days ago (hold it unless it is the security fix).

Keep coupled families in the same batch: `react` + `react-dom`, `@types/x` with `x`, typescript-eslint packages, babel, the AWS SDK, OpenTelemetry, any monorepo that publishes in lockstep.

Respect intent:
- An exact pin with a comment, an `overrides` / `resolutions` / `constraints` entry, a bot ignore rule or a note in the docs means held. Report it; do not change it.
- Keep the repo's range style (`^`, `~`, exact).
- Never change runtime or toolchain versions (`engines`, `requires-python`, `go` directive, `rust-toolchain.toml`, `.nvmrc`) as a side effect.
- Use the repo's package manager and lockfile only. Never switch managers or delete a lockfile.

**Transitive vulnerabilities**, in this order:
1. In-range, lockfile-only update: `npm update <pkg>`, `pnpm up <pkg> --depth Infinity`, `cargo update -p <pkg>`, `uv lock --upgrade-package <pkg>`, `poetry update <pkg>`.
2. Bump the direct parent that pulls it in.
3. Last resort: an `overrides` / `resolutions` / `constraints` entry with a comment naming the advisory and when to remove it.

## 2. Before a major
Read, before you edit: the release notes from your version to the target, the migration guide, peer dependency and minimum runtime changes. Search for each removed or renamed API with `rg`. Write a 3–6 line migration note: what breaks here, which files, how much work. If it needs code changes beyond imports and renames, propose it as its own task.

## 3. Apply, one batch at a time
1. **Snapshot** before the batch: copy every manifest and lockfile the batch can touch into a temp folder outside the repo (make it once with `mktemp -d`; keep the relative paths for workspaces).
2. **Update.** In range, prefer lockfile-only commands (above) over `npm install pkg@x.y.z`. Use `--ignore-scripts` (or the ecosystem's equivalent) unless the repo needs install scripts to build.
3. **Review the lockfile diff** (`git diff -- <lockfile>`): new transitive packages, a changed registry host, a changed integrity hash for the same version, new install scripts. Report any of these; a changed hash for the same version stops the batch.
4. **Verify**, with the repo's own commands: install from the lockfile, peer check (`npm ls` shows no invalid or ERESOLVE; never `--force` or `--legacy-peer-deps`), build, typecheck, lint, tests.
5. **All green:** keep it and take a new snapshot; that is the base for the next batch.
6. **Anything red:** do not patch tests or silence types. Restore the last green snapshot over the manifests and lockfiles, reinstall from the lockfile, then retry the batch in halves to find the package that breaks. Hold it with the error and go on. Never use `git checkout -- <file>` to revert: it also wipes earlier green batches.
7. Compare against the baseline, not against zero: a test that was already flaky is not caused by the update (rerun it).

## 4. Finish
- Run the full verification once more on the final state.
- Leave the changes uncommitted unless asked. If asked, one commit per batch with the versions in the message.
- Never push, open a PR or publish.

## Report
- Starting branch, new branch (the checkout is now on it; `git switch -` returns), baseline result.
- Applied: one line per batch, `old -> new`, verification result.
- Restored: package, version tried, failing command, first lines of the error.
- Lockfile surprises from step 3.
- Held: package and reason. Existing overrides whose reason is gone.
- Majors: the migration note and a recommendation (do now / plan / wait).
