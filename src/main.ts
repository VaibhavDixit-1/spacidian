import {
	Plugin, Notice, Setting, Modal, Scope, TAbstractFile,
	KeymapContext, KeymapEventHandler, MarkdownView, debounce, Command
} from 'obsidian';

import { KeymapGroup, KeymapMacro, KeyPress } from "src/keys";
import { HotkeysModal, FindCommandModal, HotkeysModalSettings, DEFAULT_HOTKEYSMODAL_SETTINGS, KeycodeGeneratorModal } from "src/modals";
import { parseKeymapMD, parseKeymapYAML, KeymapParseError, guessKeymapFileFormat, codeBlockRange, makeKeymapMarkdown } from 'src/keymapfile';
import { editKeymapYAML, BindingChange } from 'src/keymapedit';
import { getCommandById, getVimState, isInserting } from 'src/obsidian-utils';
import { SpacekeysSettingTab } from 'src/settings';
import { assert, UserError, recursiveDefaults, hasPendingVimInput } from 'src/util';
import { INCLUDED_KEYMAPS_YAML } from 'src/include';
import { debug_log } from 'src/debug';
import { applyAppearance, removeAppearance, trackKeyboard } from 'src/appearance';
import { CommandUsage } from 'src/usage';


export interface SpacekeysSettings {
	pluginVersion?: string,
	keymapFile: {
		path: string | null,
		extend: boolean,
	},
	modal: HotkeysModalSettings,
	activateOnSpace: 'disabled' | 'enabled' | 'markdown_only',
	// CSS variable overrides from the settings tab
	cssVars: Record<string, string> | null,
}


const DEFAULT_SETTINGS: SpacekeysSettings = {
	keymapFile: {
		path: null,
		extend: false,
	},
	modal: DEFAULT_HOTKEYSMODAL_SETTINGS,
	activateOnSpace: 'disabled',
	cssVars: null,
};


interface TryLoadKeymapOptions {
	allowDefault?: boolean,
	notifySuccess?: boolean,
	onError?: null | 'notice' | 'modal',
}


/**
 * Get a builtin keymap by name.
 */
function getBuiltinKeymap(name: string): KeymapGroup | null {
	if (!(name in INCLUDED_KEYMAPS_YAML)) {
		console.error('No builtin keymap named ' + name);
		return null;
	}

	const yaml = INCLUDED_KEYMAPS_YAML[name];

	try {
		return parseKeymapYAML(yaml);
	} catch (e) {
		console.error('Error parsing default keymap ' + name);
		if (e instanceof KeymapParseError)
			console.error(e.message, e.path, e.data);
		else
			console.error(e);
	}

	return null;
}


/**
 * Deterministic command id suffix for a key sequence: registering the same keys again replaces the
 * command instead of adding a duplicate, even if removal didn't work.
 */
function keysId(keys: KeyPress[]): string {
	return Array.from(keys.map(k => k.repr()).join(' '))
		.map(c => /[a-zA-Z0-9]/.test(c) ? c : '_' + c.codePointAt(0)!.toString(16))
		.join('');
}


export default class SpacekeysPlugin extends Plugin {
	settings: SpacekeysSettings;
	keymap: KeymapGroup;
	lastCommand: Command | null = null;
	usage = new CommandUsage(this);
	groupCommandIds: string[] = [];
	// Full command id of each macro in the current keymap
	macroIds = new Map<KeymapMacro, string>();
	private macroRunning = false;
	spaceHandler: KeymapEventHandler | null = null;
	// Debounced reload function to avoid frequent reloading.
	// May not be entirely necessary, file autosaving while editing is already debounced.
	private debouncedReloadKeymap = debounce(
		() => this.tryLoadKeymap({notifySuccess: false}),
		500, // Delay (ms)
		true  // Call after the delay
	);

