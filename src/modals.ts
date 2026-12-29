import { App, Command, Notice, FuzzySuggestModal, KeymapContext, MarkdownView, Modal, PluginSettingTab, FuzzyMatch, Platform, SearchResult, prepareFuzzySearch, renderResults, setIcon } from 'obsidian';

import { KeyPress, KeymapItem, KeymapCommand, KeymapGroup, KeymapFile, KeymapMacro } from "src/keys";
import { addModalTitle, findFileByName, getCommandById, getCommandHotkeys, listAvailableCommands, listCommands, openFile } from 'src/obsidian-utils';
import { unparseKey } from './keymapfile';
import { EditBindingModal } from './editmodal';

import type SpacekeysPlugin from './main';


/* ---------------------------------------------------------------------------------------------- */
/*                                          Hotkeys modal                                         */
/* ---------------------------------------------------------------------------------------------- */


function keySeqBasicRepr(keys: KeyPress[]): string {
	return keys.map(kp => kp.repr()).join(' ');
}


interface CommandSuggestion {
	key: KeyPress;
	item: KeymapItem;
	command: Command | null;
}


export type ModalVAlign = 'default' | 'top' | 'center' | 'bottom';
export type ModalHAlign = 'default' | 'left' | 'center' | 'right';


export interface PanelSize {
	columns: number,
	rows: number,
}


export interface HotkeysModalSettings {
	// ms after opening before showing suggestions
	delay: number,
	// ms after closing to execute command
	execDelay: number,
	// Dim background while suggestions are open
	dimBackground: boolean,
	// Show virtual keyboard on mobile
	showMobileKeyboard: boolean,
	// Panel alignment ('default' = let Obsidian decide)
	valign: ModalVAlign,
	halign: ModalHAlign,
	// Apply position, dimming and sizing to Obsidian's palettes too
	stylePalettes: boolean,
	// Screen sizes differ, so each keeps its own. One data.json holds both, so it can be synced.
	layout: {desktop: PanelSize, phone: PanelSize},
}


export function panelSize(settings: HotkeysModalSettings): PanelSize {
	return settings.layout[Platform.isPhone ? 'phone' : 'desktop'];
}


export const DEFAULT_HOTKEYSMODAL_SETTINGS: HotkeysModalSettings = {
	delay: 500,
	execDelay: 100,
	dimBackground: true,
	showMobileKeyboard: true,
	valign: 'default',
	halign: 'default',
	stylePalettes: false,
	layout: {
		desktop: {columns: 3, rows: 10},
		phone: {columns: 2, rows: 6},
	},
};


export class HotkeysModal extends Modal {
	plugin: SpacekeysPlugin;
	commands: KeymapGroup;
	// The group this modal was opened at (for group commands feature)
	rootGroup: KeymapGroup;
	settings: HotkeysModalSettings;

	wrapEl: HTMLElement;
	suggestionsEl: HTMLElement;
	statusEl: HTMLElement;
	lockEl: HTMLElement;
	kbEl: HTMLElement | null = null;
	editEl: HTMLElement;

	keySequence: Array<KeyPress>;

	// Runtime lock: when true, modal stays open after executing a command
	private locked: boolean;

	// Edit mode: choosing an entry opens it in the editor instead of running it
	private editing = false;

	private isOpen: boolean;
	private isCollapsed: boolean;
	private timeoutHandle: number | null = null;

	private keyboardShowHandler: CapacitorListenerHandle | null = null;
	private keyboardHideHandler: CapacitorListenerHandle | null = null;
	private kbVisible = false;
	// Set when the keyboard is hidden with our own button, so the modal stays open
	private keepOpenOnHide = false;

	// Search mode: the same modal, with the key trail replaced by a search input
	private searchMode = false;
	private inputEl: HTMLInputElement | null = null;
	private allCommands: Command[] = [];
	private assigned: Record<string, KeyPress[][]> = {};
	private results: Command[] = [];
	private selected = 0;

