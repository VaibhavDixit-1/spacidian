import {
	App, Plugin, PluginSettingTab, Notice, Setting, normalizePath, TFile, Modal, Scope,
	KeymapContext, KeymapEventHandler, MarkdownView, debounce, EventRef, Command
} from 'obsidian';

import { KeymapGroup, KeymapMacro, KeyPress } from "src/keys";
import { HotkeysModal, FindCommandModal, HotkeysModalSettings, DEFAULT_HOTKEYSMODAL_SETTINGS, KeycodeGeneratorModal, ModalVAlign, ModalHAlign } from "src/modals";
import { parseKeymapMD, parseKeymapYAML, KeymapParseError, guessKeymapFileFormat, KeymapFileFormat, makeKeymapMarkdown } from 'src/keymapfile';
import { ConfirmModal, getCommandById, getVimState, isInserting, openFile } from 'src/obsidian-utils';
import { assert, UserError, recursiveDefaults, hasPendingVimInput } from 'src/util';
import { INCLUDED_KEYMAPS_YAML } from 'src/include';
import { debug_log } from 'src/debug';
import { applyAppearance, removeAppearance, trackKeyboard } from 'src/appearance';
import { CommandUsage } from 'src/usage';


interface SpacekeysSettings {
	pluginVersion?: string,
	keymapFile: {
		path: string | null,
		format: KeymapFileFormat,
		extend: boolean,
		autoReload: boolean,
	},
	modal: HotkeysModalSettings,
	activateOnSpace: 'disabled' | 'enabled' | 'markdown_only',
	// CSS variable overrides from the settings tab
	cssVars: Record<string, string> | null,
}


const DEFAULT_SETTINGS: SpacekeysSettings = {
	keymapFile: {
		path: null,
		format: 'auto',
		extend: false,
		autoReload: false,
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
	// Event reference for file watcher, used to clean up when unloading the plugin
	private fileWatcher: EventRef | null = null;
	// Debounced reload function to avoid frequent reloading.
	// May not be entirely necessary, file autosaving while editing is already debounced.
	private debouncedReloadKeymap = debounce(
		() => this.tryLoadKeymap(),
		500, // Delay (ms)
		true  // Call after the delay
	);

	async onload() {
		console.log('Loading plugin: Spacekeys');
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
			if (this.settings.keymapFile.path) {
				this.tryLoadKeymap({notifySuccess: false});

				// Set up file watcher
				this.updateFileWatcher();
			}
		});
	}

	onunload() {
		this.updateSpaceHandler(false);
		this.updateFileWatcher(false);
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
		const loaded = await this.loadData();

		if (loaded === null) {
			// No saved settings
			this.settings = DEFAULT_SETTINGS;
			return;
		}

		// TODO: check loaded.pluginVersion, account for changes in settings format between versions
		this.settings = recursiveDefaults(loaded, DEFAULT_SETTINGS);
	}

	async saveSettings() {
		this.settings.pluginVersion = this.manifest.version;
		await this.saveData(this.settings);
		applyAppearance(this);

		// Update file watcher
		this.updateFileWatcher();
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

		// Get or guess format (Markdown or YAML)
		const format = guessKeymapFileFormat(filename, this.settings.keymapFile.format);
		if (format == null)
			throw new UserError('Could not guess format of file from extension')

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
			return {loaded: false, error: null};
		}

		try {
			await this.loadKeymap();

		} catch (e) {
			if (!(e instanceof UserError))
				throw e;

			const msg = `Spacekeys: failed to load keymap (${e.message})`;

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
			new Notice('Spacekeys: keymap reloaded');
		this.registerGroupCommands();
		return {loaded: true, error: null};
	}

	/**
	 * Show a modal with a detailed error message if loading the keymap fails.
	 * @param err - The error to display.
	 */
	private showLoadErrorModal(err: UserError): void {
		const modal = new Modal(this.app);
		modal.setTitle('Spacekeys: Error loading keymap');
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

	/**
	 * Update keymap file watcher.
	 */
	private updateFileWatcher(enable?: boolean): void {

		enable ??= this.settings.keymapFile.path && this.settings.keymapFile.autoReload || false;

		if (enable && !this.fileWatcher) {
			debug_log('Registering keymap file watcher');
			// Watch for file modifications
			this.fileWatcher = this.app.vault.on('modify', (file) => {
				// Check if modified file is our keymap file
				if (file.path === this.settings.keymapFile.path) {
					debug_log('Keymap file modified, reloading');
					this.debouncedReloadKeymap();
				}
			});
		}

		if (!enable && this.fileWatcher) {
			// Remove existing watcher
			debug_log('Unregistering keymap file watcher');
			this.app.vault.offref(this.fileWatcher);
			this.fileWatcher = null;
		}
	}
}


