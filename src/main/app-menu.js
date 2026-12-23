// Shows the editor's own menus (File, Edit, View...) in the macOS menu bar
// [jgraph/drawio-desktop#2551]. Each window sends its menus as a tree whenever
// they change, the menu bar shows those of the focused window, and a click goes
// back to the window that sent the item.
// No Electron imports, Menu is injected, so it is unit testable.
import { getMenuLabels, getMenuLanguage } from './menu-labels.js';

// Commands that go to whatever has the keyboard (a text field, the save panel,
// the diagram), so macOS needs an item with this shortcut for each of them
const editCommands = {
	undo: {action: 'undo:', accelerator: 'Command+Z'},
	redo: {action: 'redo:', accelerator: 'Command+Shift+Z'},
	cut: {action: 'cut:', accelerator: 'Command+X'},
	copy: {action: 'copy:', accelerator: 'Command+C'},
	paste: {action: 'paste:', accelerator: 'Command+V'},
	selectAll: {action: 'selectAll:', accelerator: 'Command+A'}
};

// Settings in the application menu, as macOS apps have it, runs the Settings of
// the theme (Fusion's), which leaves the editor's menu it is in, or else the
// editor's Configuration. The page leaves Command+, to the menu bar, it is only
// subscript while a label is edited
const settingsId = 'settings';
const settingsAccelerator = 'Command+,';
const themeSettingsKey = 'simpleSettings';

// The layout of the menu bar that a window can ask for. With it the web app
// leaves the update check, the window zoom and About out of Help, and the
// window zoom is in View. Without it the menus are those of an older web app
const macLayout = 'mac';

// Zoom factors of the window, the same steps as the web app's Help menu
const zoomSteps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

// Shortcuts of other items in the menu bar, an item of the editor must not take
// them: Quit, Close, Hide, Hide Others, Full Screen, Settings and the Edit commands.
// The window zoom has none, Command+0, Command+Plus and Command+Minus zoom the diagram
const reservedAccelerators = ['Command+Q', 'Command+W', 'Command+H', 'Command+Alt+H',
	'Command+Control+F', settingsAccelerator].concat(
	Object.values(editCommands).map(command => command.accelerator));

// Time for a busy page to leave a shortcut to the menu bar, or to answer
const maxPageDelay = 5000;

const modifiers = ['Command', 'Control', 'Alt', 'Shift'];

const modifierNames = new Map([['⌘', 'Command'], ['Cmd', 'Command'], ['⌃', 'Control'],
	['Ctrl', 'Control'], ['⌥', 'Alt'], ['Alt', 'Alt'], ['⇧', 'Shift'], ['Shift', 'Shift']]);

// Returns the Electron accelerator for a shortcut as the editor shows it, eg.
// ⌘+⇧+S, or null for those that cannot be one. Accelerators cannot be shown
// without being registered on macOS, so those without Command are left out: they
// are keys that type something (D for a rectangle, ⌥+⇧+K) or that text fields
// need (Delete)
export function getAccelerator(shortcut)
{
	if (typeof shortcut !== 'string') return null;

	const parts = shortcut.split('+');
	const key = parts.pop();
	const used = new Set(parts.map(part => modifierNames.get(part)));

	if (!/^[A-Z0-9.,]$/.test(key) || used.has(undefined) ||
		used.size != parts.length || !used.has('Command'))
	{
		return null;
	}

	return modifiers.filter(modifier => used.has(modifier)).concat(key).join('+');
}

// Returns what an accelerator and the key press for it have in common. With Alt, the
// key of the press is a special character, so that only the modifiers count
function getPressId(modifierKeys, key)
{
	return modifierKeys.concat(modifierKeys.includes('Alt') ? [] : key).join('+');
}

// Returns the zoom factor of the window after the given one, the one before it
// for a negative direction, or 1 (Actual Size) for 0
export function getZoomFactor(factor, direction)
{
	if (direction > 0)
	{
		return zoomSteps.find(step => step - factor > 0.01) ?? zoomSteps[zoomSteps.length - 1];
	}
	else if (direction < 0)
	{
		return zoomSteps.findLast(step => step - factor < -0.01) ?? zoomSteps[0];
	}

	return 1;
}