	constructor(plugin: SpacekeysPlugin, entryGroup?: KeymapGroup, startInSearch = false) {
		super(plugin.app);
		this.plugin = plugin;
		this.rootGroup = entryGroup ?? plugin.keymap;
		this.commands = this.rootGroup;
		this.settings = Object.assign({}, DEFAULT_HOTKEYSMODAL_SETTINGS, plugin.settings.modal);

		// Lock is on by default if the entry group has persist:true
		this.locked = this.rootGroup.persist;

		this.containerEl.addClass('spacekeys-modal-container');
		this.modalEl.addClass('spacekeys-modal');

		this.keySequence = [];
		this.isOpen = false;
		this.containerEl.toggleClass('spacekeys-no-dim', !this.settings.dimBackground);

		// Alignment hooks for CSS
		if (this.settings.valign !== 'default')
			this.containerEl.setAttr('data-spacekeys-valign', this.settings.valign);
		if (this.settings.halign !== 'default')
			this.containerEl.setAttr('data-spacekeys-halign', this.settings.halign);

		this.modalEl.empty();
		this.wrapEl = this.modalEl.createDiv({cls: 'spacekeys-suggestions-wrap'});
		this.suggestionsEl = this.wrapEl.createDiv({cls: 'spacekeys-suggestions'});

		// Bottom bar: status + buttons
		const barEl = this.modalEl.createDiv({cls: 'spacekeys-modal-bar'});
		this.statusEl = barEl.createDiv({cls: 'spacekeys-modal-status'});

		if (this.hasKeyboardToggle()) {
			this.kbEl = barEl.createDiv({cls: 'spacekeys-modal-btn spacekeys-modal-keyboard'});
			this.kbEl.setAttribute('aria-label', 'Toggle keyboard');
			setIcon(this.kbEl, 'keyboard');
			this.kbEl.addEventListener('click', () => this.toggleKeyboard());
		}

		this.editEl = barEl.createDiv({cls: 'spacekeys-modal-btn spacekeys-modal-edit'});
		this.editEl.setAttribute('aria-label', 'Edit bindings (Ctrl+E)');
		this.editEl.addEventListener('click', () => this.edit());
		setIcon(this.editEl, 'pencil');

		this.lockEl = barEl.createDiv({cls: 'spacekeys-modal-btn spacekeys-modal-lock'});
		this.lockEl.setAttribute('aria-label', 'Lock (\\)');
		this.lockEl.addEventListener('click', () => this.toggleLock());
		setIcon(this.lockEl, 'lock');
		this.updateLockIndicator();

		// Render fully before the modal is attached, so there is never an empty frame
		if (startInSearch) {
			this.setCollapsed(false);
			this.enterSearch();
		} else {
			this.setCollapsed(true);
			this.renderGroup(this.commands);
		}

		this.scope.register(null, null, this.handleKey.bind(this));
	}

	async onOpen() {
		super.onOpen();

		this.isOpen = true;

		if (this.searchMode)
			this.inputEl?.focus();

		// Content was rendered in the constructor. Only start the expand timer if collapsed
		// (never on mobile: no waiting on the keyboard, suggestions are touch targets).
		if (this.isCollapsed)
			this.setExpandTimer();

		await this.setupKeyboard();
	}

	async onClose() {
		super.onClose();

		this.isOpen = false;
		this.clearExpandTimer();

		await this.keyboardShowHandler?.remove();
		await this.keyboardHideHandler?.remove();

		this.keyboardShowHandler = null;
		this.keyboardHideHandler = null;

		if (Platform.isAndroidApp && (this.kbVisible || this.settings.showMobileKeyboard))
			await this.keyboard?.hide();
	}

	/* --------------------------------------- Keyboard --------------------------------------- */

	private get keyboard() {
		return window.Capacitor?.Plugins?.Keyboard;
	}

	private get repeatId(): string {
		return this.plugin.manifest.id + ':repeat-last';
	}

	private get searchId(): string {
		return this.plugin.manifest.id + ':search-commands';
	}

	/** Collapsing (delayed expand) only makes sense with a physical keyboard. */
	private canCollapse(): boolean {
		return this.settings.delay > 0 && !Platform.isMobile;
	}

	/** Programmatic keyboard control only works in the Android app. */
	private hasKeyboardToggle(): boolean {
		return Platform.isAndroidApp && !!this.keyboard;
	}