	async onload() {
		console.log('Loading plugin: Spacidian');
		debug_log('development build');

		this.registerCommands()

		// Load default keymap
		this.keymap = getBuiltinKeymap('default') ?? new KeymapGroup();
		this.registerGroupCommands();

		await this.loadSettings();
		await this.usage.load();

		applyAppearance(this);
		trackKeyboard(this);

		this.addSettingTab(new SpacekeysSettingTab(this.app, this));

		this.updateSpaceHandler();

		// Load keymap from file if path set in settings
		// Do this once Obsidian has finished loading, otherwise the file will be falsely reported
		// as missing.
		this.app.workspace.onLayoutReady(() => {
			if (this.settings.keymapFile.path)
				this.tryLoadKeymap({notifySuccess: false});

			// 'create' and 'rename' cover a keymap file that arrives later through sync
			const reload = (file: TAbstractFile) => {
				if (file.path === this.settings.keymapFile.path)
					this.debouncedReloadKeymap();
			};
			this.registerEvent(this.app.vault.on('modify', reload));
			this.registerEvent(this.app.vault.on('create', reload));
			this.registerEvent(this.app.vault.on('rename', reload));
		});
	}

	onunload() {
		this.updateSpaceHandler(false);
		removeAppearance(this);
	}

	private registerCommands(): void {
		this.addCommand({
			id: 'leader',
			name: 'Leader',
			callback: () => this.activateLeader(),
		});

		this.addCommand({
			id: 'load-keymap',
			name: 'Reload keymap',
			callback: () => this.tryLoadKeymap({onError: 'modal'}),
		});

		this.addCommand({
			id: 'find-command',
			name: 'Find command ID',
			callback: () => {
				new FindCommandModal(this).open();
			},
		});

		this.addCommand({
			id: 'get-keycode',
			name: 'Get key code',
			callback: () => {
				new KeycodeGeneratorModal(this.app).open();
			},
		});

		this.addCommand({
			id: 'repeat-last',
			name: 'Repeat last command',
			callback: () => this.repeatLastCommand(),
		});

		this.addCommand({
			id: 'search-commands',
			name: 'Search commands',
			callback: () => new HotkeysModal(this, undefined, true).open(),
		});
	}

	/**
	 * Register one Obsidian command per top-level keymap group and per macro.
	 * Called after the keymap is loaded/reloaded.
	 */
	registerGroupCommands(): void {
		// Unregister previously registered commands.
		// Plugin.removeCommand (public, Obsidian 1.7.2+) takes the id without the plugin prefix.
		for (const id of this.groupCommandIds) {
			const self = this as any;
			if (typeof self.removeCommand === 'function')
				self.removeCommand(id);
			else
				(this.app as any).commands.removeCommand(`${this.manifest.id}:${id}`);
		}
		this.groupCommandIds = [];

		for (const child of this.keymap.children) {
			if (!(child.item instanceof KeymapGroup))
				continue;

			const group = child.item;
			const keyRepr = child.key.repr();
			const label = group.description ?? `Group ${keyRepr}`;

			// Deterministic id, see keysId()
			const id = `group-${keysId([child.key])}`;

			this.addCommand({
				id,
				name: label,
				callback: () => new HotkeysModal(this, group).open(),
			});
			this.groupCommandIds.push(id);
		}

		this.macroIds.clear();
		this.keymap.walk((item, keys) => {
			if (!(item instanceof KeymapMacro))
				return;

			const id = `macro-${keysId(keys)}`;
			this.addCommand({
				id,
				name: item.description ?? `Macro ${keys.map(k => k.repr()).join(' ')}`,
				callback: () => this.runMacro(item),
			});
			this.groupCommandIds.push(id);
			this.macroIds.set(item, `${this.manifest.id}:${id}`);
		});
	}

	/**
	 * Run a macro's commands in order, stopping at the first one that can't run.
	 */
	async runMacro(macro: KeymapMacro): Promise<void> {
		// Also stops a macro that includes itself
		if (this.macroRunning) {
			new Notice('A macro is already running');
			return;
		}

		// Check everything first, so a macro never runs only partly on another platform
		const commands = macro.command_ids.map(id => getCommandById(this.app, id));
		const missing = macro.command_ids.filter((_, i) => !commands[i]);
		if (missing.length) {
			new Notice('Macro not run, unavailable: ' + missing.join(', '));
			return;
		}

		const delay = macro.delay ?? this.settings.modal.execDelay;
		this.macroRunning = true;
		try {
			for (const [i, command] of commands.entries()) {
				if (i > 0)
					await new Promise(resolve => window.setTimeout(resolve, delay));

				// @ts-expect-error: not-typed
				if (this.app.commands.executeCommand(command) === false) {
					new Notice('Macro stopped at: ' + command!.name);
					break;
				}
			}
		} finally {
			this.macroRunning = false;
		}
	}

