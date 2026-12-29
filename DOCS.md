# DOCS.md

Architecture and design. Keep it short; update when a decision changes.

## Data flow

```
keymap file (YAML or Markdown)  --keymapfile.ts-->  KeymapGroup tree (keys.ts)
        ^ watched + reloaded (main.ts)                      |
                                                            v
Obsidian command / leader key  -->  HotkeysModal (modals.ts)  -->  run command / open file
```

- The built-in default (`include/keymaps/default.yml`) is bundled into `main.js` (~5 KB of ~163 KB; judged not worth avoiding). A user keymap can replace it or extend it.
- A keymap is a tree: `KeymapGroup` (has `children: {key, item}[]`, `description`, `persist`), `KeymapCommand` (command id), `KeymapFile` (file to open), `KeymapMacro` (several commands). All item types carry `persist`.

## Commands exposed to Obsidian

`leader`, `load-keymap`, `find-command`, `get-keycode`, `repeat-last`, `search-commands`, plus **one command per top-level group** of the keymap (named after the group description). Group commands are re-registered after every keymap (re)load; the previous ones are removed first.

## HotkeysModal

Single custom `Modal`, positioned by Obsidian unless a position is set; the grid is sized in columns and rows (see Styling).

DOM: `modalEl > .spacekeys-suggestions-wrap > .spacekeys-suggestions` (the list/grid) and `.spacekeys-modal-bar > .spacekeys-modal-status` (key trail or search input) + buttons (keyboard toggle on Android, lock).

Key behaviors:
- **Render before attach.** Content is rendered in the constructor and swapped with `replaceChildren` from a fragment, so there is never an empty frame.
- **Collapsed state** (desktop only, `delay` setting): only the bar is visible, then the list expands. Animated with `grid-template-rows: 0fr -> 1fr` plus opacity, so it is one smooth size change. On mobile the panel always opens expanded (no waiting on the keyboard).
- **Key trail**: the bar shows the typed sequence as chips; every chip except the last is clickable and jumps back to that panel.
- **Lock / persist**: `\` (or the lock icon) toggles a runtime lock. When locked, executing a command or file does not close the modal; it stays in the current group (pops only the last key). YAML `persist: true` on a command/group behaves like a lock for that item; entering a `persist` group turns the lock on. The lock key always overrides.
- **Unavailable commands** (not registered on this platform) are filtered out of the list, as are commands that can't run in the current context; `execCommand` only `console.warn`s.
- **Android keyboard**: Capacitor Keyboard plugin shows the keyboard on open (setting), a toggle button shows/hides it. Hiding with our button keeps the modal open; hiding any other way (after auto-show) closes it.

### Search mode

Same modal, switched in place (no second modal, no close/open, no delay).
- Entered by pressing the key bound to `spacidian:search-commands` in the keymap, or by running that command directly (opens straight into search mode).
- The input replaces the key trail in the bar; the list becomes a single column of all commands (fuzzy via `prepareFuzzySearch`, capped at 100 rows). Empty query lists up to 10 recently run commands, then commands bound in the keymap, then the rest alphabetically. Typed queries add a small usage boost to the fuzzy score (`usage.ts`, stored in `usage.json`).
- Each row shows native Obsidian hotkeys (muted chips, via `app.hotkeyManager`) then leader sequences (accent chips, one per key).
- Keys: arrows / `Ctrl+N,P,J,K` move, `Enter` runs, `Backspace` on empty query goes back to key mode, `Esc` closes. Lock is honored after running.

## Macros

`KeymapMacro` (keys.ts) holds `command_ids`, optional `delay`. Parsed from a `commands` list in keymapfile.ts. `registerGroupCommands` (main.ts) registers each macro as an Obsidian command `macro-<encoded keys>` and records its full id in `plugin.macroIds`. The leader panel runs a macro through that command (`execCommand`), so `repeat-last`, search mode and native hotkeys all work. `runMacro` checks that every step exists first, then runs the steps with `delay` between them (default `modal.execDelay`), stopping if `executeCommand` returns false. A `macroRunning` flag blocks overlap and recursion.

## Editing bindings

`editmodal.ts` is one form for add, change and delete; `keymapedit.ts` (`editKeymapYAML`) does the file change and `main.ts` `saveBinding` writes it. It edits the parsed `yaml` document rather than re-serializing the tree, so comments survive. With an extended default keymap, removing or moving a default entry writes `null` at the old keys. The result is parsed before it's written. The `yaml` library adds ~105 KB to `main.js`; accepted for safe edits of a hand-written file.

## Activate on space

Space can't be a normal Obsidian hotkey, so `main.ts` registers it on the root scope (`app.scope`). `handleSpace` returns `true` to let the key through, `false` to consume it. `shouldRejectSpace` lets it through when:

- a modal, menu or suggestion popup is open (modal scopes pass unhandled keys to the root scope);
- the editor is in insert mode, or Vim has an unfinished command (`hasPendingVimInput`, reads codemirror-vim internals and fails soft);
- an input, button, select or contenteditable has focus;
- the view is canvas or web viewer.

Sidebar views that bind space themselves win over the root scope.

## Styling

- Everything under `.spacekeys-modal-container` / `.spacekeys-modal`. Theme variables only; no hardcoded colors.
- Customization variables: `--spacekeys-suggestion-max-width` (ellipsis beyond it), `--spacekeys-suggestion-{group,command,file}-color`, `--spacekeys-modal-{max-width,max-height,radius}`, `--spacekeys-edge-gap`, `--spacekeys-anim-duration`, `--spacekeys-key-radius`. Colors, max width, radius, edge gap and duration are also under "Advanced" in settings.
- `appearance.ts` mirrors settings onto `<body>` (`--spacidian-columns`, `--spacidian-rows`, position and dim attributes) so core palettes can be styled too, and tracks the mobile keyboard height (`--spacidian-kb`).
- Alignment is opt-in via settings (vertical/horizontal dropdowns) which set `data-spacekeys-valign` / `data-spacekeys-halign` on the container. "Auto" leaves positioning to Obsidian.
- Keys everywhere (grid keys, trail, hotkeys) share one chip style: mono font, subtle background, 1px border, small radius.
- Mobile: bigger touch targets (`.is-mobile`). Phones: full width, above the keyboard or at the screen edge, safe-area aware.

## Settings and sync

One `data.json` for all devices: size is stored per form factor (`modal.layout.{desktop,phone}`). `onExternalSettingsChange` applies synced changes live. `loadSettings` drops removed settings.

## Decisions (stable)

- Obsidian positions the modal unless the user sets a position.
- Cross-platform: silently hide/ignore what isn't available.
- Search is part of the leader panel, not a separate modal, so it feels like one tool.
- Native hotkeys are shown next to leader sequences in search, so it doubles as a discovery tool.
- Keep upstream naming for CSS classes to ease merging; only manifest id/name and command ids changed.