	private async setupKeyboard() {
		const kb = this.keyboard;
		if (!kb || !Platform.isAndroidApp)
			return;

		this.keyboardShowHandler = await kb.addListener('keyboardDidShow', () => {
			this.kbVisible = true;
			this.updateKeyboardButton();
		});

		this.keyboardHideHandler = await kb.addListener('keyboardDidHide', () => {
			this.kbVisible = false;
			this.updateKeyboardButton();

			// Hidden with our own button: stay open
			if (this.keepOpenOnHide) {
				this.keepOpenOnHide = false;
				return;
			}

			// Keyboard auto-shown by us, then dismissed by the user: dismiss the modal too
			if (this.isOpen && this.settings.showMobileKeyboard)
				this.close();
		});

		if (this.settings.showMobileKeyboard)
			await kb.show();
	}

	async toggleKeyboard() {
		const kb = this.keyboard;
		if (!kb)
			return;

		if (this.kbVisible) {
			this.keepOpenOnHide = true;
			window.setTimeout(() => this.keepOpenOnHide = false, 1000);
			await kb.hide();
		} else {
			await kb.show();
		}
	}

	private updateKeyboardButton() {
		this.kbEl?.toggleClass('spacekeys-btn-active', this.kbVisible);
	}

	/* ----------------------------------------- Lock ------------------------------------------ */

	toggleLock() {
		this.locked = !this.locked;
		this.updateLockIndicator();
	}

	private updateLockIndicator() {
		this.lockEl.toggleClass('spacekeys-lock-active', this.locked);
		setIcon(this.lockEl, this.locked ? 'lock' : 'lock-open');
	}

	/* ----------------------------------------- Edit ------------------------------------------ */

	/**
	 * Search: edit the selected command's binding. Panel: enter edit mode; used again inside a
	 * group, edit that group.
	 */
	private edit() {
		if (this.searchMode) {
			const command = this.results[this.selected];
			if (command)
				this.openEditor(null, command.id);

		} else if (!this.editing) {
			this.setEditing(true);

		} else if (this.keySequence.length > 0) {
			this.openEditor([...this.prefix(), ...this.keySequence]);

		} else {
			this.setEditing(false);
		}
	}

	private setEditing(status: boolean) {
		this.editing = status;
		this.editEl.toggleClass('spacekeys-btn-active', status);
		if (status) {
			this.clearExpandTimer();
			this.setCollapsed(false);
		}
		this.update();
	}

	private isEditKey(evt: KeyboardEvent, key: string | null | undefined): boolean {
		return evt.ctrlKey && !evt.altKey && !evt.metaKey && key?.toLowerCase() === 'e';
	}

	/** Keys leading to the group this panel was opened at. */
	private prefix(): KeyPress[] {
		let prefix: KeyPress[] = [];
		this.plugin.keymap.walk((item, keys) => {
			if (item === this.rootGroup)
				prefix = keys;
		});
		return prefix;
	}

	private openEditor(keys: KeyPress[] | null, commandId?: string) {
		this.close();
		new EditBindingModal(this.plugin, keys, commandId).open();
	}

	/* --------------------------------------- Expand/collapse -------------------------------------- */

	/**
	 * Set the timer to expand the suggestions part of the modal if delay is enabled.
	 * If there is currently a timer in progress, reset it.
	 */
	private setExpandTimer() {
		this.clearExpandTimer();
		if (this.isOpen && this.isCollapsed)
			this.timeoutHandle = window.setTimeout(() => this.delayedExpand(), this.settings.delay);
	}

	/**
	 * Clear the expand timer if set.
	 */
	private clearExpandTimer() {
		if (this.timeoutHandle !== null)
			window.clearTimeout(this.timeoutHandle);
		this.timeoutHandle = null;
	}

	/**
	 * Called when the expand timer completes.
	 */
	private delayedExpand() {
		this.timeoutHandle = null;
		if (this.isOpen)
			this.setCollapsed(false);
	}

	/**
	 * Add/remove collapsed CSS class on modal, which hides the suggestions.
	 *
	 * If the delay is enabled, the collapsed status is set when closed and unset after opening.
	 * If the delay is disabled, this will remove the collapsed status regardless of argument value.
	 */
	private setCollapsed(status: boolean) {
		status = status && this.canCollapse();
		this.isCollapsed = status;
		this.containerEl.toggleClass('spacekeys-modal-collapsed', status);
	}