	async loadSettings() {
		const loaded = (await this.loadData()) ?? {};
		// Before 'layout' existed, only the phone column count was stored
		const oldColumns = loaded.modal?.layout ? undefined : loaded.modal?.phoneColumns;

		// Drops keys of removed settings
		this.settings = recursiveDefaults<SpacekeysSettings>(loaded, structuredClone(DEFAULT_SETTINGS));

		if (oldColumns)
			this.settings.modal.layout.phone.columns = oldColumns;

		// No longer editable (replaced by columns and rows)
		for (const name of ['suggestions-column-width', 'suggestion-max-width', 'modal-max-height'])
			delete this.settings.cssVars?.[`--spacekeys-${name}`];
	}

	/**
	 * data.json was changed from outside, usually by sync.
	 */
	async onExternalSettingsChange() {
		removeAppearance(this);
		await this.loadSettings();
		applyAppearance(this);
		this.updateSpaceHandler();
		await this.tryLoadKeymap({allowDefault: true, notifySuccess: false});
	}

	async saveSettings() {
		this.settings.pluginVersion = this.manifest.version;
		await this.saveData(this.settings);
		applyAppearance(this);
		this.updateSpaceHandler();
	}

	/**
	 * Activate the leader modal.
	 */
	activateLeader() {
		new HotkeysModal(this).open();
	}

	/**
	 * Repeat the last command executed by the leader modal.
	 */
	repeatLastCommand() {
		if (!this.lastCommand)
			new Notice('No last command to repeat');
		else if (this.lastCommand.id === this.manifest.id + ':repeat-last')
			// This shouldn't happen, should have been checked in HotkeysModal
			console.warn('Last command was repeat-last!')
		else
			// @ts-expect-error: not-typed
			this.app.commands.executeCommand(this.lastCommand);
	}

	/**
	 * Check if activate-on-space behavior is enabled in config.
	 */
	isActivateOnSpaceEnabled() : boolean {
		// Explicit check of positive values in case the option wasn't loaded correctly
		const value = this.settings.activateOnSpace;
		return value == 'enabled' || value == 'markdown_only';
	}

	/**
	 * Register or unregister handler func depending on settings.activateOnSpace.
	 */
	updateSpaceHandler(activate: boolean | null = null) {
		activate = activate ?? this.isActivateOnSpaceEnabled();
		const scope: Scope = this.app.scope;

		if (activate) {
			if (this.spaceHandler === null) {
				debug_log('Registering space event handler');
				this.spaceHandler = scope.register([], ' ', this.handleSpace.bind(this));
			}
		} else if (this.spaceHandler !== null) {
			debug_log('Unregistering space event handler');
			scope.unregister(this.spaceHandler);
			this.spaceHandler = null;
		}
	}

	/**
	 * Handle space key when "Activate on space" option enabled.
	 *
	 * Note: it's undocumented, but apparently returning true from the scope hander function
	 * means preventDefault() is NOT called on the event.
	 */
	handleSpace(evt: KeyboardEvent, ctx: KeymapContext): boolean {
		if (!this.isActivateOnSpaceEnabled())
			return true;

		// Held key or IME composition
		if (evt.repeat || evt.isComposing)
			return true;

		debug_log('handleSpace()');

		const rejected = this.shouldRejectSpace();
		if (rejected) {
			debug_log('Activate on space rejected: ' + rejected);
			return true;
		}

		// Activate
		this.activateLeader();
		return false;
	}

