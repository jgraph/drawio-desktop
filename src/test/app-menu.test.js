// Unit tests for the editor's menus in the macOS menu bar — exercises
// src/main/app-menu.js with a fake Menu, no Electron needed
// [jgraph/drawio-desktop#2551]
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AppMenu, { getAccelerator, getEditCommand, readMenus, getStructure } from '../main/app-menu.js';

// Mimics the parts of Electron's Menu that are used: items are created from the
// template, and a click on a checkbox item toggles it before its handler runs
function fakeMenuApi()
{
	const build = (template) => ({on(name, fn)
	{
		assert.equal(name, 'menu-will-show');
		this.open = fn;
	}, items: template.map(options =>
	{
		const item = Object.assign({enabled: true, visible: true}, options);

		if (options.submenu != null)
		{
			item.submenu = build(options.submenu);
		}

		// Electron gives the focused window
		item.click = (event, window = null) =>
		{
			if (item.type === 'checkbox')
			{
				item.checked = !item.checked;
			}

			options.click(item, window, event);
		};

		return item;
	})});

	return {
		shown: [],
		actions: [],
		buildFromTemplate: build,
		setApplicationMenu(menu)
		{
			this.shown.push(menu);
		},
		sendActionToFirstResponder(action)
		{
			this.actions.push(action);
		}
	};
}

const defaultMenus = [
	{id: 'file', label: 'File', submenu: [{role: 'close'}]},
	{id: 'edit', label: 'Edit', submenu: [{role: 'undo'}, {role: 'copy'}]}
];

const windowMenu = {label: 'Window', role: 'window', submenu: [{label: 'Minimize', click() {}},
	{role: 'zoom'}]};

function item(key, options)
{
	return Object.assign({id: key, key: key, label: key, enabled: true}, options);
}

function menus(options = {})
{
	return {blocked: options.blocked, menus: [
		item('file', {label: 'File', items: [
			item('new', {shortcut: '⌘+N'}),
			{separator: true},
			item('close', {label: 'Fermer', shortcut: '⌘+W'}),
			{separator: true},
			item('exit')]}),
		item('edit', {label: 'Edit', items: ['undo', 'redo', 'cut', 'copy', 'paste',
			'delete', 'duplicate', 'selectAll'].map(key => item(key, {shortcut: {
				copy: '⌘+C', 'delete': 'Delete', duplicate: '⌘+D'}[key],
				enabled: options[key] !== false}))}),
		item('view', {label: 'View', items: [
			item('grid', {toggle: true, checked: options.grid !== false}),
			item('units', {items: [item('points', {checked: true}), item('inches')]}),
			{separator: true},
			item('fullscreen', {label: 'Plein écran', toggle: true, checked: false})]}),
		item('help', {label: 'Help', items: [item('about', {label: 'v1'})]})
	]};
}

function setup()
{
	const menu = fakeMenuApi();
	const runs = [];
	// The page that has the keyboard, by default the one whose menus are shown
	const state = {time: 0};
	const appMenu = new AppMenu({
		menu: menu,
		getFocused: () => state.focused === undefined ? appMenu.current : state.focused,
		runItem: (owner, id, command) => runs.push([owner, id, command]),
		now: () => state.time
	});

	let builds = 0;
	appMenu.start((settings) => ({label: 'draw.io ' + (++builds),
		submenu: [settings, {role: 'quit'}].filter(entry => entry != null)}), defaultMenus, windowMenu);

	return {menu, runs, state, appMenu};
}

// Items and menus by label or role, eg. find(menu, 'Edit', 'copy')
function find(menu, ...path)
{
	let items = menu.items;
	let result = null;

	for (const name of path)
	{
		result = items.find(entry => entry.label === name || entry.role === name);

		if (result == null) return null;

		items = result.submenu != null ? result.submenu.items : [];
	}

	return result;
}

function show(menu)
{
	return menu.shown[menu.shown.length - 1];
}

// The menus with Extras, whose Configuration is Settings in the application menu
function withExtras(options = {})
{
	const result = menus(options);

	result.menus.splice(3, 0, item('extras', {label: 'Extras', items: [item('editDiagram'),
		{separator: true}, item('configuration', {label: 'Configuration...',
			enabled: options.configuration !== false})]}));

	return result;
}

// withExtras with the Settings of the theme in Extras
function withThemeSettings(options = {})
{
	const result = withExtras(options);

	result.menus[3].items.unshift(item('simpleSettings', {label: 'Settings...',
		enabled: options.settings !== false}), {separator: true});

	return result;
}