	/* --------------------------------- Handle keypresses + update --------------------------------- */

	/**
	 * Handle keypress.
	 */
	handleKey(evt: KeyboardEvent, ctx: KeymapContext) {
		if (this.searchMode) {
			this.handleSearchKey(evt, ctx);
			return;
		}

		// Handle special keys to ignore
		const IGNORED_KEYS = [
			// Modifiers
			"AltGraph",

			// Lock keys
			"CapsLock",
			"NumLock",
			"ScrollLock",

			// IME / composition
			"Dead",
			"Compose",
			"Process"
		];
		if (evt.repeat || evt.isComposing || IGNORED_KEYS.includes(ctx.key ?? "")) {
			return;
		}

		// Unless the keymap binds it here
		if (this.isEditKey(evt, ctx.key) && this.commands.find([...this.keySequence, KeyPress.fromEvent(evt)]) === null) {
			this.edit();
			evt.preventDefault();
			return;
		}

		// (Re)set expand timer
		if (this.settings.delay > 0 && !this.editing)
			this.setExpandTimer();

		// Backspace goes back one key, unless the keymap binds it here
		if (ctx.key == 'Backspace' && this.commands.find([...this.keySequence, KeyPress.fromEvent(evt)]) === null) {
			if (this.keySequence.length == 0) {
				this.close();
			} else {
				this.keySequence.pop();
				this.update();
			}
			evt.preventDefault();
			return;
		}

		// Toggle lock
		if (ctx.key === '\\') {
			this.toggleLock();
			evt.preventDefault();
			return;
		}

		this.keySequence.push(KeyPress.fromEvent(evt));
		this.update();

		evt.preventDefault();
	}

	/**
	 * Update after current key sequence changed.
	 */
	update() {
		const item = this.commands.find(this.keySequence);

		if (this.editing && !(item instanceof KeymapGroup)) {
			// Nothing bound here: stay where we were
			if (item === null)
				this.keySequence.pop();
			else
				this.openEditor([...this.prefix(), ...this.keySequence]);
			return;
		}

		// Single command or macro, run it. A macro runs through its own registered command.
		if (item instanceof KeymapCommand || item instanceof KeymapMacro) {
			const commandId = item instanceof KeymapCommand ? item.command_id : this.plugin.macroIds.get(item) ?? '';

			// Search switches this modal to search mode in place, instead of running a command
			if (commandId === this.searchId) {
				this.keySequence.pop();
				this.enterSearch();
				return;
			}

			const shouldPersist = this.locked || item.persist;
			this.execCommand(commandId);
			if (shouldPersist) {
				// Stay in the current group — pop only the last key so the group re-renders
				this.keySequence.pop();
				this.update();
			} else {
				this.close();
			}
			return;
		}

		// Open file
		if (item instanceof KeymapFile) {
			const shouldPersist = this.locked || item.persist;
			this.openFile(item.file_path);
			if (shouldPersist) {
				this.keySequence.pop();
				this.update();
			} else {
				this.close();
			}
			return;
		}

		// No valid selection
		if (item === null) {
			this.invalidKeys();
			this.close();
			return;
		}

		// Otherwise group

		// Auto-lock if the current group has persist:true
		if (item instanceof KeymapGroup && item.persist && !this.locked) {
			this.locked = true;
			this.updateLockIndicator();
		}

		this.renderGroup(item);
	}

	/**
	 * Render status + suggestions for a group.
	 * Built off-DOM and swapped in one go, so there is no empty frame between updates.
	 */
	private renderGroup(group: KeymapGroup) {
		const isEmpty = this.keySequence.length == 0;
		this.statusEl.toggleClass('spacekeys-modal-status-empty', isEmpty);
		this.renderTrail();

		// Todo: empty command group
		const frag = document.createDocumentFragment();
		for (const suggestion of this.getSuggestions(group)) {
			const el = frag.createEl('div');
			el.addEventListener('click', () => {
				this.keySequence.push(suggestion.key);
				this.update();
			});
			this.renderSuggestion(suggestion, el);
		}
		this.suggestionsEl.replaceChildren(frag);
		this.suggestionsEl.scrollTop = 0;
	}