// Gives the contents of a window the zoom factor of getZoomFactor for the
// direction, nothing if they are missing or destroyed. For View ▸ Interface
// Size and the zoom messages of the web app's Help menu, each on its own window
export function zoomContents(contents, direction)
{
	if (contents != null && !contents.isDestroyed())
	{
		contents.zoomFactor = getZoomFactor(contents.zoomFactor, direction);
	}
}

// Returns the press ID for a key press with Command (see before-input-event), null
// for others
function getInputId(input)
{
	return input.type === 'keyDown' && input.meta ? getPressId(['Command'].concat(
		input.control ? 'Control' : [], input.alt ? 'Alt' : [], input.shift ? 'Shift' : []),
		input.key.toUpperCase()) : null;
}

// Returns the press ID for an accelerator
function getAcceleratorId(accelerator)
{
	const parts = accelerator.split('+');
	const key = parts.pop();

	return getPressId(parts, key);
}

// Returns the Edit command (a key of editCommands) of an item in the Edit menu
export function getEditCommand(menuKey, key)
{
	return menuKey === 'edit' && typeof key === 'string' &&
		Object.hasOwn(editCommands, key) ? key : null;
}

// Returns a copy of the items without separators at the start, at the end or next
// to each other. Throws an error for items that are not valid. A message can contain
// an object more than once, which can be a cycle, so that objects and IDs that are
// not unique are not valid. Quit is in the application menu on macOS, and so is
// the Settings of the theme, which goes into moved.settings
function readItems(items, seen, moved)
{
	if (!Array.isArray(items)) throw new Error('Not an array');

	const result = [];
	let separator = false;

	for (const item of items)
	{
		if (item == null || typeof item !== 'object' || seen.has(item)) throw new Error('Invalid item');

		seen.add(item);

		if (item.separator === true)
		{
			separator = result.length > 0;
			continue;
		}

		if (typeof item.id !== 'string' || typeof item.label !== 'string' || seen.has(item.id))
		{
			throw new Error('Invalid item');
		}

		seen.add(item.id);

		if (item.key === 'exit') continue;

		const copy = {id: item.id, label: item.label, enabled: item.enabled !== false};

		if (typeof item.key === 'string') copy.key = item.key;

		if (item.items != null)
		{
			copy.items = readItems(item.items, seen, moved);
		}
		else
		{
			const accelerator = getAccelerator(item.shortcut);

			if (accelerator != null && !reservedAccelerators.includes(accelerator))
			{
				copy.accelerator = accelerator;
			}

			// Items that are not checkable have no mark and no state
			copy.checkable = item.toggle === true || item.checked === true;
			copy.checked = item.checked === true;

			if (copy.key === themeSettingsKey)
			{
				moved.settings ??= copy;
				continue;
			}
		}

		if (separator)
		{
			result.push({separator: true});
			separator = false;
		}

		result.push(copy);
	}

	return result;
}

// Returns a copy of the menus a window sent, or null if they are not valid, in
// which case the window has the default menus
export function readMenus(data)
{
	let menus = [];
	const moved = {settings: null};

	try
	{
		menus = readItems(data.menus, new Set(), moved);
	}
	catch (e)
	{
		// Default menus
	}

	return menus.length > 0 && menus.every(menu => menu.items != null) ?
		{menus: menus, settings: moved.settings, blocked: data.blocked === true,
			layout: data.layout === macLayout ? macLayout : null,
			language: typeof data.language === 'string' ? getMenuLanguage(data.language) : null} : null;
}

// Describes everything that needs a new menu if it changes. The enabled and
// checked states are left out, as these can be changed while the menu exists
export function getStructure(menus)
{
	return JSON.stringify(menus, (key, value) =>
		key === 'enabled' || key === 'checked' ? undefined : value);
}

// Returns {item, menuKey} of the item that Settings runs, null if the window has none
function findSettings(entry)
{
	return entry.settings != null ? {item: entry.settings, menuKey: themeSettingsKey} :
		findConfiguration(entry.menus, null);
}

// Returns {item, menuKey} of the editor's Configuration, null if the menus have none
function findConfiguration(items, menuKey)
{
	for (const item of items)
	{
		if (item.separator) continue;

		if (item.items != null)
		{
			const found = findConfiguration(item.items, getMenuKey(item, menuKey));

			if (found != null) return found;
		}
		else if (menuKey != null && item.key === 'configuration')
		{
			return {item: item, menuKey: menuKey};
		}
	}

	return null;
}

