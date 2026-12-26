import { App, TFile, PaneType, Modal, FileView, WorkspaceLeaf, Workspace, Command, SuggestModal, MarkdownView, Notice, TFolder, Vault, TAbstractFile, Platform, Hotkey } from 'obsidian';
import { EditorView } from "@codemirror/view";
import { getCM } from "@replit/codemirror-vim";


/* ---------------------------------------------------------------------------------------------- */
/*                                            Commands                                            */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Get command from app by ID.
 * This doesn't seem to be an officially supported API.
 */
export function getCommandById(app: App, id: string): Command | null {
	// @ts-expect-error: not-typed
	const result = app.commands.findCommand(id);
	return result ?? null;
}


/**
 * Get list of all defined commands, including commands not available in the current context.
 * As with the previous function, this doesn't appear to be in the official API.
 */
export function listCommands(app: App): Command[] {
	// @ts-expect-error: not-typed
	return Object.values(app.commands.commands);
}


/**
 * Get commands that can run in the current context, as the command palette does. Undocumented API,
 * so this falls back to all commands.
 */
export function listAvailableCommands(app: App): Command[] {
	try {
		const commands = (app as any).commands.listCommands();
		if (Array.isArray(commands))
			return commands;
	} catch (e) {
		console.error(e);
	}
	return listCommands(app);
}


/**
 * Get Obsidian's native hotkeys for a command, formatted for display ("Ctrl+Shift+P", "⌘⇧P").
 * Uses the user's custom hotkeys if set, otherwise the command's defaults.
 * Undocumented API, so this returns [] if anything goes wrong.
 */
export function getCommandHotkeys(app: App, id: string): string[] {
	try {
		const hm = (app as any).hotkeyManager;
		const hotkeys: Hotkey[] = hm.getHotkeys(id) ?? hm.getDefaultHotkeys(id) ?? [];
		return hotkeys.map(formatHotkey);
	} catch (e) {
		return [];
	}
}


function formatHotkey(hk: Hotkey): string {
	const mac = Platform.isMacOS || Platform.isIosApp;

	const mods = hk.modifiers.map(m => {
		switch (m) {
			case 'Mod': return mac ? '⌘' : 'Ctrl';
			case 'Ctrl': return mac ? '⌃' : 'Ctrl';
			case 'Meta': return mac ? '⌘' : 'Win';
			case 'Alt': return mac ? '⌥' : 'Alt';
			case 'Shift': return mac ? '⇧' : 'Shift';
			default: return m;
		}
	});

	const special: Record<string, string> = {
		ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
		Enter: '↵', Backspace: '⌫', Tab: '⇥', Escape: 'Esc', ' ': 'Space',
	};
	const key = special[hk.key] ?? (hk.key.length === 1 ? hk.key.toUpperCase() : hk.key);

	return [...mods, key].join(mac ? '' : '+');
}


/* ---------------------------------------------------------------------------------------------- */
/*                                            Workspace                                           */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Find an existing workspace leaf that is viewing the given file.
 */
function findLeafWithFile(workspace: Workspace, file: TFile): WorkspaceLeaf | null {
	let found: WorkspaceLeaf | null = null;
	workspace.iterateRootLeaves((leaf: WorkspaceLeaf) => {
		if (leaf.view instanceof FileView && leaf.view.file !== null && leaf.view.file.path === file.path)
			found = leaf;
	});
	return found;
}


/* ---------------------------------------------------------------------------------------------- */
/*                                              Files                                             */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Find a file by name.
 *
 * Ignores case. Extension is optional for markdown files, required for other file types.
 *
 * If the file name contains slashes it is considered to be a path from the root of the vault (a
 * leading slash is required to force interpretation as a path if the file is in the vault's root
 * directory, otherwise it is optional). If there are no slashes the entire vault is searched for
 * files with a matching name.
 *
 * @param vault - Vault to search within.
 * @param fileName - File name/path to find.
 * @returns The found TFile or null if not found.
 */
export function findFileByName(vault: Vault, fileName: string): TFile | null {

	const is_md = fileName.endsWith('.md');
	let to_search: Array<TAbstractFile>;

	if (fileName.contains('/')) {
		// Contains slash - find in specific directory.

		// Remove leading slash
		if (fileName.startsWith('/'))
			fileName = fileName.slice(1);

		const parts = fileName.split('/');
		fileName = parts[parts.length - 1];

		const parent_dir = getVaultFolder(vault, parts.slice(0, -1));
		if (!parent_dir)
			return null;

		to_search = parent_dir.children;

	} else {
		// No slash, search entire vault.
		to_search = is_md ? vault.getMarkdownFiles() : vault.getFiles();
	}

	fileName = fileName.toLowerCase();
	let found: TFile | null = null;

	// Find file by name
	for (const file of to_search) {
		if (!(file instanceof TFile))
			continue;

		// Immediately return if matched with extension
		if (file.name.toLowerCase() == fileName)
			return file;

		// Allow match to markdown file without extension
		if (file.extension == 'md' && file.basename.toLowerCase() == fileName)
			// If multiple matches, use first by alphabetical order of full path.
			if (found === null || file.path < found.path)
				found = file;
	}

	return found;
}


/**
 * Get folder in vault using case-insensitive directory names.
 * @param path Path from root of vault (single string or array of path components).
 */
