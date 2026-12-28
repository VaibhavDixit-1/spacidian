import {
	AbstractInputSuggest, App, Notice, Platform, PluginSettingTab, SettingGroup, TFile, normalizePath
} from 'obsidian';

import { INCLUDED_KEYMAPS_YAML } from 'src/include';
import { guessKeymapFileFormat, makeKeymapMarkdown } from 'src/keymapfile';
import { ModalHAlign, ModalVAlign, panelSize } from 'src/modals';
import { openFile } from 'src/obsidian-utils';
import type SpacekeysPlugin from './main';
import type { SpacekeysSettings } from './main';


const DEFAULT_KEYMAP_PATH = 'spacidian.md';


class KeymapFileSuggest extends AbstractInputSuggest<TFile> {
	constructor(app: App, input: HTMLInputElement, private choose: (path: string) => void) {
		super(app, input);
	}

	getSuggestions(query: string): TFile[] {
		const q = query.toLowerCase();
		return this.app.vault.getFiles()
			.filter(f => guessKeymapFileFormat(f.path) && f.path.toLowerCase().includes(q))
			.slice(0, 20);
	}

	renderSuggestion(file: TFile, el: HTMLElement): void {
		el.setText(file.path);
	}

	selectSuggestion(file: TFile): void {
		this.setValue(file.path);
		this.choose(file.path);
		this.close();
	}
}