// Does not collide with the ids of the items in the application menu
function getMenuItemId(item)
{
	return 'editor:' + item.id;
}

// Returns the key of the menu in the menu bar that the children of an item are in
function getMenuKey(item, menuKey)
{
	return menuKey ?? item.key ?? '';
}

export default class AppMenu
{
	// menu: Electron's Menu
	// getFocused(): the page that has the keyboard, null if there is none
	// runItem(owner, id, command): runs an item in the window
	constructor({menu, getFocused, runItem, now = Date.now})
	{
		this.menu = menu;
		this.getFocused = getFocused;
		this.runItem = runItem;
		this.now = now;
		// {id, time} of the shortcuts that the page has not left to the menu bar yet
		this.presses = [];
		// {owner, command, time} of the Edit commands that the pages were asked to run
		this.edits = [];
		// owner (a webContents) -> {menus, settings, layout, language, structure, blocked, sheet}
		this.owners = new Map();
		// The window whose menus are shown, null for the default menus
		this.current = null;
		this.shownStructure = null;
		// id -> {menuItem, item} of the items in the menu bar
		this.shownItems = new Map();
		// The Settings item in the menu bar
		this.settingsItem = null;
		this.getAppMenu = null;
		this.getDefaultMenus = null;
		this.getWindowMenu = null;
		// The language of the menus that were shown last, that of the Mac until then
		this.language = null;
	}

	// Shows the menu bar. The functions return templates with the given labels (see
	// menu-labels.js) and are called each time the menu bar is built, as the labels
	// and states of their items change. getAppMenu(settings, labels) returns the
	// application menu with the given Settings item, getDefaultMenus(labels) the
	// File and Edit menus of windows that sent no menus, getWindowMenu(labels) the
	// Window menu, before Help. locale is the language of the Mac
	start(getAppMenu, getDefaultMenus, getWindowMenu, locale)
	{
		this.getAppMenu = getAppMenu;
		this.getDefaultMenus = getDefaultMenus;
		this.getWindowMenu = getWindowMenu ?? null;
		this.language ??= getMenuLanguage(locale);
		this.show();
	}

	// Only registered windows can have menus
	register(owner)
	{
		this.owners.set(owner, {menus: null, settings: null, layout: null, language: null,
			structure: null, blocked: false, sheet: false});
	}

	unregister(owner)
	{
		this.owners.delete(owner);
		this.edits = this.edits.filter(edit => edit.owner !== owner);
		this.blur(owner);
	}

	// Shows the menus of the window that got the focus
	focus(owner)
	{
		this.current = this.owners.has(owner) ? owner : null;
		this.refresh();
	}

	// Shows the default menus if those of the window are shown
	blur(owner)
	{
		if (this.current === owner)
		{
			this.focus(null);
		}
	}

	// Takes the menus a window sent, null to return it to the default menus
	update(owner, data)
	{
		const entry = this.owners.get(owner);

		if (entry != null)
		{
			const read = readMenus(data);

			entry.menus = read != null ? read.menus : null;
			entry.settings = read != null ? read.settings : null;
			entry.layout = read != null ? read.layout : null;
			entry.language = read != null ? read.language : null;
			entry.blocked = read != null && read.blocked;
			// The layout adds items
			entry.structure = read != null ? read.layout + getStructure(read.menus) : null;
			this.ownerChanged(owner);
		}
	}

	// A sheet (save panel, message box) blocks its window, but not the menu bar
	setSheet(owner, sheet)
	{
		const entry = this.owners.get(owner);

		if (entry != null)
		{
			entry.sheet = sheet;
			this.ownerChanged(owner);
		}
	}

	ownerChanged(owner)
	{
		if (this.current === owner)
		{
			this.refresh();
		}
	}

	// Returns the window whose menus are shown if it has sent them
	getEntry()
	{
		const entry = this.owners.get(this.current);

		return entry != null && entry.menus != null ? entry : null;
	}