function getVaultFolder(vault: Vault, path: string | Array<string>): TFolder | null {
	let folder = vault.getRoot();
	let found: boolean;
	let parts: Array<string>;

	// Empty path returns root
	if (!path)
		return folder;

	// Split by path sep
	if (typeof path == 'string') {
		// Remove leading slash
		if (path.startsWith('/'))
			path = path.slice(1);
		parts = path.split('/');
	} else {
		parts = path;
	}

	for (const name of parts) {
		found = false;
		for (const child of folder.children)
			if (child instanceof TFolder && child.name.toLowerCase() == name.toLowerCase()) {
				found = true;
				folder = child;
				break;
			}
		if (!found)
			return null;
	}

	return folder;
}



/**
 * @prop newLeaf - Argument to app.workspace.getLeaf().
 * @prop active - Whether to make the tab active after opening.
 * @prop useExisting - If true and there is an existing tab/view with the file open, focus on that
 *                     tab (if active=true) instead of creating a new one.
 */
export interface OpenFileOpts {
	newLeaf?: PaneType | boolean;
	active?: boolean;
	useExisting?: boolean;
}


/**
 * Open the given file in the vault.
 *
 * This should open the file in an external editor if it is not a Markdown file.
 */
export async function openFile(app: App, file: string | TFile, opts: OpenFileOpts = {}) {
	const tfile = file instanceof TFile ? file : app.vault.getFileByPath(file);
	if (!tfile)
		return;
	console.log(tfile);

	// Try to find existing tab
	if (opts.useExisting ?? true) {
		const existing = findLeafWithFile(app.workspace, tfile);
		if (existing) {
			if (opts.active ?? true)
				app.workspace.setActiveLeaf(existing, {focus: true});
			return;
		}
	}

	const leaf = app.workspace.getLeaf(opts.newLeaf);

	// This seems to open the file in an external app if it is not Markdown
	await leaf.openFile(tfile, {active: opts.active ?? true});
}


/* ---------------------------------------------------------------------------------------------- */
/*                                             Modals                                             */
/* ---------------------------------------------------------------------------------------------- */

type YesNoCallback = (result: boolean) => void;

interface YesNoOpts {
	default?: boolean;
	message?: string;
	title?: string;
	yesText?: string;
	noText?: string;
	yesCls?: string | null;
	noCls?: string | null;
	callback?: YesNoCallback;
}


/**
 * Modal which presents a yes/no option to the user.
 */
export class ConfirmModal extends Modal {
	callback: YesNoCallback | null;
	yesBtn: HTMLButtonElement;
	noBtn: HTMLButtonElement;
	private invoked = false;
	private default: boolean;

	constructor(app: App, opts: YesNoOpts = {}) {
		super(app);

		if (opts.title)
			this.setTitle(opts.title);
		if (opts.message)
			this.setContent(opts.message);

		this.default = opts.default ?? true;

		const buttonsEl = this.modalEl.createEl('div', {cls: 'modal-button-container'});

		this.yesBtn = buttonsEl.createEl('button', {text: opts.yesText ?? 'Confirm'});
		this.yesBtn.addEventListener('click', (ev) => this.resolve(true));
		const yesCls = opts.yesCls ?? 'mod-cta';
		if (yesCls)
			this.yesBtn.addClass(yesCls);

		this.noBtn = buttonsEl.createEl('button', {text: opts.noText ?? 'Cancel'});
		this.noBtn.addEventListener('click', (ev) => this.resolve(false));
		const noCls = opts.noCls ?? 'mod-cancel';
		if (noCls)
			this.noBtn.addClass(noCls);
	}

	open() {
		super.open();

		const defaultBtn = this.default ? this.yesBtn : this.noBtn;
		defaultBtn.focus();
	}

	private resolve(result: boolean): void {
		if (this.callback && !this.invoked) {
			this.invoked = true;
			this.callback(result);
		}
		this.close();
	}
}


interface ModalTitleOptions {
	// Add bolded "Spacekeys: " to title text
	spacekeys?: boolean;
}

/**
 * Add title element to SuggestModal instance.
 */
export function addModalTitle(modal: SuggestModal<any>, text?: string, options: ModalTitleOptions = {}): HTMLElement {
	const { modalEl } = modal;
	const el = createEl('div', { cls: 'spacekeys-modal-title' });
	modalEl.insertBefore(el, modalEl.firstChild);

	if (options.spacekeys) {
		el.createEl('strong', {text: 'Spacekeys'});
		if (text)
			el.appendText(': ' + text);

	} else if (text)
		el.textContent = text;

	return el;
}


/* ---------------------------------------------------------------------------------------------- */
/*                                             Editor                                             */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Check if the MarkdownView's editor is focused and ready to insert text.
 * If Vim mode is enabled, return False unless in insert mode.
 */
export function isInserting(view: MarkdownView): boolean {
	if (!view.editor.hasFocus())
		return false;

	return getVimState(view)?.insertMode ?? true;
}


/**
 * Vim state of the view's editor, or null if Vim mode is off. Internal API.
 */
export function getVimState(view: MarkdownView): any {
	// @ts-expect-error: not-typed
	const ev = view.editor.cm as EditorView;

	return getCM(ev)?.state.vim ?? null;
}
