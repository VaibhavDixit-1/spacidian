import { Platform } from 'obsidian';

import { DEFAULT_HOTKEYSMODAL_SETTINGS } from 'src/modals';
import type SpacekeysPlugin from './main';


const VARS = ['--spacidian-phone-columns', '--spacidian-phone-height'];


/**
 * Mirror appearance settings onto <body>, where styles.css reads them. Needed for palettes we
 * don't create (quick switcher, command palette, ...).
 */
export function applyAppearance(plugin: SpacekeysPlugin): void {
	const s = Object.assign({}, DEFAULT_HOTKEYSMODAL_SETTINGS, plugin.settings.modal);
	const body = document.body;

	body.toggleClass('spacidian-palettes', s.stylePalettes);
	body.toggleClass('spacidian-no-dim', !s.dimBackground);
	body.setAttr('data-spacidian-valign', s.valign);
	body.setAttr('data-spacidian-halign', s.halign);
	body.style.setProperty('--spacidian-phone-columns', String(s.phoneColumns));
	body.style.setProperty('--spacidian-phone-height', String(s.phoneHeight / 100));

	for (const [name, value] of Object.entries(plugin.settings.cssVars ?? {}))
		body.style.setProperty(name, value);
}


export function removeAppearance(plugin: SpacekeysPlugin): void {
	const body = document.body;
	body.removeClasses(['spacidian-palettes', 'spacidian-no-dim']);
	body.removeAttribute('data-spacidian-valign');
	body.removeAttribute('data-spacidian-halign');
	for (const name of [...VARS, ...Object.keys(plugin.settings?.cssVars ?? {})])
		body.style.removeProperty(name);
}


/**
 * Publish how much of the window the on-screen keyboard covers as --spacidian-kb.
 */
export function trackKeyboard(plugin: SpacekeysPlugin): void {
	if (!Platform.isMobile)
		return;

	let keyboardHeight = 0;
	let fullHeight = window.innerHeight;
	let width = window.innerWidth;
	const viewport = window.visualViewport;

	const update = () => {
		// Rotation: forget the old orientation's height
		if (window.innerWidth !== width) {
			width = window.innerWidth;
			fullHeight = 0;
		}
		fullHeight = Math.max(fullHeight, window.innerHeight);

		// The webview may or may not shrink for the keyboard, so only count what it didn't
		const unhandled = keyboardHeight - (fullHeight - window.innerHeight);
		const covered = viewport ? window.innerHeight - viewport.height - viewport.offsetTop : 0;
		document.body.style.setProperty('--spacidian-kb', `${Math.max(0, unhandled, covered)}px`);
	};

	plugin.registerDomEvent(window, 'resize', update);
	viewport?.addEventListener('resize', update);
	plugin.register(() => {
		viewport?.removeEventListener('resize', update);
		document.body.style.removeProperty('--spacidian-kb');
	});

	const keyboard = window.Capacitor?.Plugins?.Keyboard;
	keyboard?.addListener('keyboardWillShow', info => {
		keyboardHeight = info?.keyboardHeight ?? 0;
		update();
	}).then(handle => plugin.register(() => handle.remove()));
	keyboard?.addListener('keyboardWillHide', () => {
		keyboardHeight = 0;
		update();
	}).then(handle => plugin.register(() => handle.remove()));

	update();
}