	// The items of the desktop app are in the language of the editor, as the menus
	// next to them, which can be set to another one than that of the Mac. Without
	// menus (all windows are minimized) it is that of the last ones shown
	getLanguage(entry)
	{
		return entry?.language ?? this.language;
	}

	// Describes everything that needs a new menu bar if it changes
	getShownStructure(entry)
	{
		return this.getLanguage(entry) + (entry != null ? entry.structure : '');
	}

	// Updates the states of the items, or builds the menu bar if the items differ
	refresh()
	{
		const entry = this.getEntry();
		this.language = this.getLanguage(entry);

		if (this.getShownStructure(entry) !== this.shownStructure)
		{
			this.show();
		}
		else if (entry != null)
		{
			this.updateItems(entry.menus, entry, null);

			if (this.settingsItem != null)
			{
				this.settingsItem.enabled = this.isSettingsEnabled(entry);
			}
		}
	}

	show()
	{
		if (this.getAppMenu == null) return;

		const entry = this.getEntry();
		const labels = getMenuLabels(this.getLanguage(entry));
		const appMenu = this.getAppMenu(this.createSettings(entry, labels), labels);
		const menu = this.menu.buildFromTemplate([appMenu].concat(
			entry != null ? this.createTemplate(entry, labels) :
				this.getDefaultMenus(labels).concat(this.getWindowMenu?.(labels) ?? [])));

		// Not for shortcuts, so that an item of an open menu is always a choice
		menu.on('menu-will-show', () => this.presses = []);

		this.menu.setApplicationMenu(menu);
		this.shownStructure = this.getShownStructure(entry);
		this.shownItems.clear();
		this.settingsItem = menu.items[0].submenu.items.find(
			menuItem => menuItem.id === settingsId) ?? null;

		if (entry != null)
		{
			this.addShownItems(entry.menus, menu);
		}
	}

	addShownItems(items, menu)
	{
		const menuItems = new Map(menu.items.map(menuItem => [menuItem.id, menuItem]));

		for (const item of items)
		{
			const menuItem = item.separator ? null : menuItems.get(getMenuItemId(item));

			if (menuItem != null)
			{
				this.shownItems.set(item.id, {menuItem: menuItem, item: item});

				if (item.items != null)
				{
					this.addShownItems(item.items, menuItem.submenu);
				}
			}
		}
	}

	updateItems(items, entry, menuKey)
	{
		for (const item of items)
		{
			const shown = item.separator ? null : this.shownItems.get(item.id);

			if (shown != null)
			{
				shown.item = item;
				shown.menuItem.enabled = this.isItemEnabled(item, entry, menuKey);

				if (item.checkable)
				{
					shown.menuItem.checked = item.checked;
				}

				if (item.items != null)
				{
					this.updateItems(item.items, entry, getMenuKey(item, menuKey));
				}
			}
		}
	}

	// The menus in the menu bar always open. The Edit commands are always enabled
	// as a disabled item would keep its shortcut from text fields
	isItemEnabled(item, entry, menuKey)
	{
		return menuKey == null || getEditCommand(menuKey, item.key) != null ||
			(item.enabled && (item.items != null || (!entry.blocked && !entry.sheet)));
	}

	isSettingsEnabled(entry)
	{
		const settings = entry != null ? findSettings(entry) : null;

		return settings != null && this.isItemEnabled(settings.item, entry, settings.menuKey);
	}

	createSettings(entry, labels)
	{
		return {
			id: settingsId,
			label: labels.settings,
			accelerator: settingsAccelerator,
			enabled: this.isSettingsEnabled(entry),
			click: (menuItem, window, event) => this.clickSettings(event)
		};
	}

	// Runs the Settings or Configuration of the window whose menus are shown,
	// also for Command+, which the page has left
	clickSettings(event)
	{
		const entry = this.getEntry();
		const owner = this.current;
		const left = event != null && event.triggeredByAccelerator === true &&
			this.takePress(settingsAccelerator);

		if (entry != null && !entry.sheet && this.isSettingsEnabled(entry) &&
			(left || !this.isByShortcut(settingsAccelerator, event, owner)))
		{
			this.runItem(owner, findSettings(entry).item.id, null);
		}
	}