	/**
	 * Check if we should reject activate-on-space.
	 *
	 * @returns Reason for rejection (to be logged in debug mode), or null if not rejected.
	 */
	shouldRejectSpace(): string | null {
		// Modal scopes pass unhandled keys on to the root scope, so check for popups explicitly.
		// This includes our own panel. activeDocument: popout windows have their own document.
		if (activeDocument.querySelector('.modal-container, .menu, .suggestion-container'))
			return 'Modal, menu or suggestion popup open';

		const mdview = this.app.workspace.getActiveViewOfType(MarkdownView);

		// Can't use getActiveViewOfType() for several relevant view types as they do not seem to
		// have their classes exposed publicly, have to use deprecated activeLeaf property.
		const activeViewType = this.app.workspace.activeLeaf?.view.getViewType();

		if (mdview && mdview.editor.hasFocus()) {
			debug_log('Editor focused');
			// In markdown view and main editor body is active.
			// Prevent if inserting (focused, and in Vim insert mode if applicable).
			if (isInserting(mdview))
				return 'Editor in insert mode';

			// Space is the argument of an unfinished command ("r ", "f ", "d ", "5 ")
			if (hasPendingVimInput(getVimState(mdview)))
				return 'Vim command pending';

		} else {
			debug_log('Editor not focused');

			// Prevent if non-Markdown views disabled in config.
			// We could still be in markdown view here, either in reading mode or editing the title.
			// The first is OK, the latter will get excluded below.
			if (!mdview && this.settings.activateOnSpace == 'markdown_only')
				return 'Not in markdown editor';

			// Prevent in web viewer leaf, as the below checks don't seem to work well.
			if (activeViewType === 'webviewer')
				return 'In webviewer';

			// Prevent in canvas view as space+drag is used to scroll.
			if (activeViewType === 'canvas')
				return 'In canvas';

			// Prevent if a text input element is focused.
			// This catches case of search sidebar, for example.
			// Space also presses buttons and opens selects.
			const focused = activeDocument.activeElement as HTMLElement | null;
			if (focused && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(focused.tagName))
				return 'form element focused';

			// Some additional input elements do not have input tags, but have the contentEditable
			// attribute. Prevent in this case as well.
			// (Note that this also applies to the Markdown edit area, but we checked that it's not
			// currently focused).
			if (focused?.isContentEditable)
				return 'Active element has contenteditable';
		}

		return null;
	}

	/**
	 * Load keymap from file specified in settings.
	 * @throws {UserError} - Error with user message if loading fails.
	 */
	async loadKeymap(): Promise<void> {

		const filename = this.settings.keymapFile.path;
		let contents: string;

		if (!filename)
			throw new UserError('Keymap file not set in plugin settings');

		// Check file exists
		const file = this.app.vault.getFileByPath(filename);
		if (file === null)
			throw new UserError('File not found');

		const format = guessKeymapFileFormat(filename);
		if (format == null)
			throw new UserError('Keymap file must be .md or .yml');

		debug_log('loading keymap from ' + filename);

		// Read file contents
		try {
			contents = await this.app.vault.cachedRead(file);
		} catch (e) {
			console.error(e);
			throw new UserError('Unable to read file', {context: e});
		}

		// Extend default?
		const parentKeymap = this.settings.keymapFile.extend && getBuiltinKeymap('default') || undefined;

		// Parse file contents
		try {
			if (format === 'markdown')
				this.keymap = parseKeymapMD(contents, parentKeymap);
			else
				this.keymap = parseKeymapYAML(contents, parentKeymap);

		} catch (e) {
			const details = e instanceof KeymapParseError ? e.message : null;
			throw new UserError('Parse error', {details, context: e});
		}
	}

	/**
	 * Add, change or delete one binding in the keymap file, creating the file if none is set.
	 */
	async saveBinding(change: BindingChange): Promise<void> {
		let path = this.settings.keymapFile.path;
		const create = !path;
		const extend = create || this.settings.keymapFile.extend;
		const base = extend && getBuiltinKeymap('default') || undefined;

		if (!path) {
			path = 'spacidian-keymap.md';
			for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++)
				path = `spacidian-keymap-${i}.md`;
			await this.app.vault.create(path, makeKeymapMarkdown(editKeymapYAML('items: {}', change, base)));
			this.settings.keymapFile = {path, extend};
			await this.saveSettings();
			new Notice('Spacidian: created keymap file ' + path);

		} else {
			const file = this.app.vault.getFileByPath(path);
			if (!file)
				throw new Error('keymap file not found');
			const markdown = guessKeymapFileFormat(path) === 'markdown';

			await this.app.vault.process(file, contents => {
				if (!markdown)
					return editKeymapYAML(contents, change, base);
				const range = codeBlockRange(contents);
				if (!range)
					throw new Error('no code block in keymap file');
				const yaml = editKeymapYAML(contents.substring(...range), change, base);
				return contents.substring(0, range[0]) + '\n' + yaml.replace(/^\n+/, '') + contents.substring(range[1]);
			});
		}

