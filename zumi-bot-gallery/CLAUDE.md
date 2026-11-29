# zumi-bot-gallery

Before changing anything here, read the "Pack gallery" part of `docs/architecture/updates.md` (repo-root path).

Quick rules for this folder:

- Community agent packs for `https://zumibot.run/packs`, one folder per pack: `packs/<slug>/gallery.json` and `packs/<slug>/pack/` (the unzipped export, `manifest.json` directly inside). Contributors follow `README.md`.
- `zumi-bot-site/tests/gallery.test.ts` is the gate: it loads every pack with the importer's own parser and the leak scan. A pack that fails it must not be merged.
- Never zip a pack by hand (the app refuses `zip -r`); export it from Agent Studio and unzip. Packs have no secrets, real names, hosts or home paths.
- This folder is a rebuild input of the site (`SITE_INPUTS` in `zumi-bot-site/src/buildCheck.ts`), so a merged pack redeploys it.