export class SpacekeysSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: SpacekeysPlugin) {
		super(app, plugin);
	}

	display(): void {
		const {containerEl} = this;
		containerEl.empty();

		this.displayKeymap();
		this.displayBehavior();
		this.displayPanel();
		this.displayAdvanced();
	}

	// Read through this.plugin.settings every time: sync can replace the object
	private get settings(): SpacekeysSettings {
		return this.plugin.settings;
	}

	private save(): Promise<void> {
		return this.plugin.saveSettings();
	}

	private displayKeymap(): void {
		new SettingGroup(this.containerEl)
			.setHeading('Keymap')
			.addSetting(setting => {
				setting
					.setName('File')
					.addText(text => {
						const input = text.inputEl;
						text.setPlaceholder('Built-in')
							.setValue(this.settings.keymapFile.path ?? '');
						input.addEventListener('change', () => this.setKeymapPath(input.value));
						new KeymapFileSuggest(this.app, input, path => this.setKeymapPath(path));
					})
					.addExtraButton(btn => btn
						.setIcon('pencil')
						.setTooltip('Open (creates the file if missing)')
						.onClick(() => this.openKeymap()));
			})
			.addSetting(setting => {
				setting
					.setName('Keep default keys')
					.addToggle(toggle => toggle
						.setValue(this.settings.keymapFile.extend)
						.onChange(async value => {
							this.settings.keymapFile.extend = value;
							await this.save();
							await this.reloadKeymap();
						}));
			});
	}

	private displayBehavior(): void {
		const group = new SettingGroup(this.containerEl).setHeading('Behavior');

		group.addSetting(setting => {
			setting
				.setName('Space opens panel')
				.addDropdown(dd => dd
					.addOptions({disabled: 'Off', markdown_only: 'In notes', enabled: 'Everywhere'})
					.setValue(this.settings.activateOnSpace)
					.onChange(async value => {
						this.settings.activateOnSpace = value as SpacekeysSettings['activateOnSpace'];
						await this.save();
					}));
		});

		// The panel never waits on mobile
		if (!Platform.isMobile)
			group.addSetting(setting => {
				setting
					.setName('Hint delay (ms)')
					.addSlider(slider => slider
						.setLimits(0, 2000, 100)
						.setValue(this.settings.modal.delay)
						.setDynamicTooltip()
						.onChange(async value => {
							this.settings.modal.delay = value;
							await this.save();
						}));
			});

		if (Platform.isAndroidApp)
			this.addToggle(group, 'Open keyboard with panel', 'showMobileKeyboard');
	}

	private displayPanel(): void {
		const group = new SettingGroup(this.containerEl).setHeading('Panel');
		const phone = Platform.isPhone;

		this.addSizeSlider(group, 'Columns', 'columns', 1, phone ? 3 : 6);
		this.addSizeSlider(group, 'Rows', 'rows', 3, phone ? 12 : 20);

		group.addSetting(setting => {
			setting
				.setName('Position')
				.addDropdown(dd => dd
					.addOptions({default: 'Auto', top: 'Top', center: 'Center', bottom: 'Bottom'})
					.setValue(this.settings.modal.valign)
					.onChange(async value => {
						this.settings.modal.valign = value as ModalVAlign;
						await this.save();
					}));
			// Phones are always full width
			if (!phone)
				setting.addDropdown(dd => dd
					.addOptions({default: 'Auto', left: 'Left', center: 'Center', right: 'Right'})
					.setValue(this.settings.modal.halign)
					.onChange(async value => {
						this.settings.modal.halign = value as ModalHAlign;
						await this.save();
					}));
		});

		this.addToggle(group, 'Dim background', 'dimBackground');
		this.addToggle(group, 'Style quick switcher and palettes', 'stylePalettes');
	}

	private addToggle(
		group: SettingGroup,
		name: string,
		key: 'showMobileKeyboard' | 'dimBackground' | 'stylePalettes',
	): void {
		group.addSetting(setting => {
			setting
				.setName(name)
				.addToggle(toggle => toggle
					.setValue(this.settings.modal[key])
					.onChange(async value => {
						this.settings.modal[key] = value;
						await this.save();
					}));
		});
	}

	// Phones and larger screens keep their own size, both in the same data.json
	private addSizeSlider(group: SettingGroup, name: string, key: 'columns' | 'rows', min: number, max: number): void {
		group.addSetting(setting => {
			setting
				.setName(name)
				.addSlider(slider => slider
					.setLimits(min, max, 1)
					.setValue(panelSize(this.settings.modal)[key])
					.setDynamicTooltip()
					.onChange(async value => {
						panelSize(this.settings.modal)[key] = value;
						await this.save();
					}));
		});
	}

	private displayAdvanced(): void {
		const details = this.containerEl.createEl('details');
		details.createEl('summary', {text: 'Advanced', cls: 'spacidian-advanced'});
		const group = new SettingGroup(details);

		const cssVar = (name: string, label: string) => group.addSetting(setting => {
			setting
				.setName(label)
				.addText(text => {
					const current = getComputedStyle(document.body).getPropertyValue(name).trim();
					text.setPlaceholder(current || name)
						.setValue(this.settings.cssVars?.[name] ?? '')
						.onChange(async value => {
							const vars = {...this.settings.cssVars};
							if (value.trim())
								vars[name] = value.trim();
							else {
								delete vars[name];
								document.body.style.removeProperty(name);
							}
							this.settings.cssVars = vars;
							await this.save();
						});
				});
		});

		cssVar('--spacekeys-suggestion-group-color', 'Group color');
		cssVar('--spacekeys-suggestion-command-color', 'Command color');
		cssVar('--spacekeys-suggestion-file-color', 'File color');
		cssVar('--spacekeys-modal-max-width', 'Max width');
		cssVar('--spacekeys-modal-radius', 'Corner radius');
		cssVar('--spacekeys-edge-gap', 'Edge gap');
		cssVar('--spacekeys-anim-duration', 'Animation duration');
	}

	private async setKeymapPath(value: string): Promise<void> {
		const path = value.trim() ? normalizePath(value.trim()) : null;
		if (path === this.settings.keymapFile.path)
			return;

		this.settings.keymapFile.path = path;
		await this.save();
		await this.reloadKeymap();
	}

	private async reloadKeymap(): Promise<void> {
		await this.plugin.tryLoadKeymap({allowDefault: true, notifySuccess: false});
	}

	/**
	 * Open the keymap file, creating it with the default keymap if missing.
	 */
	private async openKeymap(): Promise<void> {
		const path = this.settings.keymapFile.path ?? DEFAULT_KEYMAP_PATH;
		const format = guessKeymapFileFormat(path);
		if (!format) {
			new Notice('Keymap file must be .md or .yml');
			return;
		}

		let file = this.app.vault.getFileByPath(path);
		if (!file) {
			const yaml = INCLUDED_KEYMAPS_YAML.default;
			try {
				file = await this.app.vault.create(path, format === 'markdown' ? makeKeymapMarkdown(yaml) : yaml);
			} catch (e) {
				console.error(e);
				new Notice('Could not create ' + path);
				return;
			}
		}

		if (this.settings.keymapFile.path !== path) {
			await this.setKeymapPath(path);
			this.display();
		}

		openFile(this.app, file, {newLeaf: format === 'markdown' ? 'tab' : false});
	}
}
