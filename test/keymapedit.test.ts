import * as fs from 'fs';
import { editKeymapYAML, parseKeyInput, BindingChange } from "src/keymapedit";
import { parseKeymapYAML } from "src/keymapfile";
import { KeyPress } from "src/keys";

jest.mock('obsidian', () => ({parseYaml: require('yaml').parse}), {virtual: true});

const k = (s: string) => parseKeyInput(s) as KeyPress[];
const def = fs.readFileSync('include/keymaps/default.yml', 'utf8').replaceAll('\t', '  ');
const base = () => parseKeymapYAML(def);
const user = `# top comment
items:
  a: app:one One  # inline
  g:
    description: G
    items:
      x: app:x
`;

function run(yaml: string, from: string | null, to: string | null, extra: Partial<BindingChange> = {}, ext = false) {
	const b = ext ? base() : undefined;
	const out = editKeymapYAML(yaml, {from: from ? k(from) : null, to: to ? k(to) : null, description: null, ...extra}, b);
	const map = parseKeymapYAML(out, ext ? base() : undefined);
	return {out, get: (s: string) => map.find(k(s), true) as any};
}

test('key input', () => {
	expect(k('wh')).toHaveLength(2);
	expect(k('spc c-x TAB')).toHaveLength(3);
	expect(typeof parseKeyInput('a \\')).toBe('string');
});

test('add, keeping comments', () => {
	const r = run(user, null, 'g n m', {commandId: 'app:new', description: 'New'});
	expect(r.get('g n m').command_id).toBe('app:new');
	expect(r.get('g n m').description).toBe('New');
	expect(r.out).toContain('# top comment');
	expect(r.out).toContain('# inline');
});

test('rename, move, delete', () => {
	expect(run(user, 'a', 'a', {description: 'Two'}).out).toContain('a: app:one Two # inline');
	const moved = run(user, 'a', 'b', {description: 'One'});
	expect(moved.get('a')).toBeNull();
	expect(moved.get('b').command_id).toBe('app:one');
	expect(run(user, 'g', 'h', {description: 'G'}).get('h x').command_id).toBe('app:x');
	expect(run(user, 'g x', null).get('g x')).toBeNull();
});

test('errors', () => {
	expect(() => run(user, null, 'a b', {commandId: 'c:d'})).toThrow();
	expect(() => run(user, 'g', 'g y')).toThrow();
});

test('default entries through extend', () => {
	const del = run('items: {}', 'w h', null, {}, true);
	expect(del.get('w h')).toBeNull();
	expect(del.get('w l')).not.toBeNull();
	const mv = run('items: {}', 'w x', 'z', {description: 'Close'}, true);
	expect(mv.get('w x')).toBeNull();
	expect(mv.get('z g').command_id).toBe('workspace:close-tab-group');
	const ren = run('items: {}', 'w', 'w', {description: 'Panes'}, true);
	expect(ren.get('w').description).toBe('Panes');
	expect(ren.get('w h')).not.toBeNull();
	expect(run('items: {}', 'SPC', 'SPC', {description: 'Pal'}, true).get('spc').description).toBe('Pal');
	// Re-adding under a removed default group doesn't revive it
	const gone = run('items: {}', 'w', null, {}, true);
	const again = run(gone.out, null, 'w z', {commandId: 'a:b'}, true);
	expect(again.get('w h')).toBeNull();
	expect(again.get('w z')).not.toBeNull();
});

test('editing the default keymap keeps comments', () => {
	expect(run(def, null, 'z', {commandId: 'a:b'}).out).toContain('# workspace:show-trash');
});