	/**
	 * Render the key trail. Every key but the last is clickable and jumps back to that panel.
	 */
	private renderTrail() {
		const frag = document.createDocumentFragment();

		if (this.keySequence.length == 0) {
			const text = this.editing ? '<press a key to edit>' : '<waiting on input>';
			frag.createEl('span', {cls: 'spacekeys-trail-empty', text});
		} else {
			// Blank crumb for the root panel, so it can be reached without a keyboard
			const root = frag.createEl('span', {
				cls: 'spacekeys-crumb',
				text: '\u00a0',
				attr: {role: 'button', 'aria-label': 'Back to root'},
			});
			root.addEventListener('click', () => {
				this.keySequence = [];
				this.update();
			});
		}

		const last = this.keySequence.length - 1;
		this.keySequence.forEach((key, i) => {
			const isLast = i === last;
			const crumb = frag.createEl('span', {
				cls: 'spacekeys-crumb' + (isLast ? ' spacekeys-crumb-current' : ''),
				text: key.repr(true),
			});
			if (!isLast) {
				crumb.setAttr('role', 'button');
				crumb.addEventListener('click', () => {
					this.keySequence = this.keySequence.slice(0, i + 1);
					this.update();
				});
			}
		});

		this.statusEl.replaceChildren(frag);
	}

	/**
	 * Get list of next suggested keypress based on currently selected command group.
	 * Filters out unavailable commands and sorts.
	 */
	getSuggestions(group: KeymapGroup): CommandSuggestion[] {
		const suggestions: CommandSuggestion[] = [];
		const available = new Set(listAvailableCommands(this.app).map(c => c.id));

		for (const child of group.children) {
			const command = child.item instanceof KeymapCommand
				? getCommandById(this.app, child.item.command_id)
				: null;

			// Edit mode shows everything, so broken entries can be fixed
			if (this.editing) {
				suggestions.push({ key: child.key, item: child.item, command });
				continue;
			}

			// Hide commands that aren't registered on this platform or can't run right now
			if (child.item instanceof KeymapCommand && (command === null || !available.has(command.id)))
				continue;
			// Only the first macro step is checked for context, as it may set up the later ones
			if (child.item instanceof KeymapMacro && !(
				child.item.command_ids.every(id => getCommandById(this.app, id))
				&& available.has(child.item.command_ids[0])
			))
				continue;

			suggestions.push({ key: child.key, item: child.item, command });
		}

		suggestions.sort(this.compareSuggestions.bind(this));
		return suggestions;
	}

	/**
	 * Compare two suggestions for sorting.
	 * Sorts groups before commands, then by key according to KeyPress.compare.
	 */
	compareSuggestions(a: CommandSuggestion, b: CommandSuggestion): number {
		const a_group = a.item instanceof KeymapGroup;
		const b_group = b.item instanceof KeymapGroup;
		const a_file = a.item instanceof KeymapFile;
		const b_file = b.item instanceof KeymapFile;

		// Groups first
		if (a_group && !b_group)
			return -1;
		else if (b_group && !a_group)
			return 1;

		// Then files
		if (a_file && !b_file)
			return -1;
		else if (b_file && !a_file)
			return 1;

		// Then by key
		return KeyPress.compare(a.key, b.key);
	}

	/* ------------------------------------------ Rendering ----------------------------------------- */

	renderKey(key: KeyPress, el: HTMLElement) {
		const repr = key.repr(true);
		el.addClass('spacekeys-suggestion-key');
		// el.appendText(repr);
		el.createEl('kbd', {text: repr});
	}

