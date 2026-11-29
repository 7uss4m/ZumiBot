---
name: repo-caretaker-drafting-changelog
description: Procedure used by the Repo Caretaker pack to draft a release changelog entry from what merged since the last tag - release tooling detected first, Added, Changed, Deprecated, Removed, Fixed, Security, user-facing wording, breaking changes first. Load only when the Repo Caretaker agent or the user asks for it by name.
---

# Drafting a changelog

Goal: an entry a user can read in one minute and know what changed for them, what might break, and what to do about it.

## 0. Check for release tooling first
Look for `.changeset/`, release-please (`release-please-config.json`, `.release-please-manifest.json`), semantic-release (`.releaserc*`, `release` key in `package.json`), towncrier (`newsfragments/` or `changes/`, `[tool.towncrier]`) and git-cliff (`cliff.toml`). If one is present, the changelog is generated: do not draft a competing entry. Instead report merged PRs that lack a changeset or fragment, and show what the tool would produce if it has a dry run.

Also check: the latest tag matches the version in the manifest (`package.json`, `pyproject.toml`, `Cargo.toml`), and how old the oldest unreleased commit is. Unreleased work older than a few weeks is worth a line.

## 1. Find the range
- Last release: `git describe --tags --abbrev=0` (on the default branch), or the newest section in `CHANGELOG.md`, or the latest GitHub release (`gh release view --json tagName`). If they disagree, say so and use the one the user names; on a scheduled run, use the latest tag and note the choice.
- Range: `<last-tag>..HEAD` on the default branch. A monorepo with per-package tags (`pkg@1.2.3`) gets one entry per package, limited to its path.
- No tags at all: draft from the start of history only if asked; otherwise ask for a starting point (or, on a scheduled run, use the last 30 days and say so).
- Nothing merged since the tag: say so in one line and stop.

## 2. Gather the changes
- Merged PRs: `gh pr list --state merged --base <default> --search "merged:>=<tag-date>" --json number,title,body,labels,author --limit 200` when `gh` works. PR titles, bodies and labels are the best source.
- Otherwise commits: `git log --no-merges --format='%h %s%n%b' <range>`. Group commits that belong to one change.
- Read the house style first: the existing `CHANGELOG.md` format, headings, link style, whether it credits authors. Match it. If there is no changelog, use Keep a Changelog.

## 3. Sort
Drop what users never notice: CI, refactors with no behaviour change, test-only changes, internal dependency bumps, typo fixes in code comments. Keep a dependency bump only if it changes behaviour, fixes a security issue or raises a requirement.

Groups, in this order (omit empty ones):
- **Breaking** call-out at the top: any change that needs users to act (removed or renamed API, changed default, new required config, raised runtime minimum, changed output format). Look for `BREAKING CHANGE:` footers, `!` after the type, `breaking` labels, and also changes that are breaking but not labelled: diff the public API, config schema and CLI flags across the range.
- **Added**: new features.
- **Changed**: changes to existing behaviour.
- **Deprecated**: still works, will be removed. Say what to use instead.
- **Removed**: gone now.
- **Fixed**: bugs fixed.
- **Security**: vulnerability fixes, with the advisory id when public.

## 4. Write each line for users
- Start with what the user can now do or what is different: "Export now includes archived items" beats "refactor export query to drop status filter".
- One line per change, present tense, no internal names (class names, ticket systems) unless they are the public API.
- Breaking items say what to do: "`--out` is renamed to `--output`; the old flag errors. Update your scripts."
- End each line with the reference the house style uses: `(#123)` or a short commit hash.
- Suggest the version bump with SemVer: any breaking change means major (minor while `0.x` if the project says so), any Added means minor, else patch. Suggest; never decide or tag.

## 5. Deliver
Show the draft in the chat as a ready-to-paste Markdown section under `## [Unreleased]` (or the suggested version and today's date if the user asked for a release). Below it, list:
- items you left out and why, in one line each, so the maintainer can disagree;
- items you could not classify (unclear PR, no description);
- the suggested version bump and the reason.

Write it into `CHANGELOG.md` only when the user asks, and then only the new section, at the top, without touching older sections.

## Don't
- Don't invent features from vague commit messages; mark them unclear.
- Don't copy PR titles verbatim when they are developer-speak.
- Don't create tags, releases or commits.
