import { Document, YAMLMap, Pair, Scalar, isMap, isScalar, parseDocument } from 'yaml';

import { KeyPress, KeymapCommand, KeymapFile, KeymapGroup, KeymapItem, KeymapMacro } from "src/keys";
import { parseKey, parseKeymapYAML, unparseKey } from "src/keymapfile";
import { splitFirst } from "src/util";


export interface BindingChange {
	// Existing binding, null when adding
	from: KeyPress[] | null,
	// New key sequence, null when deleting
	to: KeyPress[] | null,
	// Command to bind when adding
	commandId?: string,
	description: string | null,
}


const NAMED_KEYS = /^(spc|space|tab|enter|backspace|up|down|left|right|delete|insert|home|end|pageup|pagedown|f\d\d?)$/i;
const INPUT_ALIASES: Record<string, string> = {ent: 'enter', bsp: 'backspace'};


/**
 * Parse a typed key sequence. Keys may be separated by spaces or just typed together ("wh").
 * @returns The keys, or an error message.
 */
export function parseKeyInput(text: string): KeyPress[] | string {
	const keys: KeyPress[] = [];

	for (let token of text.trim().split(/\s+/).filter(t => t)) {
		token = INPUT_ALIASES[token.toLowerCase()] ?? token;
		const single = token.indexOf('-') > 0 || NAMED_KEYS.test(token);

		for (const part of single ? [token] : Array.from(token)) {
			const result = parseKey(part);
			if (!result.success)
				return result.error;
			if (result.key.key === '\\')
				return '\\ is reserved for the lock';
			keys.push(result.key);
		}
	}

	return keys;
}


/** Plain YAML value for an item that isn't written in the user's file as it should be. */
function serialize(item: KeymapItem): unknown {
	const extra: Record<string, unknown> = {};
	if (item.description)
		extra.description = item.description;
	if (item.persist)
		extra.persist = true;

	if (item instanceof KeymapCommand) {
		if (!item.persist && !item.command_id.includes(' '))
			return item.description ? `${item.command_id} ${item.description}` : item.command_id;
		return {command: item.command_id, ...extra};
	}
	if (item instanceof KeymapFile)
		return {file: item.file_path, ...extra};
	if (item instanceof KeymapMacro)
		return {...extra, commands: item.command_ids, ...(item.delay === null ? {} : {delay: item.delay})};

	return {
		...extra,
		clear: true,
		items: new Map(item.children.map(c => [unparseKey(c.key), serialize(c.item)])),
	};
}


function pairsFor(map: YAMLMap, key: KeyPress): Pair[] {
	return (map.items as Pair[]).filter(pair => {
		const result = parseKey(String(isScalar(pair.key) ? pair.key.value : pair.key));
		return result.success && result.key.equals(key);
	});
}


/** The "items" map of a group, created if empty. */
function itemsOf(doc: Document, group: YAMLMap): YAMLMap {
	let items = group.get('items');
	if (!isMap(items)) {
		items = new YAMLMap();
		group.set('items', items);
	}
	// An empty "{}" would otherwise stay on one line
	(items as YAMLMap).flow = false;
	return items as YAMLMap;
}


/** "items" map holding the last key of the sequence, creating groups on the way if asked. */
function parentItems(doc: Document, keys: KeyPress[], create: boolean): YAMLMap | null {
	if (!isMap(doc.contents))
		return null;
	let items = itemsOf(doc, doc.contents as YAMLMap);

	for (const key of keys.slice(0, -1)) {
		const pair = pairsFor(items, key).pop();
		let group = pair?.value;

		if (!isMap(group) || !group.has('items')) {
			if (!create)
				return null;
			// A null entry removed a default group, don't bring its contents back
			const removed = pair && (group === null || (isScalar(group) && group.value === null));
			group = doc.createNode(removed ? {clear: true, items: {}} : {items: {}});
			if (pair)
				pair.value = group;
			else
				items.add(doc.createPair(unparseKey(key), group));
		}

		(group as YAMLMap).flow = false;
		items = itemsOf(doc, group as YAMLMap);
	}

	return items;
}


