# Spacidian

Spacidian is a plugin for [Obsidian](https://obsidian.md) that lets you run commands with short sequences of keypresses, inspired by the [Spacemacs](https://www.spacemacs.org/) Emacs distribution. One "leader" hotkey (user-assignable, e.g. <kbd>Ctrl</kbd> + <kbd>M</kbd>) is followed by a key sequence for a specific command, e.g. <kbd>i</kbd> <kbd>l</kbd> for **i**nsert → **l**ink.

It is a fork of [Spacekeys](https://github.com/jlumpe/obsidian-spacekeys) by Jared Lumpe (MIT), renamed so it can be installed next to the original.

Why leader sequences instead of traditional hotkeys:

- Easier to remember: keys follow simple mnemonics.
- Easier to learn: the leader key shows a panel with everything available. Related commands share a prefix key (<kbd>f</kbd> for **F**ile, <kbd>w</kbd> for **W**orkspace) and are shown as submenus.
- Scales: most of Obsidian's built-in commands have no default hotkey, but most are in the default keymap.

The keymap is customizable and can include any command that can be assigned a traditional hotkey, including commands from other plugins.


## What's different from Spacekeys

- **Command search** built into the panel, showing native hotkeys and leader sequences for every command.
- **Edit bindings** from the panel or from command search, without opening the keymap file.
- **Lock / persist**: keep the panel open after running a command.
- **One Obsidian command per top-level group**, so any group can get its own hotkey.
- **Macros**: one key sequence (or hotkey) runs several commands in order.
- **Clickable key trail**, **keyboard toggle button** on Android, minimal Obsidian-native styling.
- **Cross-platform**: commands that don't exist on the current platform are hidden and ignored, so one keymap works on desktop and mobile.
- Panel position, columns and rows are configurable, kept separately for phone and desktop.
- Optionally, the same position and size for the quick switcher and other palettes.


## Demo

(Upstream demo; the panel styling has changed since.)

![Demo](https://raw.githubusercontent.com/jlumpe/obsidian-spacekeys/master/resources/demo.gif)

1. <kbd>w</kbd> <kbd>N</kbd>: **W**orkspace → **N**ew tab
1. <kbd>f</kbd> <kbd>n</kbd> <kbd>n</kbd>: **F**ile → **N**ew → Create **n**ew note
1. <kbd>i</kbd> <kbd>C</kbd>: **I**nsert → **C**allout
1. <kbd>x</kbd> <kbd>b</kbd>: Te**x**t → Toggle **b**old
1. <kbd>v</kbd> <kbd>r</kbd>: **V**iew → Toggle **r**eading view


## Usage

Everything starts from the leader command. Assign a hotkey yourself (plugins shouldn't ship default hotkeys): open Obsidian's "Hotkeys" settings and search for `Spacidian: Leader`. <kbd>Ctrl</kbd> + <kbd>M</kbd> is a good choice.

After the leader hotkey you can type the sequence right away if you know it. Otherwise a panel shows the valid next keys. Highlighted labels are groups (they lead to another panel), the rest are commands. Click or tap an item instead of typing if you prefer.

- **Key trail**: the bottom bar shows what you've typed. Click any key in it to jump back to that panel.
- **Back / close**: <kbd>Backspace</kbd> undoes the last key (and closes when empty), unless the keymap binds it. <kbd>Esc</kbd> closes.
- **Lock**: press <kbd>\\</kbd> or click the lock icon to keep the panel open after running a command. It stays in the current group, so you can run several commands in a row. Press <kbd>\\</kbd> again to unlock.
- **Group commands**: every top-level group is also available as its own Obsidian command (named after the group), so you can bind a hotkey straight to, say, the File group.
- **Android**: a keyboard button in the bar shows/hides the virtual keyboard without closing the panel. The panel opens expanded on mobile; tap items directly if you don't want the keyboard.


### Search commands

Run `Spacidian: Search commands` from the command palette or a hotkey, or bind it inside your keymap (it is not bound in the default keymap):

```yaml
  s: spacidian:search-commands Search commands
```

From the panel, pressing that key switches the same panel into search mode (no separate window, no delay); running the command directly opens straight into it. The input replaces the key trail and the grid becomes a list of all commands:

- Fuzzy search by name. With an empty query, recently run commands come first, then commands bound in your keymap. Frequent and recent commands also rank slightly higher while typing. Run counts are kept in `usage.json` in the plugin folder.
- Each row shows the command's native Obsidian hotkeys (muted) and its leader sequences (accent colored).
- <kbd>↑</kbd>/<kbd>↓</kbd> or <kbd>Ctrl</kbd>+<kbd>N</kbd>/<kbd>P</kbd>/<kbd>J</kbd>/<kbd>K</kbd> to move, <kbd>Enter</kbd> to run, <kbd>Backspace</kbd> on an empty query to go back to the key panels, <kbd>Esc</kbd> to close.
- Commands that can't run in the current context are hidden.


### Activate on space

With "Space opens panel" turned on (under Behavior), space is the leader key whenever you aren't inserting text (Obsidian doesn't allow assigning space as a normal hotkey). Mostly meant for Vim keybindings; it triggers outside insert mode.

Space keeps its usual meaning while a Vim command is unfinished (`r`, `f`, `t`, `d`, a count, ...), while a modal, menu or suggestion popup is open, and on focused inputs and buttons. Choose "In notes" to restrict it to Markdown views (editing or reading mode).

It does not work in:

- Sidebars that bind space to another action: file browser and bookmarks (left), outline and tags (right).
- Canvas view (space + drag pans).
- Web viewer.


## Customizing the keymap

### Source file

Custom keymaps live in a YAML file in your vault. In the plugin settings, under Keymap, set "File" to the path relative to the vault root (e.g. `_config/spacidian.yml`). Leave it empty for the built-in keymap. The pencil button opens the file, creating it with the default keymap if it's missing (`spacidian.md` if no path is set).

You can also use a Markdown file with the YAML inside a fenced code block (the pencil button does this for `.md` paths), which makes editing inside Obsidian easier.

The file is reloaded automatically when it changes, showing a short notice if it's invalid. Run `Spacidian: Reload keymap` to see the detailed error.


### Editing from the panel

Use the pencil button in the panel's bar, or <kbd>Ctrl</kbd>+<kbd>E</kbd> (unless your keymap binds it there).

- **Add**: in search mode, select a command and press it. Enter the keys (`wh` and `w h` both work; named keys like `spc`, `tab`, `c-x` are separated by spaces) and an optional label.
- **Change or delete**: in the key panels, press it, then press the key of the entry. Groups open as usual; press it again inside a group to edit the group itself.

Changes are written to your keymap file, keeping comments (spacing may be normalized). If no file is set, `spacidian-keymap.md` is created, extending the default keymap. Moving a top-level group or a macro makes Obsidian forget its hotkey.


### Format

```yaml
# Root command group
items:

  # Command mapped to the single key combination "Ctrl+Enter"
  c-enter:
    command: global-search:open
    description: Search in all files

  # A group of commands with common prefix key "f"
  f:
    description: File
    items:

      # Command mapped to the key sequence "f d"
      # Description determined automatically from command
      d:
        command: app:delete-file

      # Command mapped to "f m", short form
      m: file-explorer:move-file Move file
      # equivalent to long form:
      # m:
      #  command: file-explorer:move-file
      #  description: Move file

  # Open a specific note with the key sequence "w"
  w:
    file: Folder/My Note

  # A macro: "x s" runs both commands in order
  x:
    description: Extras
    items:
      s:
        description: Bold, then save
        commands:
          - editor:toggle-bold
          - editor:save-file
        delay: 150   # optional, ms between steps

  # A group that keeps the panel open after each command
  h:
    description: History
    persist: true
    items:
      b: app:go-back Back
      f: app:go-forward Forward
```

Four kinds of objects:

**Command groups** have an `items` property. The root is a group; groups nest to any depth. Keys of `items` are key codes (see below), values are commands, files or groups. `description` is shown in the panel (recommended).

**Commands** have a `command` property (the command ID). `description` is optional; if omitted the command's own name is used. The short form is one string: the ID, optionally followed by a space and the description.

**Files** have a `file` property naming a file in your vault (case insensitive). A name with slashes is a path from the vault root; otherwise all folders are searched. For a file in the root, use a leading slash. Non-Markdown types (`.canvas`, `.base`, ...) are supported; the extension is optional only for Markdown. `description` is also supported.

**Macros** have a `commands` property: a list of command IDs run one after another. `description` is shown in the panel and used as the command's name (otherwise `Macro <keys>`). `delay` is the pause in milliseconds between steps; by default it is the panel's execution delay setting. Each macro also becomes an Obsidian command (`Spacidian: <description>`), so you can bind a normal hotkey to it, and it shows up in search mode and `repeat-last`. Notes:

- Obsidian can't tell when a command has finished, so steps that need time (opening a pane, a slow plugin) may need a larger `delay`.
- If any step doesn't exist on the current platform, the macro is hidden in the panel and does nothing when run by hotkey (a notice lists the missing IDs). Nothing runs partially.
- A step that refuses to run (e.g. an editor command with no editor) stops the macro.
- Steps can't start another macro while one is running.
- A macro's hotkey is tied to its key sequence: moving it in the keymap makes Obsidian forget the hotkey.

**`persist: true`** can be set on a command, file or group. That item keeps the panel open after running (a group turns the lock on while you're inside it). The lock key (<kbd>\\</kbd>) can still unlock it.

Important: command IDs include the plugin id. Commands from this plugin are `spacidian:leader`, `spacidian:repeat-last`, `spacidian:search-commands`, and so on. IDs that don't exist on the current platform are silently hidden.


### Key codes

Key presses are mostly the same as regular hotkeys: a base key plus modifiers. Run `Spacidian: Get key code` to generate a key code from a key press.

- Modifiers are single letters: `c`ontrol, `s`hift, `a`lt, `m`eta (Windows/Command key), at the start of the code followed by a dash.
- For printable keys that change with shift, omit `s` and use the shifted character (`?` instead of `s-/`).
- Non-printable keys are named: `space`, `enter`, `tab`, `backspace`, `pageup`, `left`, ...

| Key Code   | Modifiers                        | Base Key         |
| ---------- | -------------------------------- | ---------------- |
| `t`        |                                  | <kbd>T</kbd>     |
| `T`        | <kbd>Shift</kbd>                 | <kbd>T</kbd>     |
| `c-/`      | <kbd>Ctrl</kbd>                  | <kbd>/</kbd>     |
| `c-?`      | <kbd>Ctrl</kbd> <kbd>Shift</kbd> | <kbd>/</kbd>     |
| `sa-enter` | <kbd>Shift</kbd> <kbd>Alt</kbd>  | <kbd>Enter</kbd> |

Some characters conflict with YAML syntax; quote the key, e.g. `'"': <command or group>` for <kbd>Shift</kbd> + <kbd>'</kbd>.


### Finding command IDs

`Spacidian: Find command ID` lets you search commands by name or description. <kbd>Enter</kbd> copies the ID; <kbd>Ctrl</kbd> + <kbd>Enter</kbd> inserts it into the open editor (handy when editing a Markdown keymap). For browsing commands together with their shortcuts, use search mode above.


### Extending vs replacing the default keymap

Turn on "Keep default keys" in the settings to extend the built-in keymap instead of replacing it.

- Commands or groups in your file replace defaults with the same key sequence.
- Groups are merged. Use `clear: true` in a group to drop the default group's contents.
- The value `null` removes the default command or group.


## Appearance

Settings, under Panel:

- **Columns** and **Rows** set the panel size. Phones and larger screens each keep their own, in the same `data.json`, so it can be synced.
- **Position** places the panel (top/center/bottom, left/center/right). "Auto" leaves placement to Obsidian. Phones are always full width and sit above the keyboard.
- **Dim background**.
- **Style quick switcher and palettes** applies position, size and dimming to Obsidian's own palettes.

Position is also available to snippets through attributes on `.spacekeys-modal-container`: `data-spacekeys-valign` and `data-spacekeys-halign`.

These variables can be set from a [CSS snippet](https://help.obsidian.md/Extending+Obsidian/CSS+snippets). Colors, max width, corner radius, edge gap and animation duration are also under "Advanced" in the settings.

| Name                                   | Type   | Default                  | Description                                          |
| -------------------------------------- | ------ | ------------------------ | ---------------------------------------------------- |
| `--spacekeys-suggestion-max-width`     | Length | `none`                   | Max width of one item; longer names get an ellipsis. |
| `--spacekeys-suggestion-group-color`   | Color  | `var(--text-accent)`     | Text color of groups.                                |
| `--spacekeys-suggestion-command-color` | Color  | `var(--text-normal)`     | Text color of commands.                              |
| `--spacekeys-suggestion-file-color`    | Color  | `var(--text-normal)`     | Text color of files.                                 |
| `--spacekeys-modal-max-width`          | Length | `var(--dialog-max-width)` | Max width of the panel.                             |
| `--spacekeys-modal-max-height`         | Length | `var(--dialog-max-height)` | Max height of the panel; the list scrolls beyond it. |
| `--spacekeys-edge-gap`                 | Length | `var(--size-4-4)`        | Gap to the screen edge when a position is set.       |
| `--spacekeys-anim-duration`            | Time   | `160ms`                  | Expand/collapse animation.                           |
| `--spacekeys-key-radius`               | Length | `3px`                    | Corner radius of key chips.                          |
| `--spacekeys-modal-radius`             | Length | `var(--radius-m)`        | Corner radius of the panel.                          |


## Vim mode leader key

(The "Activate on space" setting does this without another plugin.)

With the [obsidian-vimrc-support](https://github.com/esm7/obsidian-vimrc-support) plugin, add this to your `.vimrc` to bind space in normal and visual mode:

```
" Spacidian leader
exmap spacidianleader obcommand spacidian:leader
nmap <Space> :spacidianleader<CR>
vmap <Space> :spacidianleader<CR>
```


## Status

Work in progress, see [TASKS.md](TASKS.md) for open work, [DOCS.md](DOCS.md) for how it's built and [CHANGELOG.md](CHANGELOG.md) for changes.


## Similar plugins

- [Leader Hotkeys](https://github.com/tgrosinger/leader-hotkeys-obsidian)
- [Sequence Hotkeys](https://github.com/moolmanruan/obsidian-sequence-hotkeys)
- [Key Sequence Shortcut](https://github.com/anselmwang/obsidian-key-sequence-shortcut)
- [Chorded hotkeys](https://github.com/ConnorMeyers/obsidian-chorded-hotkeys)
- [Hotkeys Chords](https://github.com/trenta3/obsidian-hotkeys-chords)


## Credits

Based on [Spacekeys](https://github.com/jlumpe/obsidian-spacekeys) by Jared Lumpe. MIT licensed, see [LICENSE](LICENSE).