	renderSuggestion(suggestion: CommandSuggestion, el: HTMLElement): void {
		el.addClass('spacekeys-suggestion');

		let description = suggestion.item.description;

		if (suggestion.item instanceof KeymapCommand) {
			// Single command
			el.addClass('spacekeys-command');

			if (suggestion.command) {
				if (suggestion.command.id === this.repeatId) {
					// Custom formatting for repeat last
					if (this.plugin.lastCommand)
						// Use description of command to be repeated
						description ??= 'Repeat: ' + this.getCommandDescription(this.plugin.lastCommand.name);
					else
						// No last command, style as invalid
						el.addClass('spacekeys-invalid');
				}

				// Regular command, use command's description
				description ??= this.getCommandDescription(suggestion.command.name);
			} else {
				// Command not found
				el.addClass('spacekeys-invalid');
				description ??= suggestion.item.command_id;
			}

		} else if (suggestion.item instanceof KeymapMacro) {
			el.addClass('spacekeys-command');
			description ??= `Macro (${suggestion.item.command_ids.length} steps)`;

		} else if (suggestion.item instanceof KeymapFile) {
			// File reference
			el.addClass('spacekeys-file');
			description ??= `Open: ${suggestion.item.file_path}`;

		} else {
			// Group
			el.addClass('spacekeys-group');
		}

		const keyEl = el.createEl('div');
		this.renderKey(suggestion.key, keyEl);

		el.createEl('div', {cls: 'spacekeys-suggestion-label', text: description ?? '?'});

		el.setAttr('title', description);
	}

	getCommandDescription(cmdname: string): string {
		// Remove part of command name before colon
		return /^.+:\s*(.*)/.exec(cmdname)?.[1] ?? cmdname;
	}

	/* -------------------------------------- Handle selections ------------------------------------- */

	/**
	 * Try executing the command.
	 */
	execCommand(command_id: string): void {
		const command = getCommandById(this.app, command_id);

		if (command) {

			// Execute the selected command.
			// This is done after a short delay, which should give the model time to close and allow
			// focus to return to the original context (otherwise some commands might not execute).
			window.setTimeout(
				// @ts-expect-error: not-typed
				() => this.app.commands.executeCommand(command),
				this.settings.execDelay,
			);

			// Record as last command executed
			if (command.id !== this.repeatId) {
				this.plugin.lastCommand = command;
				this.plugin.usage.record(command.id);
			}

		} else {
			console.warn('Spacidian: command not available on this platform:', command_id);
		}
	}


	/* ----------------------------------------- Search ----------------------------------------- */

	/**
	 * Switch to search mode in place. Same modal, same bar: the input replaces the key trail and
	 * the suggestions become a list of all commands, so there is no close/open in between.
	 */
	private enterSearch() {
		this.searchMode = true;
		this.editing = false;
		this.editEl.removeClass('spacekeys-btn-active');
		this.containerEl.addClass('spacekeys-search-mode');
		this.clearExpandTimer();
		this.setCollapsed(false);

		if (this.allCommands.length == 0) {
			this.assigned = this.plugin.keymap.assignedCommands(m => this.plugin.macroIds.get(m));
			const hasKeys = (c: Command) => (this.assigned[c.id]?.length ?? 0) > 0;

			// Recently used first, then commands bound in the keymap, then alphabetical
			const usage = this.plugin.usage;
			const commands = listAvailableCommands(this.app).sort((a, b) =>
				Number(hasKeys(b)) - Number(hasKeys(a)) || a.name.localeCompare(b.name));
			const recent = commands
				.filter(c => usage.last(c.id) > 0)
				.sort((a, b) => usage.last(b.id) - usage.last(a.id))
				.slice(0, 10);
			this.allCommands = [...recent, ...commands.filter(c => !recent.includes(c))];
		}

		const frag = document.createDocumentFragment();
		const iconEl = frag.createEl('span', {cls: 'spacekeys-search-icon'});
		setIcon(iconEl, 'search');
		const input = frag.createEl('input', {
			type: 'text',
			cls: 'spacekeys-search-input',
			attr: {
				placeholder: 'Search commands...',
				spellcheck: 'false',
				autocomplete: 'off',
				autocapitalize: 'off',
			},
		});
		input.addEventListener('input', () => this.renderSearchResults(input.value));
		this.inputEl = input;

		this.statusEl.toggleClass('spacekeys-modal-status-empty', false);
		this.statusEl.replaceChildren(frag);

		this.renderSearchResults('');
		input.focus();
	}

	/**
	 * Back to the key panels, at the key sequence we left.
	 */
	private exitSearch() {
		this.searchMode = false;
		this.inputEl = null;
		this.containerEl.removeClass('spacekeys-search-mode');
		this.update();
	}