class SpacekeysSettingTab extends PluginSettingTab {
	plugin: SpacekeysPlugin;

	constructor(app: App, plugin: SpacekeysPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const {containerEl} = this;

		containerEl.empty();

		// Keymap file

		new Setting(containerEl)
			.setName('Spacekeys keymap file')
			.setDesc('YAML or Markdown file defining a custom keymap (see plugin description).')
			.setHeading()
			.addButton(btn => btn
				.setIcon('refresh-cw')
				.setTooltip('(Re)load keymap from file')
				.onClick(evt => this.plugin.tryLoadKeymap({onError: 'modal'}))
				.setClass('mod-cta')
			)
			.addButton(btn => btn
				.setIcon('file-plus-2')
				.setTooltip('Create file with default contents')
				.onClick(evt => this.createFile())
			)
			.addButton(btn => btn
				.setIcon('pencil')
				.setTooltip('Open file for editing')
				.onClick(evt => this.openFile())
			)
			.addButton(btn => btn
				.setIcon('external-link')
				.setTooltip('Show file in system explorer')
				.onClick(evt => this.showFile())
			);

		new Setting(containerEl)
			.setName('Path')
			.setDesc('Path to file within your vault, including extension (.md, .yml).')
			.addText(text => text
				.setPlaceholder('spacekeys.md')
				.setValue(this.plugin.settings.keymapFile.path ?? '')
				.onChange(async (value: string) => {
					value = value.trim();
					this.plugin.settings.keymapFile.path = value ? normalizePath(value) : null;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Format')
			.setDesc('Force parsing as specified format, or leave on "Auto" to determine based on file extension.')
			.addDropdown(dropdown => dropdown
				.addOptions({
					auto: 'Auto',
					markdown: 'Markdown',
					yaml: 'YAML',
				})
				.setValue(this.plugin.settings.keymapFile.format)
				.onChange(async (value: string) => {
					this.plugin.settings.keymapFile.format = value as KeymapFileFormat;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Extend default')
			.setDesc('File extends the default keymap instead of defining a new one.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.keymapFile.extend)
				.onChange(async (value: boolean) => {
					this.plugin.settings.keymapFile.extend = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Auto reload')
			.setDesc('Automatically reload keymap when file changed.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.keymapFile.autoReload)
				.onChange(async (value: boolean) => {
					this.plugin.settings.keymapFile.autoReload = value;
					await this.plugin.saveSettings();
				})
			);

		// Modal behavior

		new Setting(containerEl)
			.setHeading()
			.setName('Behavior');

		new Setting(containerEl)
			.setName('Activate on space')
			.setDesc('Space opens the panel when you are not typing. With Vim key bindings, that means outside insert mode.')
			.addDropdown(dropdown => dropdown
				.addOptions({
					disabled: 'Disabled',
					enabled: 'Enabled',
					markdown_only: 'Markdown only'
				})
				.setValue(this.plugin.settings.activateOnSpace)
				.onChange(async (value: string) => {
					this.plugin.settings.activateOnSpace = value as SpacekeysSettings['activateOnSpace'];
					await this.plugin.saveSettings();
					this.plugin.updateSpaceHandler();
				}));

		new Setting(containerEl)
			.setName('Delay')
			.setDesc('Delay before expanding suggestions modal (milliseconds).')
			.addText(text => text
				.setValue('' + this.plugin.settings.modal.delay)
				.onChange(async (value: string) => {
					const parsed = parseInt(value);
					this.plugin.settings.modal.delay = parsed > 0 ? parsed : 0;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Backspace undoes last keypress')
			.setDesc(
				'Pressing backspace while the leader modal is open undoes the last keypress. ' +
				'You can disable this to assign commands to the backspace key.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.backspaceReverts)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.backspaceReverts = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Backspace closes on empty')
			.setDesc('Attempting to undo the last keypress when there is no input closes the leader modal.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.backspaceCloses)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.backspaceCloses = value;
					await this.plugin.saveSettings();
				}));
		
		new Setting(containerEl)
			.setName('Show virtual keyboard on mobile')
			.setDesc('Show virtual keyboard on Android (iPhone is not supported). You can also click on the suggestions or use a physical keyboard.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.showMobileKeyboard)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.showMobileKeyboard = value;
					await this.plugin.saveSettings();
				}));

		// Appearance

		new Setting(containerEl)
			.setHeading()
			.setName('Appearance')
			.setDesc('Saved in data.json, so each device keeps its own unless you sync that file.');

		new Setting(containerEl)
			.setName('Style other palettes')
			.setDesc('Apply position, dimming and size to the quick switcher, command palette and other pickers.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.stylePalettes)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.stylePalettes = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Columns on phones')
			.addDropdown(dd => dd
				.addOptions({'1': '1', '2': '2', '3': '3'})
				.setValue(String(this.plugin.settings.modal.phoneColumns))
				.onChange(async (value: string) => {
					this.plugin.settings.modal.phoneColumns = Number(value);
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Max height on phones')
			.setDesc('Percentage of the space above the keyboard.')
			.addSlider(slider => slider
				.setLimits(30, 90, 5)
				.setValue(this.plugin.settings.modal.phoneHeight)
				.setDynamicTooltip()
				.onChange(async (value: number) => {
					this.plugin.settings.modal.phoneHeight = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Dim background')
			.setDesc('Dim the rest of the window when displaying key suggestions.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.dimBackground)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.dimBackground = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Shorten command labels')
			.setDesc(
				'Hide the part of the command description before the colon (if any). ' +
				'This is typically redundant. Does not apply to command descriptions set explicitly ' +
				'in the keymap file.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.trimDescriptions)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.trimDescriptions = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Show invalid commands')
			.setDesc('Show key sequences with invalid command IDs. This can help with debugging your key map file.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.modal.showInvalid)
				.onChange(async (value: boolean) => {
					this.plugin.settings.modal.showInvalid = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Vertical position')
			.setDesc('Where the panel sits on screen. "Default" lets Obsidian decide.')
			.addDropdown(dd => dd
				.addOptions({default: 'Default', top: 'Top', center: 'Center', bottom: 'Bottom'})
				.setValue(this.plugin.settings.modal.valign)
				.onChange(async (value: string) => {
					this.plugin.settings.modal.valign = value as ModalVAlign;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Horizontal position')
			.setDesc('Where the panel sits on screen. "Default" lets Obsidian decide.')
			.addDropdown(dd => dd
				.addOptions({default: 'Default', left: 'Left', center: 'Center', right: 'Right'})
				.setValue(this.plugin.settings.modal.halign)
				.onChange(async (value: string) => {
					this.plugin.settings.modal.halign = value as ModalHAlign;
					await this.plugin.saveSettings();
				}));

		// CSS variables
		const details = containerEl.createEl('details');
		details.createEl('summary', {text: 'CSS variables', cls: 'spacidian-css-summary'});
		const cssEl = details.createDiv({cls: 'spacidian-css-vars'});

		const cssVar = (name: string, label: string, desc: string) => {
			new Setting(cssEl)
				.setName(label)
				.setDesc(desc)
				.addText(text => {
					const current = getComputedStyle(document.body).getPropertyValue(name).trim();
					text.setPlaceholder(current || name)
						.setValue(this.plugin.settings.cssVars?.[name] ?? '')
						.onChange(async value => {
							const vars = {...this.plugin.settings.cssVars};
							if (value.trim())
								vars[name] = value.trim();
							else {
								delete vars[name];
								document.body.style.removeProperty(name);
							}
							this.plugin.settings.cssVars = vars;
							await this.plugin.saveSettings();
						});
				});
		};

		cssVar('--spacekeys-suggestions-column-width', 'Column width', 'Min width of each suggestion column (default: 200px).');
		cssVar('--spacekeys-suggestion-group-color', 'Group label color', 'Color of group labels (default: var(--text-accent)).');
		cssVar('--spacekeys-suggestion-command-color', 'Command label color', 'Color of command labels (default: var(--text-normal)).');
		cssVar('--spacekeys-suggestion-file-color', 'File label color', 'Color of file labels (default: var(--text-normal)).');
		cssVar('--spacekeys-suggestion-max-width', 'Button max width', 'Max width of each button; longer names get an ellipsis (default: none).');
		cssVar('--spacekeys-modal-max-width', 'Panel max width', 'Max width of the panel (default: Obsidian dialog max width).');
		cssVar('--spacekeys-modal-max-height', 'Panel max height', 'Max height of the panel; suggestions scroll beyond it (default: Obsidian dialog max height).');
		cssVar('--spacekeys-modal-radius', 'Corner radius', 'Corner radius of the panel and palettes (default: var(--radius-m)).');
		cssVar('--spacekeys-edge-gap', 'Edge gap', 'Gap to the screen edge when a position is set (default: var(--size-4-4)).');
		cssVar('--spacekeys-anim-duration', 'Animation duration', 'Expand/collapse animation (default: 160ms).');
	}

	/**
	 * Create file with default contents.
	 */
	private async createFile(): Promise<void> {

		const filePath = this.plugin.settings.keymapFile.path;
		if (!filePath)
			return;

		const format = guessKeymapFileFormat(filePath, this.plugin.settings.keymapFile.format);
		if (format == null)
			throw new UserError('Could not guess format of file from extension')

		const yaml = INCLUDED_KEYMAPS_YAML.default;
		const content = format === 'markdown' ? makeKeymapMarkdown(yaml) : yaml;

		const file = this.app.vault.getFileByPath(filePath);

		if (file) {
			const modal = new ConfirmModal(this.app, {
				title: 'Keymap file exists',
				message: `The file "${filePath}" exists, overwrite?`,
				yesText: 'Overwrite',
				yesCls: 'mod-warning',
				default: false,
			});
			modal.callback = async (result) => {
				if (!result)
					return;
				await this.app.vault.modify(file, content);
				openFile(this.app, file, {newLeaf: 'tab'});
			};
			modal.open();

		} else {
			// TODO create directory
			const created = await this.app.vault.create(filePath, content);
			openFile(this.app, created, {newLeaf: 'tab'});
		}
	}

	/**
	 * Open the keymap file for editing.
	 */
	private openFile(): void {
		const filePath = this.plugin.settings.keymapFile.path;
		if (!filePath)
			return;

		const file = this.app.vault.getAbstractFileByPath(filePath);

		if (!(file instanceof TFile)) {
			new Notice('Not a file: ' + filePath);
			return
		}

		const format = guessKeymapFileFormat(filePath, this.plugin.settings.keymapFile.format);

		// TODO - close settings window
		// TODO - check if file already open, focus to existing tab

		openFile(this.app, file, {newLeaf: format == 'markdown' ? 'tab': false});

		// Alternate to open in external app, but not part of public API
		// this.app.openWithDefaultApp(filePath);
	}

	/**
	 * Show file in system explorer.
	 */
	private showFile(): void {
		const filePath = this.plugin.settings.keymapFile.path;
		if (!filePath)
			return;

		// Not public API
		// @ts-expect-error: not-typed
		this.app.showInFolder(filePath);
	}
}
