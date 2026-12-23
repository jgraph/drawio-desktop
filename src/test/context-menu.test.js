// Unit tests for the menu of a right click in a page (src/main/context-menu.js)
// with a fake webContents and Menu, no Electron needed
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { getContextMenuTemplate, attachContextMenus } from '../main/context-menu.js';

// Context-menu params of Electron for a right click on nothing in particular
function params(values = {})
{
	return Object.assign({isEditable: false, selectionText: '', misspelledWord: '',
		dictionarySuggestions: [], mediaType: 'none', srcURL: '', linkURL: '', x: 10, y: 20,
		editFlags: {canCut: true, canCopy: true, canPaste: true, canSelectAll: true},
		menuSourceType: 'mouse'}, values);
}

// Records the calls of the menu items
function fakeContents()
{
	const contents = new EventEmitter();
	contents.calls = [];
	contents.destroyed = false;
	contents.isDestroyed = () => contents.destroyed;

	for (const name of ['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll',
		'replaceMisspelling', 'copyImageAt', 'inspectElement', 'downloadURL'])
	{
		contents[name] = (...args) => contents.calls.push([name, ...args]);
	}

	contents.session = {addWordToSpellCheckerDictionary: (word) => contents.calls.push(['learn', word])};
	contents.devToolsWebContents = {focus: () => contents.calls.push(['focusDevTools'])};

	return contents;
}

function labels(template)
{
	return template.map(item => item.type == 'separator' ? '-' :
		item.label + (item.enabled === false ? ' (disabled)' : ''));
}

function click(template, label)
{
	const item = template.find(item => item.label == label);
	assert.ok(item != null, 'no item ' + label);
	item.click();
}

