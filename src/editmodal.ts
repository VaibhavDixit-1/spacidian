import { Modal, Notice, Setting } from 'obsidian';

import { KeyPress, KeymapGroup, KeymapItem, KeymapCommand, KeymapFile } from "src/keys";
import { unparseKey } from 'src/keymapfile';
import { parseKeyInput } from 'src/keymapedit';
import { getCommandById } from 'src/obsidian-utils';

import type SpacekeysPlugin from './main';


/**
 * Form to add a binding for a command, or change/delete an existing one.
 */
export class EditBindingModal extends Modal {
	private keys = '';
	private description = '';

	constructor(
		private plugin: SpacekeysPlugin,
		// Existing key sequence, or null to bind commandId
		private from: KeyPress[] | null,
		private commandId?: string,
	) {
		super(plugin.app);
	}

	onOpen() {
		const item = this.from ? this.plugin.keymap.find(this.from, true) : null;
		if (this.from) {
			this.keys = this.from.map(unparseKey).join(' ');
			this.description = item?.description ?? '';
		}

		const target = item ? this.describe(item) : this.commandName(this.commandId!);
		this.setTitle(this.from ? 'Edit binding' : 'Add binding');
		this.contentEl.createEl('p', {text: target});

		const keys = new Setting(this.contentEl).setName('Keys');
		let save: HTMLButtonElement;
		const check = () => {
			const {to, message, ok} = this.check();
			keys.setDesc(message || to.map(k => k.repr(true)).join(' ') || 'For example: w h');
			save.disabled = !ok;
		};
		keys.addText(text => {
			text.setValue(this.keys).onChange(value => {
				this.keys = value;
				check();
			});
			text.inputEl.setAttr('autocapitalize', 'off');
			text.inputEl.setAttr('autocomplete', 'off');
			text.inputEl.setAttr('spellcheck', 'false');
			window.setTimeout(() => text.inputEl.focus());
		});

		new Setting(this.contentEl).setName('Label').addText(text => text
			.setPlaceholder(item ? '' : target)
			.setValue(this.description)
			.onChange(value => this.description = value));

		const buttons = new Setting(this.contentEl);
		if (this.from) {
			let confirmed = false;
			buttons.addButton(btn => btn
				.setButtonText('Delete')
				.setWarning()
				.onClick(() => {
					// Deleting a group takes everything in it
					if (item instanceof KeymapGroup && !confirmed) {
						confirmed = true;
						btn.setButtonText('Delete whole group?');
					} else {
						this.apply(null);
					}
				}));
		}
		buttons.addButton(btn => {
			btn.setButtonText('Save').setCta().onClick(() => this.submit());
			save = btn.buttonEl;
		});

		this.scope.register([], 'Enter', evt => {
			// Enter on a focused button presses that button
			if (evt.isComposing || evt.target instanceof HTMLButtonElement)
				return true;
			this.submit();
			return false;
		});

		check();
	}

	/** Validate the typed keys against the loaded keymap. */
	private check(): {to: KeyPress[], message: string, ok: boolean} {
		const to = parseKeyInput(this.keys);
		if (typeof to === 'string')
			return {to: [], message: to, ok: false};
		if (to.length == 0)
			return {to, message: '', ok: false};

		for (let i = 1; i < to.length; i++) {
			const parent = this.plugin.keymap.find(to.slice(0, i), true);
			if (parent && !(parent instanceof KeymapGroup))
				return {to, message: 'Passes through: ' + this.describe(parent), ok: false};
		}

		const unchanged = this.from?.length == to.length && this.from.every((k, i) => k.equals(to[i]));
		const existing = unchanged ? null : this.plugin.keymap.find(to, true);
		if (existing instanceof KeymapGroup)
			return {to, message: 'Already a group: ' + this.describe(existing), ok: false};

		return {to, message: existing ? 'Replaces: ' + this.describe(existing) : '', ok: true};
	}

	private submit() {
		const {to, ok} = this.check();
		if (ok)
			this.apply(to);
	}

	private async apply(to: KeyPress[] | null) {
		this.close();
		try {
			await this.plugin.saveBinding({
				from: this.from,
				to,
				commandId: this.commandId,
				description: this.description.trim() || null,
			});
		} catch (e) {
			console.error(e);
			new Notice(`Spacidian: keymap not changed (${e.message})`, 8000);
		}
	}

	private commandName(id: string): string {
		return getCommandById(this.app, id)?.name ?? id;
	}

	private describe(item: KeymapItem): string {
		if (item.description)
			return item.description;
		if (item instanceof KeymapCommand)
			return this.commandName(item.command_id);
		if (item instanceof KeymapFile)
			return 'Open: ' + item.file_path;
		if (item instanceof KeymapGroup)
			return 'Group';
		return `Macro (${item.command_ids.length} steps)`;
	}
}