function findSettings(menu)
{
	return menu.items[0].submenu.items.find(entry => entry.label === 'Settings…') ?? null;
}

describe('getAccelerator', () =>
{
	test('reads the shortcuts that the editor shows on macOS', () =>
	{
		assert.equal(getAccelerator('⌘+N'), 'Command+N');
		assert.equal(getAccelerator('⌘+⇧+S'), 'Command+Shift+S');
		assert.equal(getAccelerator('⇧+⌘+S'), 'Command+Shift+S');
		assert.equal(getAccelerator('⌘+⌥+⇧+X'), 'Command+Alt+Shift+X');
		assert.equal(getAccelerator('⌘+Alt+Shift+F'), 'Command+Alt+Shift+F');
		assert.equal(getAccelerator('⌘+.'), 'Command+.');
	});

	test('leaves out keys that type something or that text fields need', () =>
	{
		for (const shortcut of ['D', 'Delete', 'F2/Enter', 'Enter/Home', '⌥+⇧+K', 'Shift+Home',
			'⌘+Home', '⌘+⇧+End', '⌘ + / Ctrl+Mousewheel', '⌘ - / Ctrl+Mousewheel', '⌃+M'])
		{
			assert.equal(getAccelerator(shortcut), null, shortcut);
		}
	});

	test('leaves out what is no shortcut', () =>
	{
		for (const shortcut of [null, undefined, 1, {}, '', '+', '⌘', '⌘+', '⌘+⌘+N', 'Foo+⌘+N',
			'constructor+⌘+N', '⌘+NN'])
		{
			assert.equal(getAccelerator(shortcut), null);
		}
	});
});

describe('Edit commands', () =>
{
	test('are items of the Edit menu only', () =>
	{
		assert.equal(getEditCommand('edit', 'copy'), 'copy');
		assert.equal(getEditCommand('edit', 'duplicate'), null);
		assert.equal(getEditCommand('file', 'copy'), null);
		assert.equal(getEditCommand('edit', 'constructor'), null);
		assert.equal(getEditCommand('edit', undefined), null);
	});
});

describe('readMenus', () =>
{
	test('returns null for what is not a tree of menus', () =>
	{
		for (const data of [null, undefined, 'x', [], {}, {menus: null}, {menus: 'x'}, {menus: []},
			{menus: [null]}, {menus: [{id: 'a', label: 'A'}]}, {menus: [{id: 'a', items: []}]},
			{menus: [{id: 1, label: 'A', items: []}]}, {menus: [{separator: true}, item('a', {items: [5]})]},
			{menus: [item('a', {items: 'x'})]}, {menus: [item('a', {items: [item('b', {items: {}})]})]}])
		{
			assert.equal(readMenus(data), null, JSON.stringify(data));
		}
	});

	test('returns null for objects and IDs that are not unique', () =>
	{
		// A cycle
		const menu = item('file', {items: []});
		menu.items.push(menu);
		assert.equal(readMenus({menus: [menu]}), null);

		// 2^40 items
		let shared = item('0', {items: []});

		for (let i = 1; i < 40; i++)
		{
			shared = item(String(i), {items: [shared, shared]});
		}

		assert.equal(readMenus({menus: [shared]}), null);

		assert.equal(readMenus({menus: [item('file', {items: [item('a', {items: [item('b')]}),
			item('a')]})]}), null);
		assert.equal(readMenus({menus: [{separator: true}]}), null);
	});

	test('cleans up separators and leaves out Quit', () =>
	{
		const read = readMenus({menus: [item('file', {items: [{separator: true}, item('a'),
			{separator: true}, {separator: true}, item('b'), {separator: true}, item('exit')]})]});

		assert.deepEqual(read.menus[0].items.map(entry => entry.separator ? '-' : entry.id),
			['a', '-', 'b']);
	});

	test('takes the Settings of the theme out of its menu', () =>
	{
		const read = readMenus({menus: [item('extras', {items: [item('simpleSettings',
			{label: 'Settings...', enabled: false}), {separator: true}, item('configuration'),
			item('more', {items: [item('simpleSettings', {id: 'more/simpleSettings'})]})]}),
			item('simpleSettings', {id: 'menu', items: [item('a')]})]});

		assert.deepEqual(read.menus[0].items.map(entry => entry.separator ? '-' : entry.id),
			['configuration', 'more']);
		assert.deepEqual(read.menus[0].items[1].items, []);
		assert.deepEqual(read.settings, {id: 'simpleSettings', key: 'simpleSettings',
			label: 'Settings...', enabled: false, checkable: false, checked: false});
		assert.equal(read.menus[1].id, 'menu');

		assert.equal(readMenus({menus: [item('extras', {items: [item('configuration')]})]}).settings,
			null);
	});

	test('keeps roles and other options of Electron out', () =>
	{
		const read = readMenus({menus: [item('file', {role: 'quit', items: [item('a',
			{role: 'quit', click: 'x', accelerator: 'Command+Q', type: 'radio'})]})]});

		assert.deepEqual(read.menus[0].items[0], {id: 'a', key: 'a', label: 'a', enabled: true,
			checkable: false, checked: false});
		assert.equal(read.menus[0].role, undefined);
	});
});