function getNode(doc: Document, keys: KeyPress[]): unknown {
	const items = parentItems(doc, keys, false);
	return items ? pairsFor(items, keys[keys.length - 1]).pop()?.value : undefined;
}


function setNode(doc: Document, keys: KeyPress[], value: unknown): void {
	const items = parentItems(doc, keys, true)!;
	const key = keys[keys.length - 1];
	const node = value === null ? new Scalar(null) : doc.createNode(value);
	const pair = pairsFor(items, key).pop();
	if (pair)
		pair.value = isMap(value) || isScalar(value) ? value : node;
	else
		items.add(new Pair(new Scalar(unparseKey(key)), isMap(value) || isScalar(value) ? value : node));
}


function removeNode(doc: Document, keys: KeyPress[]): void {
	const items = parentItems(doc, keys, false);
	if (!items)
		return;
	const pairs = pairsFor(items, keys[keys.length - 1]);
	items.items = (items.items as Pair[]).filter(p => !pairs.includes(p));
}


function setDescription(node: unknown, description: string | null): unknown {
	if (isMap(node)) {
		if (description)
			node.set('description', description);
		else
			node.delete('description');
		return node;
	}

	// Short form: "command-id Description"
	const scalar = node as Scalar;
	const [id] = splitFirst(String(scalar.value).trim(), ' ');
	scalar.value = description ? `${id} ${description}` : id;
	return scalar;
}


/**
 * Apply a change to keymap YAML, keeping comments and the rest of the file as they are.
 * @param base - The default keymap, if the file extends it.
 */
export function editKeymapYAML(yaml: string, change: BindingChange, base?: KeymapGroup): string {
	const {from, to} = change;
	const source = yaml.replaceAll('\t', '  ');
	const effective = parseKeymapYAML(source, base);
	const doc = parseDocument(source);
	const write = () => doc.toString({lineWidth: 0, indentSeq: false});

	const item = from
		? effective.find(from, true)
		: new KeymapCommand(change.commandId!, change.description);
	if (!item)
		throw new Error('That binding no longer exists');

	const same = !!from && !!to && from.length === to.length && from.every((k, i) => k.equals(to[i]));

	if (to) {
		for (let i = 1; i < to.length; i++) {
			const parent = effective.find(to.slice(0, i), true);
			if (parent && !(parent instanceof KeymapGroup))
				throw new Error('Those keys pass through an existing binding');
		}
		if (from && !same && from.every((k, i) => to[i]?.equals(k)))
			throw new Error("Can't move a group inside itself");
	}

	if (same) {
		const node = getNode(doc, from!);
		if (isMap(node) || (isScalar(node) && typeof node.value === 'string')) {
			setNode(doc, from!, setDescription(node, change.description));
		} else if (item instanceof KeymapGroup) {
			// Only in the default keymap: an empty group extends it
			setNode(doc, from!, {description: change.description, items: {}});
		} else {
			item.description = change.description;
			setNode(doc, from!, serialize(item));
		}

	} else {
		let value: unknown = null;

		if (from) {
			const node = getNode(doc, from);
			item.description = change.description;
			if ((isMap(node) || isScalar(node)) && !base?.find(from, true))
				value = setDescription(node, change.description);
			else
				value = serialize(item);

			removeNode(doc, from);
			// Still there through the default keymap: a null entry removes it
			if (parseKeymapYAML(write(), base).find(from, true))
				setNode(doc, from, null);
		} else {
			value = serialize(item);
		}

		if (to) {
			removeNode(doc, to);
			setNode(doc, to, value);
		}
	}

	const result = write();
	// Never write something that can't be loaded again
	parseKeymapYAML(result, base);
	return result;
}