	private handleSearchKey(evt: KeyboardEvent, ctx: KeymapContext) {
		if (evt.isComposing)
			return;

		const key = ctx.key ?? evt.key;
		const ctrl = evt.ctrlKey && !evt.altKey && !evt.metaKey;

		if (this.isEditKey(evt, key))
			this.edit();
		else if (key === 'ArrowDown' || (ctrl && (key === 'n' || key === 'j')))
			this.moveSelection(1);
		else if (key === 'ArrowUp' || (ctrl && (key === 'p' || key === 'k')))
			this.moveSelection(-1);
		else if (key === 'Enter')
			this.runSelected();
		else if (key === 'Backspace' && !this.inputEl?.value)
			// Empty query: back to the key panels
			this.exitSearch();
		else
			// Everything else is typing, let the input have it
			return;

		evt.preventDefault();
	}

	private renderSearchResults(query: string) {
		const MAX_RESULTS = 100;
		const q = query.trim();

		let matches: {command: Command, result: SearchResult | null}[];
		if (q) {
			const search = prepareFuzzySearch(q);
			matches = [];
			for (const command of this.allCommands) {
				const result = search(command.name);
				if (result)
					matches.push({command, result});
			}
			const usage = this.plugin.usage;
			matches.sort((a, b) =>
				b.result!.score + usage.boost(b.command.id) - (a.result!.score + usage.boost(a.command.id)));
		} else {
			matches = this.allCommands.map(command => ({command, result: null}));
		}
		matches = matches.slice(0, MAX_RESULTS);

		this.results = matches.map(m => m.command);
		this.selected = 0;

		const frag = document.createDocumentFragment();

		matches.forEach(({command, result}, i) => {
			const el = frag.createEl('div', {cls: 'spacekeys-suggestion spacekeys-command'});
			el.addEventListener('click', () => {
				this.selected = i;
				this.runSelected();
			});

			const labelEl = el.createEl('span', {cls: 'spacekeys-suggestion-label'});
			if (result)
				renderResults(labelEl, command.name, result);
			else
				labelEl.setText(command.name);

			// Native hotkeys, then leader key sequences
			const auxEl = el.createEl('span', {cls: 'spacekeys-suggestion-aux'});
			for (const hotkey of getCommandHotkeys(this.app, command.id))
				auxEl.createEl('span', {cls: 'spacekeys-chip', text: hotkey});

			for (const seq of this.assigned[command.id] ?? []) {
				const seqEl = auxEl.createEl('span', {cls: 'spacekeys-seq'});
				for (const kp of seq)
					seqEl.createEl('span', {cls: 'spacekeys-chip spacekeys-chip-leader', text: kp.repr(true)});
			}
		});

		if (matches.length == 0)
			frag.createEl('div', {cls: 'spacekeys-empty', text: 'No matching commands'});

		this.suggestionsEl.replaceChildren(frag);
		this.suggestionsEl.scrollTop = 0;
		this.updateSelection();
	}

	private moveSelection(delta: number) {
		const n = this.results.length;
		if (n == 0)
			return;
		this.selected = (this.selected + delta + n) % n;
		this.updateSelection();
	}

	private updateSelection() {
		const rows = Array.from(this.suggestionsEl.children) as HTMLElement[];
		rows.forEach((row, i) => row.toggleClass('is-selected', i === this.selected));
		rows[this.selected]?.scrollIntoView({block: 'nearest'});
	}

	private runSelected() {
		const command = this.results[this.selected];
		if (!command)
			return;

		this.execCommand(command.id);
		if (!this.locked)
			this.close();
	}

	/**
	 * Create notice of invalid/unassigned key sequence.
	 */
	invalidKeys(): void {
		const keyseq = keySeqBasicRepr(this.keySequence);
		const frag = document.createDocumentFragment();
		frag.appendText('Invalid key sequence: ');
		frag.createEl('code', {text: keyseq});
		new Notice(frag);
	}

	/**
	 * Open file.
	 */
	openFile(file_path: string): void {
		const file = findFileByName(this.app.vault, file_path);
		if (file)
			openFile(this.app, file, { newLeaf: 'tab' });
		else
			new Notice(`File not found: ${file_path}`);
	}
}


/* ---------------------------------------------------------------------------------------------- */
/*                                          Other modals                                          */
/* ---------------------------------------------------------------------------------------------- */


