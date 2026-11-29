# ZumiBot pack gallery

Agent packs shared by the community, shown at <https://zumibot.run/packs>. A pack is one agent with the skills, workflows and routines it needs, as a `.zumipack` file you import in ZumiBot (New → Import agent pack…). The app shows a full review before anything is written.

Packs come from community members. The checks below cover the format and obvious leaks, not intent: a pack in this folder is not verified or endorsed, and the review in the app is the real gate.

## Submit a pack

1. In ZumiBot, open the agent in Agent Studio, then More → Export pack…, tick what to share and read the preview. Download the `.zumipack`.
2. Pick a slug: lowercase letters, numbers and single hyphens, at most 60 characters (for example `code-reviewer`). Unzip the pack into `zumi-bot-gallery/packs/<slug>/pack/` so that `manifest.json` sits directly inside `pack/`.
3. Add `zumi-bot-gallery/packs/<slug>/gallery.json`:

   ```json
   {
     "author": "your-github-handle",
     "tags": ["coding", "review"],
     "added": "2026-11-29"
   }
   ```

   `tags` takes one to three of: `coding`, `review`, `writing`, `research`, `automation`, `ops`, `data`, `personal`. `added` is today's date as `YYYY-MM-DD`.
4. In a fork or clone of the repository, after `npm ci`, run the check from the repo root:

   ```bash
   npx vitest run --project zumi-bot-site tests/gallery.test.ts
   ```

5. Open a pull request. Nothing goes live until the owner reviews and merges it, and the site is rebuilt from what was merged.

Packs are stored unzipped so a reviewer can read every file in the diff. Export them from the app and unzip: a pack zipped by hand (`zip -r`) is refused by the app, so it would fail the same way here.

## What the check refuses

The check builds each pack into a zip, reads it back with the importer's own parser and limits, and builds the review the app would show. A pack fails when:

- the folder name is not a valid slug, `gallery.json` is missing or has an unknown key, a bad handle, a bad tag or a bad date, or `pack/manifest.json` is missing;
- a file is not listed in the manifest or a listed file is missing, a folder is empty, or a file is a symbolic link;
- the app would refuse the pack (a bad name or manifest, a file that is not UTF-8 text, a workflow or routine that is not valid, a limit exceeded);
- an agent is named like a reserved one, has a hooks or MCP servers block the app could not keep, or cannot be installed;
- a text file holds a hidden control character (a NUL, which makes git show the file as binary, a bidi override that reorders text, or a stray bell or escape), so what the reviewer reads in the diff is what ships;
- any file contains what looks like a secret (a token, an API key, a bearer token, a private key, a webhook URL, a URL with a password in it) or a personal home path such as a `/home/<name>` folder.

Put no real folder, person, host or key in a pack. Machine-only values already leave the export as placeholders; check the review it shows you before you share it.

## License

Packs are shared under ZumiBot's license (MIT + Commons Clause). Opening a pull request means you agree to it.