describe('getStructure', () =>
{
	test('ignores states and sees everything else', () =>
	{
		const structure = data => getStructure(readMenus(data).menus);
		const base = structure(menus());

		assert.equal(structure(menus({copy: false, grid: false, blocked: true})), base);

		const renamed = menus();
		renamed.menus[0].items[0].label = 'Neu';
		assert.notEqual(structure(renamed), base);

		// A mark on an item that was not checkable needs another type of item
		const marked = menus();
		marked.menus[2].items[1].items[1].checked = true;
		assert.notEqual(structure(marked), base);
	});
});

describe('AppMenu', () =>
{
	test('shows the default menus until a window sends its own', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 1', 'File', 'Edit', 'Window']);

		appMenu.register(owner);
		appMenu.focus(owner);
		assert.equal(menu.shown.length, 1);

		appMenu.update(owner, menus());
		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 2', 'File', 'Edit', 'View', 'Window', 'Help']);

		appMenu.update(owner, null);
		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 3', 'File', 'Edit', 'Window']);
	});

	test('takes menus before it starts', () =>
	{
		const menu = fakeMenuApi();
		const appMenu = new AppMenu({menu: menu});
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());
		assert.equal(menu.shown.length, 0);

		appMenu.start(() => ({label: 'draw.io', submenu: []}), defaultMenus);
		assert.equal(menu.shown.length, 1);
		assert.notEqual(find(show(menu), 'View'), null);
	});

	test('ignores windows that are not registered', () =>
	{
		const {menu, appMenu} = setup();

		appMenu.update({}, menus());
		appMenu.setSheet({}, true);
		appMenu.focus({});
		assert.equal(menu.shown.length, 1);
	});

	test('adds what macOS has in File, Edit, View, Window and Help', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		const names = (...path) => find(show(menu), ...path).submenu.items.map(
			entry => entry.role || entry.label || '-');

		assert.deepEqual(names('File'), ['new', '-', 'close']);
		assert.deepEqual(names('Edit'), ['undo', 'redo', 'cut', 'copy', 'paste',
			'pasteAndMatchStyle', 'delete', 'duplicate', 'selectAll']);
		assert.deepEqual(names('View'), ['grid', 'units', '-', 'Plein écran']);
		assert.deepEqual(names('Window'), ['Minimize', 'zoom']);
		assert.equal(find(show(menu), 'Help').role, 'help');
		assert.equal(find(show(menu), 'View').role, undefined);
		assert.equal(find(show(menu), 'Window').role, 'window');
	});

	test('has the native Close and Full Screen in place of the editor\'s', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		// Command+W of the role, the label of the editor
		const close = find(show(menu), 'File', 'close');
		assert.equal(close.label, 'Fermer');
		assert.equal(close.accelerator, undefined);
		assert.equal(close.id, undefined);

		// Not the role, as macOS 26 would add an item of its own next to it
		const fullScreen = find(show(menu), 'View', 'Plein écran');
		assert.equal(fullScreen.role, undefined);
		assert.equal(fullScreen.id, undefined);
		assert.equal(fullScreen.type, undefined);
		assert.equal(fullScreen.accelerator, 'Control+Command+F');

		// Full Screen of the window, also when the page has a dialog
		const window = {full: false, isFullScreen() { return this.full; },
			setFullScreen(full) { this.full = full; }};
		fullScreen.click({}, window);
		assert.equal(window.full, true);
		fullScreen.click({}, window);
		assert.equal(window.full, false);
		fullScreen.click({});

		// Their states are not the editor's, the window asks to save
		const count = menu.shown.length;
		const blocked = menus({blocked: true});
		blocked.menus[0].items[2].enabled = false;
		blocked.menus[2].items[3].checked = true;
		appMenu.update(owner, blocked);
		assert.equal(menu.shown.length, count);
		assert.equal(find(show(menu), 'File', 'close').enabled, true);
		assert.equal(find(show(menu), 'View', 'Plein écran').enabled, true);
		assert.equal(find(show(menu), 'View', 'Plein écran').checked, undefined);
		assert.deepEqual(runs, []);

		// Added if the editor has no Close
		appMenu.update(owner, {menus: [item('file', {label: 'File', items: [item('new'),
			item('closeAll', {label: 'Close', items: [item('close')]})]})]});
		assert.deepEqual(find(show(menu), 'File').submenu.items.map(entry => entry.role ||
			entry.label || '-'), ['new', 'Close', '-', 'close']);
		assert.equal(find(show(menu), 'File', 'Close', 'close').role, undefined);
	});

	test('keeps the shortcuts of Edit commands and menus that the editor hides', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, {menus: [item('edit', {label: 'Edit', items: [item('undo')]})]});

		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 2', 'File', 'Edit', 'Window']);
		assert.deepEqual(find(show(menu), 'Edit').submenu.items.map(entry =>
			[entry.label || entry.role, entry.visible]), [['undo', true], ['pasteAndMatchStyle', true],
			['redo', false], ['cut', false], ['copy', false], ['paste', false], ['selectAll', false]]);

		appMenu.update(owner, {menus: [item('view', {label: 'View', items: [item('grid')]})]});
		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 3', 'File', 'Edit', 'View', 'Window']);

		appMenu.update(owner, {menus: [item('file', {label: 'Datei', items: []}),
			item('view', {label: 'View', items: [item('grid')]})]});
		assert.deepEqual(show(menu).items.map(entry => entry.label),
			['draw.io 4', 'Datei', 'Edit', 'View', 'Window']);
		assert.deepEqual(find(show(menu), 'Datei').submenu.items.map(entry => entry.role), ['close']);
		assert.deepEqual(find(show(menu), 'View').submenu.items.map(entry => entry.role ||
			entry.label || '-'), ['grid', '-', 'Full Screen']);

		// The default menus are not changed by the menus of a window
		appMenu.update(owner, null);
		assert.deepEqual(find(show(menu), 'File').submenu.items.map(entry => entry.role), ['close']);
		assert.deepEqual(find(show(menu), 'Edit').submenu.items.map(entry => entry.role), ['undo', 'copy']);
	});

	test('sets accelerators, but none that another item of the menu bar has', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, {menus: [item('file', {label: 'File', items: [item('a', {shortcut: '⌘+N'}),
			item('b', {shortcut: '⌘+W'}), item('c', {shortcut: '⌘+⌥+H'}), item('d', {shortcut: '⌘+⇧+Z'}),
			item('e', {shortcut: '⌃+⌘+F'}), item('f', {shortcut: '⌘+,'})]}),
			item('edit', {label: 'Edit', items: [item('copy'), item('redo', {shortcut: '⌘+Y'})]})]});

		assert.equal(find(show(menu), 'File', 'a').accelerator, 'Command+N');
		assert.equal(find(show(menu), 'File', 'b').accelerator, undefined);
		assert.equal(find(show(menu), 'File', 'c').accelerator, undefined);
		assert.equal(find(show(menu), 'File', 'd').accelerator, undefined);
		assert.equal(find(show(menu), 'File', 'e').accelerator, undefined);
		assert.equal(find(show(menu), 'File', 'f').accelerator, undefined);
		assert.equal(findSettings(show(menu)).accelerator, 'Command+,');
		assert.equal(find(show(menu), 'Edit', 'copy').accelerator, 'Command+C');
		assert.equal(find(show(menu), 'Edit', 'redo').accelerator, 'Command+Shift+Z');
	});

	test('shows & in labels', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, {menus: [item('file', {label: 'File', items: [item('a', {label: 'A&B'})]})]});

		assert.notEqual(find(show(menu), 'File', 'A&&B'), null);
	});

	test('updates states without another menu bar', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus({duplicate: false, grid: false}));
		const count = menu.shown.length;

		assert.equal(find(show(menu), 'Edit', 'duplicate').enabled, false);
		assert.equal(find(show(menu), 'View', 'grid').checked, false);

		appMenu.update(owner, menus());
		assert.equal(menu.shown.length, count);
		assert.equal(find(show(menu), 'Edit', 'duplicate').enabled, true);
		assert.equal(find(show(menu), 'View', 'grid').checked, true);
	});

	test('keeps the Edit commands enabled for text fields', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus({copy: false, duplicate: false, blocked: true}));

		assert.equal(find(show(menu), 'Edit', 'copy').enabled, true);
		assert.equal(find(show(menu), 'Edit', 'duplicate').enabled, false);
	});

	test('disables the items while a dialog or sheet is open', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};
		const enabled = () => [find(show(menu), 'File', 'new').enabled,
			find(show(menu), 'View', 'units').enabled, find(show(menu), 'View', 'units', 'inches').enabled,
			find(show(menu), 'View').enabled, find(show(menu), 'Edit', 'copy').enabled];

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());
		const count = menu.shown.length;
		assert.deepEqual(enabled(), [true, true, true, true, true]);

		appMenu.update(owner, menus({blocked: true}));
		assert.deepEqual(enabled(), [false, true, false, true, true]);

		appMenu.update(owner, menus());
		appMenu.setSheet(owner, true);
		assert.deepEqual(enabled(), [false, true, false, true, true]);

		appMenu.setSheet(owner, false);
		assert.deepEqual(enabled(), [true, true, true, true, true]);
		assert.equal(menu.shown.length, count);
	});

	test('shows the menus of the focused window', () =>
	{
		const {menu, appMenu, runs} = setup();
		const a = {name: 'a'};
		const b = {name: 'b'};

		appMenu.register(a);
		appMenu.register(b);
		appMenu.focus(a);
		appMenu.update(a, menus());

		const other = menus({duplicate: false});
		other.menus[0].items[0].label = 'Neu';
		appMenu.update(b, other);
		assert.notEqual(find(show(menu), 'File', 'new'), null);

		appMenu.focus(b);
		assert.notEqual(find(show(menu), 'File', 'Neu'), null);
		assert.equal(find(show(menu), 'Edit', 'duplicate').enabled, false);

		appMenu.unregister(b);
		assert.deepEqual(find(show(menu), 'File').submenu.items.map(entry => entry.role), ['close']);

		appMenu.focus(a);
		find(show(menu), 'File', 'new').click({});
		assert.deepEqual(runs, [[a, 'new', null]]);
	});

	test('runs items in the focused window if two windows have the same menus', () =>
	{
		const {menu, appMenu, runs} = setup();
		const a = {name: 'a'};
		const b = {name: 'b'};

		for (const owner of [a, b])
		{
			appMenu.register(owner);
			appMenu.update(owner, menus({duplicate: owner == a}));
		}

		appMenu.focus(a);
		const count = menu.shown.length;
		appMenu.focus(b);
		assert.equal(menu.shown.length, count);
		assert.equal(find(show(menu), 'Edit', 'duplicate').enabled, false);

		find(show(menu), 'File', 'new').click({});
		assert.deepEqual(runs, [[b, 'new', null]]);
	});

	test('keeps the mark of an item until the window sends the new state', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus({grid: false}));
		appMenu.update(owner, menus());

		find(show(menu), 'View', 'grid').click({});
		assert.equal(find(show(menu), 'View', 'grid').checked, true);
		assert.deepEqual(runs, [[owner, 'grid', null]]);
	});

	// What Electron passes for a mouse click and for everything else: a shortcut, an
	// item chosen with the keyboard, the search in Help, VoiceOver
	const mouse = {triggeredByAccelerator: false};
	const other = {triggeredByAccelerator: true};

	function press(key, options)
	{
		return Object.assign({type: 'keyDown', key: key, code: 'Key' + key.toUpperCase(),
			meta: true, control: false, alt: false, shift: false}, options);
	}

	test('runs items that are chosen without the mouse', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		find(show(menu), 'Edit', 'duplicate').click(mouse);
		find(show(menu), 'Edit', 'duplicate').click(other);
		find(show(menu), 'Edit', 'delete').click(other);

		// Another app is in front of the page, eg. a launcher that lists the menus
		state.focused = null;
		find(show(menu), 'Edit', 'duplicate').click(other);

		assert.deepEqual(runs.map(run => run[1]), ['duplicate', 'duplicate', 'delete', 'duplicate']);
	});

	test('runs no items for shortcuts that the page leaves to the menu bar', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};
		const run = (key, name, options) =>
		{
			runs.length = 0;
			appMenu.presses = [];
			appMenu.keyPressed(press(key, options));
			find(show(menu), 'Edit', name).click(other);

			return runs.length;
		};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, {menus: [item('edit', {label: 'Edit', items: [
			item('duplicate', {shortcut: '⌘+D'}), item('a', {shortcut: '⌘+⇧+S'}),
			item('b', {shortcut: '⌘+⌥+X'}), item('c', {shortcut: '⌘+0'}), item('d')]})]});

		assert.equal(run('d', 'duplicate'), 0);
		assert.equal(run('S', 'a', {shift: true}), 0);
		assert.equal(run('0', 'c', {code: 'Digit0'}), 0);
		// Option changes the character, in different ways on different layouts
		assert.equal(run('≈', 'b', {code: 'KeyX', alt: true}), 0);
		assert.equal(run('ˆ', 'b', {code: 'KeyB', alt: true}), 0);

		// Not the shortcut of the item
		assert.equal(run('d', 'duplicate', {meta: false}), 1);
		assert.equal(run('d', 'duplicate', {shift: true}), 1);
		assert.equal(run('d', 'duplicate', {type: 'keyUp'}), 1);
		assert.equal(run('e', 'duplicate'), 1);
		assert.equal(run('≈', 'duplicate', {alt: true}), 1);
		assert.equal(run('d', 'd'), 1);
	});

	test('knows the shortcuts of a page that is behind with its keys', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};
		const click = (name) => find(show(menu), 'Edit', name).click(other);

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		// Copy and New on a large diagram, the page handles New itself
		appMenu.keyPressed(press('c'));
		appMenu.keyPressed(press('n'));
		state.time += 3000;
		click('copy');
		assert.deepEqual(menu.actions, ['copy:']);

		// A shortcut and a character in a text field
		appMenu.keyPressed(press('d'));
		appMenu.keyPressed(press('x', {meta: false}));
		click('duplicate');

		// A key that is held
		appMenu.keyPressed(press('v'));
		appMenu.keyPressed(press('v'));
		appMenu.keyPressed(press('c'));
		click('paste');
		click('paste');
		click('copy');
		assert.deepEqual(menu.actions, ['copy:', 'paste:', 'paste:', 'copy:']);
		assert.deepEqual(runs, []);

		// Keys before it have been handled, so this is a choice
		appMenu.keyPressed(press('z'));
		appMenu.keyPressed(press('c'));
		click('copy');
		click('undo');
		assert.deepEqual(runs, [[owner, 'undo', 'undo']]);
	});

	test('runs no items for shortcuts while the window is minimized', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};
		const duplicate = (event) => find(show(menu), 'Edit', 'duplicate').click(event);

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		state.focused = null;
		duplicate(Object.assign({metaKey: true}, other));
		assert.deepEqual(runs, []);

		// Developer tools, whose keys are not reported
		state.focused = {};
		duplicate(other);
		assert.deepEqual(runs, []);

		// The modifiers say nothing after the page had the key
		state.focused = undefined;
		duplicate(Object.assign({metaKey: true}, other));
		assert.equal(runs.length, 1);
	});

	test('sends Edit commands to whatever has the keyboard', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		appMenu.keyPressed(press('c'));
		find(show(menu), 'Edit', 'copy').click(other);
		assert.deepEqual(menu.actions, ['copy:']);
		assert.deepEqual(runs, []);

		// The page decides if its diagram or one of its text fields is used
		find(show(menu), 'Edit', 'copy').click(mouse);
		find(show(menu), 'Edit', 'undo').click(other);
		assert.deepEqual(runs, [[owner, 'copy', 'copy'], [owner, 'undo', 'undo']]);

		// Save panel or developer tools
		state.focused = null;
		find(show(menu), 'Edit', 'paste').click(mouse);
		find(show(menu), 'Edit', 'paste').click(other);
		assert.deepEqual(menu.actions, ['copy:', 'paste:', 'paste:']);
		assert.equal(runs.length, 2);
	});

	test('does not take an earlier key press for a shortcut', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};
		const undo = () => find(show(menu), 'Edit', 'undo').click(other);

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		// Undone by the page, then Undo is chosen with the keyboard
		appMenu.keyPressed(press('z'));
		show(menu).open();
		undo();
		assert.equal(runs.length, 1);

		// Undo is chosen in a launcher, which does not open the menu
		appMenu.keyPressed(press('z'));
		state.time += 6000;
		undo();
		assert.equal(runs.length, 2);
		assert.deepEqual(menu.actions, []);
	});

	test('runs an Edit command in a text field once and only if it was chosen', () =>
	{
		const {menu, appMenu, state} = setup();
		const owner = {};
		const choose = () => find(show(menu), 'Edit', 'paste').click(mouse);

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());

		appMenu.runEditCommand(owner, 'paste');
		assert.deepEqual(menu.actions, []);

		choose();
		appMenu.runEditCommand(owner, 'paste');
		appMenu.runEditCommand(owner, 'paste');
		assert.deepEqual(menu.actions, ['paste:']);

		// Another command or window, or too late
		choose();
		appMenu.runEditCommand(owner, 'copy');
		choose();
		appMenu.runEditCommand({}, 'paste');
		choose();
		state.time += 6000;
		appMenu.runEditCommand(owner, 'paste');
		choose();
		state.focused = null;
		appMenu.runEditCommand(owner, 'paste');
		appMenu.runEditCommand(owner, 'toString');
		appMenu.runEditCommand(owner, null);
		assert.deepEqual(menu.actions, ['paste:']);
	});

	test('runs each Edit command that was chosen before a busy page answers', () =>
	{
		const {menu, appMenu, state} = setup();
		const a = {};
		const b = {};
		const choose = (key) => find(show(menu), 'Edit', key).click(mouse);
		const answer = (owner, ...keys) =>
		{
			menu.actions = [];
			keys.forEach(key => appMenu.runEditCommand(owner, key));

			return menu.actions;
		};

		[a, b].forEach(owner =>
		{
			appMenu.register(owner);
			appMenu.update(owner, menus());
		});

		appMenu.focus(a);

		choose('paste');
		choose('paste');
		assert.deepEqual(answer(a, 'paste', 'paste', 'paste'), ['paste:', 'paste:']);

		choose('copy');
		choose('paste');
		assert.deepEqual(answer(a, 'copy', 'paste'), ['copy:', 'paste:']);

		// Copy was for the diagram
		choose('copy');
		choose('paste');
		assert.deepEqual(answer(a, 'paste', 'copy'), ['paste:']);

		// Not those of another window, and not without the focus
		choose('paste');
		choose('paste');
		appMenu.focus(b);
		choose('paste');
		assert.deepEqual(answer(b, 'paste', 'paste'), ['paste:']);
		assert.deepEqual(answer(a, 'paste'), []);
		appMenu.focus(a);
		assert.deepEqual(answer(a, 'paste', 'paste'), ['paste:']);
		appMenu.focus(b);

		// Only the first one is too late
		choose('paste');
		state.time += 3000;
		choose('paste');
		state.time += 3000;
		assert.deepEqual(answer(b, 'paste', 'paste'), ['paste:']);

		// Closed windows are not kept
		choose('paste');
		appMenu.unregister(b);
		assert.deepEqual(appMenu.edits, []);
	});

	test('shows the default menus for a minimized window', () =>
	{
		const {menu, appMenu} = setup();
		const a = {};
		const b = {};

		appMenu.register(a);
		appMenu.register(b);
		appMenu.update(a, menus());
		appMenu.update(b, menus());
		appMenu.focus(a);
		appMenu.blur(a);
		assert.deepEqual(show(menu).items.map(entry => entry.label).slice(1), ['File', 'Edit', 'Window']);

		// Another window has the focus already
		appMenu.focus(b);
		appMenu.blur(a);
		assert.notEqual(find(show(menu), 'View'), null);
	});

	test('builds the menu bar again after an error', () =>
	{
		const {menu, appMenu} = setup();
		const owner = {};
		const setApplicationMenu = menu.setApplicationMenu;

		appMenu.register(owner);
		appMenu.focus(owner);
		menu.setApplicationMenu = () => { throw new Error('Failed'); };
		assert.throws(() => appMenu.update(owner, menus()));
		menu.setApplicationMenu = setApplicationMenu;
		appMenu.update(owner, menus());
		assert.notEqual(find(show(menu), 'View'), null);
	});

	test('does not run items of a window with a sheet', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());
		appMenu.setSheet(owner, true);

		find(show(menu), 'File', 'new').click({});
		assert.deepEqual(runs, []);
	});

	test('does not run an item of a window that was closed', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, menus());
		const open = show(menu);
		appMenu.unregister(owner);

		find(open, 'File', 'new').click({});
		assert.deepEqual(runs, []);
	});

	test('opens the configuration of the focused window from Settings in the application menu', () =>
	{
		const {menu, appMenu, runs} = setup();
		const a = {};
		const b = {};

		// The default menus of a window without its own
		assert.equal(findSettings(show(menu)).enabled, false);
		assert.equal(findSettings(show(menu)).accelerator, 'Command+,');
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, []);

		appMenu.register(a);
		appMenu.register(b);
		appMenu.update(a, withExtras());
		appMenu.update(b, menus());
		appMenu.focus(a);
		assert.equal(findSettings(show(menu)).enabled, true);

		findSettings(show(menu)).click(mouse);
		findSettings(show(menu)).click(other);
		assert.deepEqual(runs, [[a, 'configuration', null], [a, 'configuration', null]]);

		// A window without the configuration
		runs.length = 0;
		appMenu.focus(b);
		assert.equal(findSettings(show(menu)).enabled, false);
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, []);
	});

	test('disables Settings while the configuration or a dialog or sheet is not available', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, withExtras());
		const count = menu.shown.length;

		appMenu.update(owner, withExtras({blocked: true}));
		assert.equal(findSettings(show(menu)).enabled, false);
		findSettings(show(menu)).click(mouse);

		appMenu.update(owner, withExtras({configuration: false}));
		assert.equal(findSettings(show(menu)).enabled, false);
		findSettings(show(menu)).click(mouse);

		appMenu.update(owner, withExtras());
		appMenu.setSheet(owner, true);
		assert.equal(findSettings(show(menu)).enabled, false);
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, []);

		appMenu.setSheet(owner, false);
		assert.equal(findSettings(show(menu)).enabled, true);
		assert.equal(menu.shown.length, count);
	});

	test('opens Settings with Command+, which the page leaves to the menu bar', () =>
	{
		const {menu, appMenu, runs, state} = setup();
		const owner = {};
		const comma = () =>
		{
			appMenu.keyPressed(press(',', {code: 'Comma'}));
			findSettings(show(menu)).click(other);
		};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, withExtras());

		comma();
		assert.deepEqual(runs, [[owner, 'configuration', null]]);

		// The press is taken, the next choice is another one
		findSettings(show(menu)).click(other);
		assert.equal(runs.length, 2);

		// Developer tools, whose keys are not reported
		runs.length = 0;
		state.focused = {};
		findSettings(show(menu)).click(other);

		// Minimized, no page has the keyboard
		state.focused = null;
		findSettings(show(menu)).click(Object.assign({metaKey: true}, other));
		assert.deepEqual(runs, []);
	});

	test('opens the Settings of the theme before the configuration, not in its menu', () =>
	{
		const {menu, appMenu, runs} = setup();
		const owner = {};

		appMenu.register(owner);
		appMenu.focus(owner);
		appMenu.update(owner, withThemeSettings());

		assert.deepEqual(find(show(menu), 'Extras').submenu.items.map(entry => entry.label || '-'),
			['editDiagram', '-', 'Configuration...']);
		assert.equal(findSettings(show(menu)).enabled, true);
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, [[owner, 'simpleSettings', null]]);

		// Its state, not that of the configuration
		runs.length = 0;
		const count = menu.shown.length;
		appMenu.update(owner, withThemeSettings({settings: false}));
		assert.equal(menu.shown.length, count);
		assert.equal(findSettings(show(menu)).enabled, false);
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, []);

		// Without it, the configuration again
		appMenu.update(owner, withExtras());
		assert.equal(findSettings(show(menu)).enabled, true);
		findSettings(show(menu)).click(mouse);
		assert.deepEqual(runs, [[owner, 'configuration', null]]);

		appMenu.update(owner, null);
		assert.equal(findSettings(show(menu)).enabled, false);
	});
});

describe('electron.js', () =>
{
	const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),
		'..', 'main', 'electron.js'), 'utf8');

	test('puts Settings into the application menu', () =>
	{
		assert.match(source, /appMenu\.start\(\(settings\) => \(\{\s+label: app\.name,\s+submenu: \[[\s\S]*?\n\t+settings,\n[\s\S]*?\{ role: 'quit' \}/);
	});
});