	createTemplate(entry, labels)
	{
		const template = entry.menus.map(item =>
		{
			const result = this.createItem(item, entry, null);

			// Close closes the window with Command+W, which asks to save the
			// diagram, where the editor's would load an empty diagram in it.
			// Full Screen is that of the window, as the green button. It is not
			// the role, as macOS 26 shows an item of its own next to the role's
			if (item.key === 'file')
			{
				this.addNativeItem(result.submenu, item.items, 'close', {role: 'close', label: labels.close});
			}
			else if (item.key === 'edit')
			{
				this.addEditItems(result.submenu, item.items, labels);
			}
			else if (item.key === 'view')
			{
				const fullScreen = this.addNativeItem(result.submenu, item.items, 'fullscreen', {
					label: labels.fullScreen,
					accelerator: 'Control+Command+F',
					click: (menuItem, window) => window?.setFullScreen(!window.isFullScreen())
				});

				if (entry.layout === macLayout)
				{
					this.addZoomItems(result.submenu, fullScreen, labels);
				}
			}

			return result;
		});

		// Menus that the editor does not have
		this.getDefaultMenus(labels).forEach((menu, index) =>
		{
			if (!entry.menus.some(item => item.key === menu.id))
			{
				template.splice(index, 0, menu);
			}
		});

		if (this.getWindowMenu != null)
		{
			const help = template.findIndex(menu => menu.role === 'help');
			template.splice(help >= 0 ? help : template.length, 0, this.createWindowMenu(entry, labels));
		}

		return template;
	}

	// Returns the Window menu. It has the window zoom, after Minimize and Zoom, if
	// the editor has no View menu for it (hideMenus in the configuration), as the
	// web app leaves it out of Help all the same
	createWindowMenu(entry, labels)
	{
		const windowMenu = this.getWindowMenu(labels);

		if (entry.layout !== macLayout || entry.menus.some(item => item.key === 'view'))
		{
			return windowMenu;
		}

		this.addZoomItems(windowMenu.submenu, windowMenu.submenu.find(
			item => item.type === 'separator'), labels);

		return windowMenu;
	}

	// Puts a native item in the place of the editor's item with the key, with its
	// label, or at the end of the menu if the editor has none. Its shortcut and
	// state are those of macOS. Returns the item in the submenu
	addNativeItem(submenu, items, key, item)
	{
		const index = items.findIndex(entry => entry.key === key && entry.items == null);

		if (index >= 0)
		{
			submenu[index] = Object.assign({}, item, {label: submenu[index].label});

			return submenu[index];
		}

		this.addLast(submenu, item);

		return item;
	}

	// Adds the zoom of the window, which the web app has left out of Help with the
	// layout of macOS, before the given item, or last without one: in View before
	// Full Screen and in its section, as both are about the window. In a submenu, as
	// Zoom In and Zoom Out of the diagram are in View as well. Without shortcuts,
	// those of the window zoom in browsers zoom the diagram
	addZoomItems(submenu, before, labels)
	{
		const index = before != null ? submenu.indexOf(before) : submenu.length;
		const zoom = (direction) => (menuItem, window) => zoomContents(window?.webContents, direction);

		submenu.splice(index, 0, ...(index > 0 && submenu[index - 1].type !== 'separator' ?
			[{type: 'separator'}] : []), {
			label: labels.interfaceSize,
			submenu: [
				{label: labels.actualSize, click: zoom(0)},
				{label: labels.zoomIn, click: zoom(1)},
				{label: labels.zoomOut, click: zoom(-1)}
			]
		});
	}

	// Adds an item in a section of its own at the end of a menu
	addLast(submenu, item)
	{
		if (submenu.length > 0)
		{
			submenu.push({type: 'separator'});
		}

		submenu.push(item);
	}

	// Adds what text fields need and the editor does not have. Shortcuts of
	// hidden items work on macOS
	addEditItems(submenu, items, labels)
	{
		const paste = items.findIndex(item => item.key === 'paste');
		submenu.splice(paste >= 0 ? paste + 1 : submenu.length, 0,
			{role: 'pasteAndMatchStyle', label: labels.pasteAndMatchStyle});

		for (const command of Object.keys(editCommands))
		{
			if (!items.some(item => item.key === command))
			{
				submenu.push({role: command, visible: false});
			}
		}
	}

