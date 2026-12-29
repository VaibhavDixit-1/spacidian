# AGENTS.md

Entry point for anyone (human or AI) continuing work on this repo.

## What this is

**Spacidian**: the user's fork of [Spacekeys](https://github.com/jlumpe/obsidian-spacekeys), an Obsidian
leader-key plugin (which-key style: press a key sequence, a panel shows what comes next).
Manifest id/name were renamed to `spacidian`/`Spacidian` so it doesn't clash with the upstream plugin.
Used cross-platform: **desktop + Android**.

## Read in this order

1. `AGENTS.md` (this file): rules, commands, map.
2. `DOCS.md`: architecture and design decisions.
3. `TASKS.md`: open work and ideas.
4. `CHANGELOG.md`: what changed; `## Unreleased` is the running log.
5. `README.md`: user-facing usage and settings.

## Commands

```bash
npm run build   # tsc --noEmit + esbuild production -> main.js
npm run dev     # esbuild watch
npm test        # jest
npm version <x> # runs version-bump.mjs (manifest.json + versions.json)
```

The user builds and tests each feature in their own vault; don't keep "verify" lists. The assistant
says when it hasn't run something.

## Repo map

- `src/main.ts`: plugin class, commands, keymap loading/watching, macros, activate on space.
- `src/modals.ts`: `HotkeysModal` (the panel, key mode + search mode), `FindCommandModal`, `KeycodeGeneratorModal`.
- `src/keymapedit.ts`: change one binding in keymap YAML, keeping comments. `src/editmodal.ts`: the edit form.
- `src/appearance.ts`: appearance classes/variables on `<body>` (also styles core palettes), mobile keyboard height.
- `src/settings.ts`: settings tab.
- `src/usage.ts`: command run counts (`usage.json`) for search ranking.
- `src/keys.ts`: `KeyPress`, `KeymapCommand/File/Group/Macro` (tree, `persist` flag).
- `src/keymapfile.ts`: parse/serialize keymap files (YAML and Markdown).
- `src/obsidian-utils.ts`: helpers (command lookup, native hotkey formatting, file opening).
- `include/keymaps/default.yml`: built-in default keymap, bundled into `main.js`.
- `styles.css`: all styling, CSS variables (`--spacekeys-*`).
- `test/`: jest tests.

## Working rules (user preferences)

- Be concise: talk less, code more. No filler, no long explanations.
- A question is a question. If the user asks "why" / "is this standard", answer; don't change files.
- Don't read files you don't need; look at the directory first and decide.
- Filesystem MCP: check `list_allowed_directories` (the list changes); `/home/ovid/projects` is normally allowed.
- Prefer small `edit_file` edits over rewriting files.
- Keep the Obsidian-native look (theme variables, minimal, not too round). Use the `obsidian-plugin-dev` and `obsidian-css-snippets` skills when relevant.
- Keep the `.md` docs current as part of every change, without being asked: `README.md` (usage, settings), `DOCS.md` (design), `CHANGELOG.md` (Unreleased), `TASKS.md` (open work only; delete done items).

## Gotchas

- Command ids are prefixed with the manifest id: `spacidian:repeat-last`, `spacidian:search-commands`. A user keymap that still says `spacekeys:...` will silently hide those entries.
- Commands not registered on the current platform are hidden and ignored on purpose (cross-platform use).
- `app.hotkeyManager` is undocumented Obsidian API; code must fail soft.
- CSS classes/variables and some internal names keep the `spacekeys-` prefix (kept to stay close to upstream and easy to merge).
