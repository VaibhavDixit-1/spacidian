# TASKS.md

Grouped by certainty. Move items up/out as they get decided or done.

## 1. Verify first (implemented, never built or run)

The assistant has built and tested this in a copy: `tsc`, `jest` (41 pass) and the production bundle succeed. Not yet tried in a real vault (desktop and Android).

- [ ] Usage ranking (added after that run, not yet type-checked): `usage.json` appears after a run and survives restart; recent commands on top; editor commands hidden when no editor is open.
- [ ] Phone layout (vault): panel and palettes sit on the keyboard (no gap/overlap), corners, two columns, height cap, rotation.
- [ ] Style other palettes: quick switcher and command palette, desktop and phone; toggle off restores them.
- [ ] Macros (vault): `x s`-style macro runs steps in order; palette command works with a hotkey; `repeat-last` repeats it; unknown ID in a step shows notice and runs nothing; macro hidden in the panel then; slow steps work with larger `delay`.
- [ ] Activate on space (`npm test`, then vault): normal/visual mode opens panel; `r `, `f `, `d `, `5 ` stay Vim's; insert mode, `/` and `:` prompts, settings, command palette, properties, table cells type normally; popout window; vimrc without its own `<Space>` map.
- [ ] Type-check: `Hotkey`/`SearchResult` imports, `window.Capacitor?.Plugins?.Keyboard`, `replaceChildren` on fragments.
- [ ] In-place search mode: switching from key mode, opening directly from the command, Backspace back, arrows/Enter, lock behavior.
- [ ] Native hotkeys shown in search (`app.hotkeyManager`), custom vs default, Mac/Windows formatting.
- [ ] Expand/collapse animation and no first-frame blank, desktop and Android.
- [ ] Alignment dropdowns + max width/height variables; check Obsidian's own `.modal-container` styling doesn't fight them (esp. mobile).
- [ ] Android keyboard toggle button (hide via button keeps modal open).
- [ ] Group commands appear in the palette and are re-registered cleanly on reload (`removeCommand` id prefix).
- [ ] `persist` flag in YAML (command/group) and the `\` lock key.
- [ ] Clickable key trail.
- [ ] Default keymap uses `spacidian:repeat-last`; check the user's own keymap file for old `spacekeys:` ids.

## 2. Decided, not done

- [ ] Rename leftovers: `package.json` name/description (`obsidian-spacekeys`), README, settings tab titles ("Spacekeys"), key code finder title, notices.
- [ ] Update README for the new features (search, lock/persist, group commands, CSS variables, alignment).
- [ ] Update/add jest tests: `persist` parsing, group `persist`, keymap changes.
- [ ] Retire the `showInvalid` setting (behavior is now always "hide unavailable").
- [ ] Credit upstream properly in README/manifest (MIT, keep LICENSE).

## 3. Likely, needs a quick decision

- [ ] **Settings tab on `SettingGroup`** (one box per group with headings, Obsidian 1.11+ style). Needs `minAppVersion` 1.11.0. Asked, no answer yet.
- [ ] **`package-lock.json` in `.gitignore`?** Currently ignored (added during a session). Usual advice for a plugin with a build step is to commit it. Unanswered.
- [ ] Bind `spacidian:search-commands` in the default keymap (which key?).
- [ ] Debuggability: hiding unavailable commands also hides typos in ids. Maybe log skipped ids to the console on reload, or a "show unavailable" debug toggle.

## 4. Ideas (low certainty)

- Root/"home" crumb in the key trail to jump to the top.
- Animate height when moving between groups (currently only collapse/expand animates).
- Search: match on command id, show plugin name dimmed.
- Keyboard toggle on iOS (Capacitor can hide but not show; probably skip).
- Locked mode runs commands while the modal is still open, so editor-focused commands may fail; consider re-focusing the editor after execution.
- Strip comment lines from `default.yml` at build time (~1 KB).