describe('getContextMenuTemplate', () =>
{
	test('an empty text field can paste and select', () =>
	{
		const template = getContextMenuTemplate(params({isEditable: true}), fakeContents(), false);

		assert.deepEqual(labels(template), ['Cu&t (disabled)', '&Copy (disabled)', '&Paste',
			'Paste and &Match Style', 'Select &All']);
	});

	test('text selected in a field can be cut and copied', () =>
	{
		const contents = fakeContents();
		const template = getContextMenuTemplate(params({isEditable: true, selectionText: 'abc'}), contents, false);

		assert.deepEqual(labels(template), ['Cu&t', '&Copy', '&Paste', 'Paste and &Match Style', 'Select &All']);

		for (const item of template)
		{
			item.click();
		}

		assert.deepEqual(contents.calls, [['cut'], ['copy'], ['paste'], ['pasteAndMatchStyle'], ['selectAll']]);
	});

	test('a clipboard without text leaves paste off', () =>
	{
		const template = getContextMenuTemplate(params({isEditable: true, selectionText: 'abc',
			editFlags: {canCut: true, canCopy: true, canPaste: false}}), fakeContents(), false);

		assert.deepEqual(labels(template), ['Cu&t', '&Copy', '&Paste (disabled)',
			'Paste and &Match Style (disabled)', 'Select &All']);
	});

	test('text selected in the page can be copied', () =>
	{
		const template = getContextMenuTemplate(params({selectionText: 'abc'}), fakeContents(), false);

		assert.deepEqual(labels(template), ['&Copy', 'Select &All']);
	});

	test('a right click on nothing selects all', () =>
	{
		const template = getContextMenuTemplate(params(), fakeContents(), false);

		assert.deepEqual(labels(template), ['Select &All']);
	});

	test('a misspelled word shows the suggestions and Learn Spelling', () =>
	{
		const contents = fakeContents();
		const template = getContextMenuTemplate(params({isEditable: true, selectionText: 'wrod',
			misspelledWord: 'wrod', dictionarySuggestions: ['word', 'ward']}), contents, false);

		assert.deepEqual(labels(template), ['word', 'ward', '-', '&Learn Spelling', '-',
			'Cu&t', '&Copy', '&Paste', 'Paste and &Match Style', 'Select &All']);

		click(template, 'ward');
		click(template, '&Learn Spelling');
		assert.deepEqual(contents.calls, [['replaceMisspelling', 'ward'], ['learn', 'wrod']]);
	});

	test('a misspelled word without suggestions says so', () =>
	{
		const template = getContextMenuTemplate(params({isEditable: true, selectionText: 'qzx',
			misspelledWord: 'qzx'}), fakeContents(), false);

		assert.deepEqual(labels(template).slice(0, 4), ['No Guesses Found (disabled)', '-', '&Learn Spelling', '-']);
	});

	test('a misspelled word outside a field shows no spelling items', () =>
	{
		const template = getContextMenuTemplate(params({selectionText: 'wrod', misspelledWord: 'wrod',
			dictionarySuggestions: ['word']}), fakeContents(), false);

		assert.deepEqual(labels(template), ['&Copy', 'Select &All']);
	});

	test('an image can be saved with a save dialog and copied', () =>
	{
		const contents = fakeContents();
		const template = getContextMenuTemplate(params({mediaType: 'image',
			srcURL: 'data:image/png;base64,iVBORw0KGgo='}), contents, false);

		assert.deepEqual(labels(template), ['Select &All', '-', 'Sa&ve Image As…', 'Cop&y Image']);

		click(template, 'Sa&ve Image As…');
		click(template, 'Cop&y Image');
		assert.deepEqual(contents.calls, [['downloadURL', 'data:image/png;base64,iVBORw0KGgo='],
			['copyImageAt', 10, 20]]);
	});

	test('a canvas can be copied, it has no URL to save', () =>
	{
		const template = getContextMenuTemplate(params({mediaType: 'canvas'}), fakeContents(), false);

		assert.deepEqual(labels(template), ['Select &All', '-', 'Cop&y Image']);
	});

	test('Inspect Element is last when asked for', () =>
	{
		const contents = fakeContents();
		const template = getContextMenuTemplate(params({mediaType: 'image'}), contents, true);

		assert.deepEqual(labels(template), ['Select &All', '-', 'Sa&ve Image As…', 'Cop&y Image',
			'-', 'I&nspect Element']);

		click(template, 'I&nspect Element');
		assert.deepEqual(contents.calls, [['inspectElement', 10, 20], ['focusDevTools']]);
	});

	test('does nothing once the window is closed', () =>
	{
		const contents = fakeContents();
		const template = getContextMenuTemplate(params({isEditable: true, selectionText: 'abc'}), contents, true);
		contents.destroyed = true;

		for (const item of template)
		{
			item.click?.();
		}

		assert.deepEqual(contents.calls, []);
	});

	test('never starts or ends with a separator, nor repeats one', () =>
	{
		for (const isEditable of [true, false])
		for (const selectionText of ['', 'abc'])
		for (const misspelledWord of ['', 'abc'])
		for (const mediaType of ['none', 'image', 'canvas', 'video'])
		for (const showInspect of [true, false])
		{
			const template = getContextMenuTemplate(params({isEditable, selectionText, misspelledWord,
				mediaType}), fakeContents(), showInspect);
			const text = labels(template).join(',');

			assert.ok(template.length > 0, text);
			assert.notEqual(template[0].type, 'separator', text);
			assert.notEqual(template.at(-1).type, 'separator', text);
			assert.ok(!text.includes('-,-'), text);
		}
	});
});

describe('attachContextMenus', () =>
{
	test('shows the menu of each window in that window', () =>
	{
		const app = new EventEmitter();
		const shown = [];
		const Menu = {buildFromTemplate: (template) => ({popup: (options) => shown.push({template, options})})};
		attachContextMenus({app, Menu}, false);

		const contents = fakeContents();
		const win = {webContents: contents};
		app.emit('browser-window-created', {}, win);

		const frame = {};
		contents.emit('context-menu', {}, params({selectionText: 'abc', frame}));

		assert.equal(shown.length, 1);
		assert.deepEqual(labels(shown[0].template), ['&Copy', 'Select &All']);
		assert.equal(shown[0].options.window, win);
		assert.equal(shown[0].options.frame, frame);
		assert.equal(shown[0].options.sourceType, 'mouse');
	});
});
