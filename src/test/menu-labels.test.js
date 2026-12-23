// Unit tests for the labels of the desktop app's own items in the macOS menu
// bar — src/main/menu-labels.js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getMenuLabels, getMenuLanguage, menuLanguages } from '../main/menu-labels.js';

describe('getMenuLanguage', () =>
{
	test('takes the languages of the editor', () =>
	{
		for (const language of ['en', 'fr', 'de', 'no', 'pt', 'pt-br', 'zh', 'zh-tw'])
		{
			assert.equal(getMenuLanguage(language), language);
		}
	});

	test('takes the locales of Electron', () =>
	{
		for (const [locale, language] of [['fr', 'fr'], ['fr-CA', 'fr'], ['en-GB', 'en'],
			['es-419', 'es'], ['nb', 'no'], ['pt-BR', 'pt-br'], ['pt-PT', 'pt'],
			['zh-CN', 'zh'], ['zh-TW', 'zh-tw']])
		{
			assert.equal(getMenuLanguage(locale), language, locale);
		}
	});

	test('is English for languages without labels and what is no language', () =>
	{
		for (const locale of ['bg', 'i18n', '', '-', 'constructor', '__proto__', 'toString', null,
			undefined, 1, {}, ['fr']])
		{
			assert.equal(getMenuLanguage(locale), 'en');
		}
	});
});

describe('getMenuLabels', () =>
{
	const english = getMenuLabels('en');

	test('has every label in every language', () =>
	{
		assert.equal(menuLanguages.length, 31);

		for (const language of menuLanguages)
		{
			const labels = getMenuLabels(language);
			assert.deepEqual(Object.keys(labels), Object.keys(english), language);

			for (const [key, label] of Object.entries(labels))
			{
				const name = language + '.' + key;
				assert.equal(typeof label, 'string', name);
				assert.match(label, /^\S(.*\S)?$/, name);
				// A mnemonic for Electron
				assert.doesNotMatch(label, /&/, name);
				// Marks for the direction of a text, which nobody would see here
				assert.doesNotMatch(label, /[\u200b-\u200f\u202a-\u202e]/, name);
			}
		}
	});

	// Few words are the same as in English (Zoom, Services in French)
	test('is translated in every language', () =>
	{
		for (const language of menuLanguages.filter(language => language !== 'en'))
		{
			const labels = getMenuLabels(language);
			const same = Object.keys(labels).filter(key => labels[key] === english[key]);
			assert.ok(same.length <= 4, language + ': ' + same.join());

			for (const key of ['about', 'checkForUpdates', 'restartToUpdate', 'autoUpdate',
				'updateInterval', 'settings', 'hide', 'quit', 'interfaceSize', 'fullScreen', 'front'])
			{
				assert.notEqual(labels[key], english[key], language + '.' + key);
			}
		}
	});

	test('has the name of the app and the dots of items that ask', () =>
	{
		for (const language of menuLanguages)
		{
			const labels = getMenuLabels(language);

			for (const key of ['about', 'hide', 'quit'])
			{
				assert.match(labels[key], /draw\.io/, language + '.' + key);
			}

			for (const key of ['checkForUpdates', 'updateInterval', 'settings'])
			{
				assert.match(labels[key], /[…⋯]$/, language + '.' + key);
			}
		}
	});

	test('has no two items of a menu with the same label', () =>
	{
		for (const language of menuLanguages)
		{
			const labels = getMenuLabels(language);

			for (const keys of [['about', 'checkForUpdates', 'restartToUpdate', 'autoUpdate',
				'updateInterval', 'settings', 'services', 'hide', 'hideOthers', 'showAll', 'quit'],
				['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll'],
				['actualSize', 'zoomIn', 'zoomOut'], ['minimize', 'zoom', 'interfaceSize', 'front']])
			{
				assert.equal(new Set(keys.map(key => labels[key])).size, keys.length, language);
			}
		}
	});

	test('is what Electron shows for its roles in English', () =>
	{
		assert.deepEqual(['about', 'services', 'hide', 'hideOthers', 'showAll', 'quit', 'close', 'undo',
			'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll', 'window', 'zoom',
			'front'].map(key => english[key]), ['About draw.io', 'Services', 'Hide draw.io',
			'Hide Others', 'Show All', 'Quit draw.io', 'Close Window', 'Undo', 'Redo', 'Cut', 'Copy',
			'Paste', 'Paste and Match Style', 'Select All', 'Window', 'Zoom', 'Bring All to Front']);
	});

	test('has the words of macOS', () =>
	{
		const french = getMenuLabels('fr');
		assert.equal(french.window, 'Fenêtre');
		assert.equal(french.front, 'Tout ramener au premier plan');
		assert.equal(french.settings, 'Réglages…');
		assert.equal(getMenuLabels('de').hideOthers, 'Andere ausblenden');
		assert.equal(getMenuLabels('pt-BR').quit, 'Encerrar draw.io');
	});
});
