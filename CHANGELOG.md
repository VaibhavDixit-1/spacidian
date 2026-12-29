# Change Log


## Unreleased

- Settings redesigned: grouped cards (Keymap, Behavior, Panel, Advanced), shorter names, no descriptions.
	- Columns and rows replace column width, max height and the phone-only options; desktop and phone each keep their own in one `data.json`.
	- Removed: format, auto reload (always on), both Backspace toggles (Backspace goes back unless the keymap binds it), shorten labels (always on), show invalid.
	- `data.json` can be synced: external changes are applied live, and a keymap file that syncs in later is loaded.
	- Requires Obsidian 1.11.0.
- Renamed to Spacidian (id `spacidian`). Keymap entries must use `spacidian:repeat-last` instead of `spacekeys:repeat-last`.
- New features:
	- Edit bindings from the panel (pencil button or `Ctrl+E`): bind the selected search result to a key sequence, or change/delete an existing entry. Writes the keymap file, keeping comments; creates one extending the default if none is set.
	- Command search ranks by use: recent commands first, and a small score boost for frequent and recent ones while typing. Run counts are kept in `usage.json` in the plugin folder.
	- Command search and the key panels hide commands that can't run in the current context.
	- Command search, built into the panel (command `spacidian:search-commands`, bindable in the keymap). Switches in place with no delay. Shows native Obsidian hotkeys and leader key sequences next to each command.
	- One Obsidian command per top-level keymap group.
	- Lock (`\` key or lock icon) keeps the panel open after running a command and stays in the current group. YAML `persist: true` on a command or group does the same for that item.
	- Clickable key trail: click a key to jump back to that panel, or the blank first crumb to return to the root.
	- Keyboard toggle button on Android.
	- Position settings (vertical/horizontal), and CSS variables for button max width (ellipsis), panel max width, colors, edge gap, animation duration and key radius; the main ones are under "Advanced" in settings.
	- Phones: full-width panel above the keyboard, two columns, capped height (both configurable).
	- Optional: same position, dimming and size for the quick switcher and other palettes.
- Changes:
	- More compact panel with a smaller corner radius (`--spacekeys-modal-radius`).
	- "Dim background" now works, and CSS variables set in settings are saved.
	- Obsidian positions the panel unless a position is set; styling is minimal and theme-native.
	- Keys (grid, trail, hotkeys) share one mono chip style.
	- Commands unavailable on the current platform are hidden and silently ignored (no error notice).
	- On mobile the panel opens expanded and no longer waits for the keyboard.
	- Macros: a `commands` list in the keymap runs several commands with one key sequence. Each macro is also an Obsidian command, so it can have a hotkey.
- Fixes:
	- "Activate on space" is no longer experimental (moved under Behavior). It leaves space alone during unfinished Vim commands, held keys, IME input, modals/menus/popups (including this panel), buttons and selects, and checks the right document in popout windows.
	- No blank frame when opening; collapsed to expanded is one animated size change.
	- Panel no longer shrinks while closing.


## 0.5.0

- New features:
	- Add support for opening files (#9, thanks again to @Moyf).
	- Display assigned key sequences in "Find Command ID" modal.
	- Add some additional customizable CSS variables.
- Bug fixes:
	- Fix activate-on-space triggering when editing property values or formulas in embedded bases.
- Internals:
	- Some internal refactoring.
	- Improve unit test coverage.


## 0.4.0

- Auto reload keymap on file change (#10).
- Experimental "activate on space" feature.
- "Repeat last" command (by default mapped to `.`).
- Better handling/reporting of keymap file errors.


## 0.3.1

- Require minimum Obsidian version 1.7.
- Minor refactoring and updates to internals.


## 0.3.0

- Significant revamp of suggestion interface, more similar to Emacs/Vim which-key:
	- Shown at bottom of screen.
	- Compact, multi-column layout.
	- Displays in-progress key sequence.
	- Configurable delay before showing suggestions.
	- Closes with error message when an invalid sequence is entered.
- Support non-printable keys and modifier keys.
- Option to have custom key map file extend the default instead of redefining it.
- Additional settings to customize behavior and appearance.


## 0.2.0

- Fix loading keymap file on app start.
- Much more complete default keymap.
- Revamp settings tab:
    - Button to create new keymap file with default contents.
    - Buttons to reload and edit keymap.
    - Detailed error messages.
- Create/update README.


## 0.1.0

Initial release.