	createItem(item, entry, menuKey)
	{
		if (item.separator) return {type: 'separator'};

		const result = {
			id: getMenuItemId(item),
			// An & is a mnemonic for Electron
			label: item.label.replace(/&/g, '&&'),
			enabled: this.isItemEnabled(item, entry, menuKey)
		};

		if (item.items != null)
		{
			// Adds the search field of macOS
			if (menuKey == null && item.key === 'help')
			{
				result.role = 'help';
			}

			result.submenu = item.items.map(child =>
				this.createItem(child, entry, getMenuKey(item, menuKey)));

			return result;
		}

		const command = getEditCommand(menuKey, item.key);
		const accelerator = command != null ? editCommands[command].accelerator : item.accelerator;

		if (accelerator != null)
		{
			result.accelerator = accelerator;
		}

		if (item.checkable)
		{
			result.type = 'checkbox';
			result.checked = item.checked;
		}

		result.click = (menuItem, window, event) =>
			this.click(item.id, command, accelerator, menuItem, event);

		return result;
	}

	// Takes the key presses in a window
	keyPressed(input)
	{
		const id = getInputId(input);

		if (id != null)
		{
			this.removeOld();
			this.presses.push({id: id, time: this.now()});
		}
	}

	removeOld()
	{
		const isRecent = entry => this.now() - entry.time < maxPageDelay;

		this.presses = this.presses.filter(isRecent);
		this.edits = this.edits.filter(isRecent);
	}

	// Returns true if an item runs because of its shortcut. The page gets the key
	// first and handles the shortcuts of the editor itself. The menu bar gets those
	// that it leaves, eg. Command+D in a text field of a dialog, which must not
	// duplicate the selected shapes.
	// Electron's triggeredByAccelerator does not tell, as it is also set for items
	// that are chosen with the keyboard, the search in Help, VoiceOver or other
	// accessibility clients, and the modifiers in the event are those after the page
	// has left the key, when Command can be up
	isByShortcut(accelerator, event, owner)
	{
		if (accelerator == null || event == null || event.triggeredByAccelerator !== true)
		{
			return false;
		}

		if (this.takePress(accelerator))
		{
			return true;
		}

		// Without a page that has the key, the event is the one of the key. The
		// developer tools do not report theirs
		const focused = this.getFocused();

		return focused == null ? event.metaKey === true : focused !== owner;
	}

	// Returns true if the page has left a recent key press of the accelerator to
	// the menu bar and removes it with those before it, which the page has left
	// in their order
	takePress(accelerator)
	{
		this.removeOld();

		const id = getAcceleratorId(accelerator);
		const index = this.presses.findIndex(press => press.id === id);

		if (index >= 0)
		{
			this.presses.splice(0, index + 1);

			return true;
		}

		return false;
	}

	click(id, command, accelerator, menuItem, event)
	{
		const shown = this.shownItems.get(id);

		// Electron has toggled the mark, the window sends the new state
		if (shown != null && shown.item.checkable)
		{
			menuItem.checked = shown.item.checked;
		}

		const owner = this.current;
		const entry = this.owners.get(owner);
		const byShortcut = this.isByShortcut(accelerator, event, owner);

		if (command != null)
		{
			// The page knows if the diagram or one of its text fields is used
			if (entry != null && !byShortcut && this.getFocused() === owner)
			{
				this.removeOld();
				this.edits.push({owner: owner, command: command, time: this.now()});
				this.runItem(owner, id, command);
			}
			else
			{
				this.menu.sendActionToFirstResponder(editCommands[command].action);
			}
		}
		else if (entry != null && !entry.sheet && !byShortcut)
		{
			this.runItem(owner, id, null);
		}
	}

	// Runs an Edit command that was chosen in the menu bar in a text field, which
	// the page has asked for. Only once per choice, as a script in the page must not
	// be able to paste by itself
	runEditCommand(owner, command)
	{
		this.removeOld();

		// The page answers in the order of the choices, those before this one were
		// for its diagram
		const index = this.edits.findIndex(edit => edit.owner === owner && edit.command === command);

		if (index >= 0)
		{
			this.edits = this.edits.filter((edit, i) => i > index || edit.owner !== owner);

			if (this.getFocused() === owner)
			{
				this.menu.sendActionToFirstResponder(editCommands[command].action);
			}
		}
	}
}