/**
 * Modal for finding command IDs.
 */
export class FindCommandModal extends FuzzySuggestModal<Command> {
	// readonly plugin: SpacekeysPlugin;
	assignedCommands: Record<string, KeyPress[][]>;

	constructor(plugin: SpacekeysPlugin) {
		super(plugin.app);
		// this.plugin = plugin;
		this.assignedCommands = plugin.keymap.assignedCommands();
		this.initContents();

		this.scope.register(['Ctrl'], 'Enter', (evt: KeyboardEvent, ctx: KeymapContext) => {
			// Also not part of the public API
			// @ts-expect-error: not-typed
			this.chooser.useSelectedItem(evt);
		});
	}

	private initContents() {
		this.modalEl.addClass('spacekeys-find-command-modal');

		addModalTitle(this, 'find command', {spacekeys: true});

		this.setInstructions([
			{command: '↵', purpose: 'Copy ID'},
			{command: 'Ctrl + ↵', purpose: 'Insert ID'},
		]);
	}

	getItems(): Command[] {
		return listCommands(this.app);
	}

	getItemText(command: Command): string {
		return command.name + ' ' + command.id;
	}

	renderSuggestion(item: FuzzyMatch<Command>, el: HTMLElement): void {
		// This is the structure of items in the command palette:
		el.addClass('mod-complex');
		const contentEl = el.createEl('div', {cls: 'suggestion-content'});
		const titleEl = contentEl.createEl('span', {cls: 'suggestion-title'});
		const auxEl = el.createEl('div', {cls: 'suggestion-aux'});


		// This adds the text with <span>'s highlighting the matched text
		super.renderSuggestion(item, titleEl);

		// Show key sequences for commands in key map
		if (item.item.id in this.assignedCommands) {
			el.addClass('spacekeys-is-assigned');
			const keyseqs = this.assignedCommands[item.item.id];

			for (let i = 0; i < keyseqs.length; i++) {
				if (i > 0)
					auxEl.appendText(', ');
				const keysEl = auxEl.createEl('kbd', {cls: 'spacekeys-key-sequence'});
				for (let j = 0; j < keyseqs[i].length; j++) {
					if (j > 0)
						keysEl.appendText(' ');
					keysEl.appendText(keyseqs[i][j].repr(true));
				}
			}
		}
	}

	onChooseItem(item: Command, evt: MouseEvent | KeyboardEvent): void {
		if (evt.ctrlKey)
			this.insertCommand(item);
		else
			this.copyCommand(item);
	}

	/**
	 * Copy command ID to clipboard.
	 */
	copyCommand(command: Command) {
		navigator.clipboard.writeText(command.id);
		new Notice('Copied to clipboard: ' + command.id);
	}

	/**
	 * Insert command into active document.
	 */
	insertCommand(command: Command) {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (view) {
			const editor = view.editor;
			editor.replaceSelection(command.id);
		} else {
			new Notice('No active editor');
		}
	}
}


/**
 * Modal for translating keypresses into keycodes.
 */
export class KeycodeGeneratorModal extends Modal {

	private keycodes: string = '';
	private text: HTMLInputElement;

	constructor(app: App) {
		super(app);
		this.initContents();
		this.scope.register(null, null, this.handleKey.bind(this));
	}

	private initContents() {
		this.setTitle('Key code finder');

		const instructions = `
		Enter one or more keypresses to get their key codes.
		Press Esc to close the modal and copy the key codes to the clipboard.
		`;
		this.contentEl.createEl('p', {text: instructions});

		this.text = this.contentEl.createEl('input', {type: 'text'});
		this.text.addClass('spacekeys-key-code-generator');
		this.text.readOnly = true;
	}

	handleKey(evt: KeyboardEvent, ctx: KeymapContext) {
		const kp = KeyPress.fromEvent(evt);
		const code = unparseKey(kp);
		if (this.keycodes)
			this.keycodes += " ";
		this.keycodes += code;
		this.text.value = this.keycodes;

		evt.preventDefault();
	}

	onClose() {
		super.onClose();

		if (this.keycodes) {
			navigator.clipboard.writeText(this.keycodes);
			new Notice('Key code(s) copied to clipboard');
		}
	}
}