		await this.tryLoadKeymap({notifySuccess: false});
	}

	/**
	 * Attempt to reload the keymap and optionally display a notice/modal on success/failure.
	 * @param allowDefault - If true, load default keymap if file not set in config. Otherwise fail
	 *     with an error message.
	 * @param notifySuccess - If true, display a notice on success.
	 * @param onError - If 'notice', display a notice on error. If 'modal', show a modal with the
	 *     error message. If null, do not display anything.
	 * @returns {Object} rval
	 * @returns {boolean} rval.loaded - True if user keymap loaded successfully, false if default was used.
	 * @returns {Error} rval.error - Error object if loading failed, null otherwise.
	 */
	async tryLoadKeymap(
		{
			allowDefault = false,
			notifySuccess = true,
			onError = 'notice',
		}: TryLoadKeymapOptions = {},
	): Promise<{loaded: boolean, error: UserError | null}> {

		// If allowDefault is false and path not set, will error in loadKeymap()
		if (!this.settings.keymapFile.path && allowDefault) {
			const keymap = getBuiltinKeymap('default');
			assert(keymap);
			this.keymap = keymap;
			this.registerGroupCommands();
			return {loaded: false, error: null};
		}

		try {
			await this.loadKeymap();

		} catch (e) {
			if (!(e instanceof UserError))
				throw e;

			const msg = `Spacidian: failed to load keymap (${e.message})`;

			console.error(msg);
			if (e.context)
				console.error(e.context);

			if (onError === 'notice')
				new Notice(msg, 5000);
			else if (onError === 'modal')
				this.showLoadErrorModal(e);

			return {loaded: false, error: e};
		}

		if (notifySuccess)
			new Notice('Spacidian: keymap reloaded');
		this.registerGroupCommands();
		return {loaded: true, error: null};
	}

	/**
	 * Show a modal with a detailed error message if loading the keymap fails.
	 * @param err - The error to display.
	 */
	private showLoadErrorModal(err: UserError): void {
		const modal = new Modal(this.app);
		modal.setTitle('Spacidian: Error loading keymap');
		modal.modalEl.addClass('spacekeys-keymap-error');

		const dl = modal.contentEl.createEl('dl');

		function addItem(name: string, value?: string): HTMLElement {
			dl.createEl('dt', {text: name + ':'});
			let dd = dl.createEl('dd', {text: value ?? ''});
			return dd;
		}

		addItem('Error', err.message);
		addItem('File').createEl('code', {text: this.settings.keymapFile.path ?? '<unset>'});

		// Display more context if cause was KeymapParseError
		if (err.context instanceof KeymapParseError) {
			const { path, cause } = err.context;
			const detailsEl = addItem('Details');

			if (cause) {
				// Wrapped error from Obsidian parseYaml() function.
				// This contains multiline text, including a snipped of the YAML block itself.
				// Format as <pre>.
				detailsEl.createEl('pre', {text: cause.message});

			} else {
				detailsEl.setText(err.context.message);
			}

			if (path !== null) {
				const pathEl = addItem('YAML path');

				if (path)
					pathEl.createEl('code', {text: path.join('.')});
				else
					pathEl.setText('Root element');
			}

		} else if(err.details) {
			// Doesn't currently actually happen without parse error?
			addItem('Details', err.details);
		}

		// OK button
		new Setting(modal.contentEl)
			.addButton(btn => btn
				.setButtonText('OK')
				.setCta()
				.onClick(evt => modal.close()));

		modal.open();
	}
}

