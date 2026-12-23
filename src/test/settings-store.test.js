// Unit tests for src/main/settings-store.js: config.json in userData read and
// written as electron-store 11 did, so releases before and after share it
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import SettingsStore from '../main/settings-store.js';

let dir;
let file;

beforeEach(() =>
{
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-settings-'));
	file = path.join(dir, 'config.json');
});

afterEach(() =>
{
	fs.rmSync(dir, {recursive: true, force: true});
});

// As electron-store 11 wrote it (conf: JSON.stringify with a tab)
const ELECTRON_STORE_FILE = '{\n' +
	'\t"adaptiveColorsDefaultMigrated": "32.8.8",\n' +
	'\t"lastWinSize": "1200,800,0,0,false,false",\n' +
	'\t"blessedPaths": [\n' +
	'\t\t"/Users/a/b.drawio",\n' +
	'\t\t"C:\\\\Users\\\\a\\\\c é.drawio"\n' +
	'\t],\n' +
	'\t"enableStoreBkp": true,\n' +
	'\t"companyDesktopSettings": {\n' +
	'\t\t"defaults": {},\n' +
	'\t\t"enforced": {\n' +
	'\t\t\t"autoUpdate": false\n' +
	'\t\t}\n' +
	'\t}\n' +
	'}';

describe('SettingsStore', () =>
{
	test('reads a file of electron-store as it is', () =>
	{
		fs.writeFileSync(file, ELECTRON_STORE_FILE);
		const store = new SettingsStore(file);

		assert.equal(store.get('adaptiveColorsDefaultMigrated'), '32.8.8');
		assert.deepEqual(store.get('blessedPaths'), ['/Users/a/b.drawio', 'C:\\Users\\a\\c é.drawio']);
		assert.equal(store.get('enableStoreBkp'), true);
		assert.deepEqual(store.get('companyDesktopSettings'), {defaults: {}, enforced: {autoUpdate: false}});
		assert.equal(store.get('dontCheckUpdates'), undefined);
		assert.equal(store.size, 5);
	});

	test('writes the file as electron-store wrote it', () =>
	{
		fs.writeFileSync(file, ELECTRON_STORE_FILE);
		const store = new SettingsStore(file);

		// Writes what it read, the file comes out the same
		store.set('enableStoreBkp', true);
		assert.equal(fs.readFileSync(file, 'utf8'), ELECTRON_STORE_FILE);

		store.set('dontCheckUpdates', false);
		store.delete('lastWinSize');
		assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(Object.assign(
			JSON.parse(ELECTRON_STORE_FILE), {lastWinSize: undefined, dontCheckUpdates: false}), undefined, '\t'));
	});

	test('starts empty without a file and writes none until a value is set', () =>
	{
		const nested = path.join(dir, 'missing', 'config.json');
		const store = new SettingsStore(nested);

		assert.equal(store.size, 0);
		assert.equal(store.get('lastWinSize'), undefined);
		assert.equal(fs.existsSync(path.join(dir, 'missing')), false);

		store.set('lastWinSize', '800,600,0,0,false,false');
		assert.equal(fs.readFileSync(nested, 'utf8'), '{\n\t"lastWinSize": "800,600,0,0,false,false"\n}');
	});

	test('refuses a file that is not JSON and leaves it as it is', () =>
	{
		fs.writeFileSync(file, '{"lastWinSize": "1,');

		assert.throws(() => new SettingsStore(file), SyntaxError);
		assert.equal(fs.readFileSync(file, 'utf8'), '{"lastWinSize": "1,');
	});

	test('takes JSON that is not an object as no settings', () =>
	{
		for (const text of ['null', '[1, 2]', '"text"', '5'])
		{
			fs.writeFileSync(file, text);
			assert.equal(new SettingsStore(file).size, 0, text);
		}
	});

	test('sees what another process wrote', () =>
	{
		const gui = new SettingsStore(file);
		const cli = new SettingsStore(file);

		gui.set('enableSpellCheck', true);
		cli.set('lastUpdateCheck', 1766300000000);

		assert.equal(gui.get('lastUpdateCheck'), 1766300000000);
		assert.equal(cli.get('enableSpellCheck'), true);
	});

	test('gives copies, a changed value is not stored until set', () =>
	{
		const store = new SettingsStore(file);
		store.set('blessedPaths', ['/a.drawio']);

		store.get('blessedPaths').push('/b.drawio');
		assert.deepEqual(store.get('blessedPaths'), ['/a.drawio']);
	});

	test('refuses values that are not JSON and keys with a dot', () =>
	{
		const store = new SettingsStore(file);

		assert.throws(() => store.set('a', undefined), TypeError);
		assert.throws(() => store.set('a', () => {}), TypeError);
		assert.throws(() => store.set('a', Symbol('a')), TypeError);
		assert.throws(() => store.set('a.b', 1), TypeError);
		assert.throws(() => store.get('a.b'), TypeError);
		assert.throws(() => store.delete(''), TypeError);
		assert.equal(fs.existsSync(file), false);
	});

	test('keeps a key named __proto__ as a key', () =>
	{
		fs.writeFileSync(file, '{"__proto__": {"polluted": true}}');
		const store = new SettingsStore(file);

		assert.deepEqual(store.get('__proto__'), {polluted: true});
		assert.equal(store.get('polluted'), undefined);
		assert.equal({}.polluted, undefined);
	});

	test('leaves no temporary file behind', () =>
	{
		const store = new SettingsStore(file);

		for (let i = 0; i < 20; i++)
		{
			store.set('n' + i, i);
		}

		store.delete('n0');
		assert.deepEqual(fs.readdirSync(dir), ['config.json']);
	});

	test('removes its temporary file when the rename fails', (t) =>
	{
		const store = new SettingsStore(file);
		store.set('a', 1);
		t.mock.method(fs, 'renameSync', () =>
		{
			throw Object.assign(new Error('EIO: i/o error, rename'), {code: 'EIO'});
		});

		assert.throws(() => store.set('a', 2), {code: 'EIO'});
		assert.deepEqual(fs.readdirSync(dir), ['config.json']);
		assert.equal(store.get('a'), 1);
	});

	test('tries again while Windows holds the file', (t) =>
	{
		const store = new SettingsStore(file);
		const rename = fs.renameSync;
		let calls = 0;
		t.mock.method(fs, 'renameSync', (from, to) =>
		{
			if (++calls < 3)
			{
				throw Object.assign(new Error('EPERM: operation not permitted, rename'), {code: 'EPERM'});
			}

			rename(from, to);
		});

		store.set('a', 1);
		assert.equal(calls, 3);
		assert.equal(store.get('a'), 1);
		assert.deepEqual(fs.readdirSync(dir), ['config.json']);
	});

	test('writes through a link to the file it names', {skip: process.platform === 'win32'}, () =>
	{
		const real = path.join(dir, 'dotfiles', 'drawio.json');
		fs.mkdirSync(path.dirname(real));
		fs.writeFileSync(real, '{}');
		fs.symlinkSync(real, file);

		new SettingsStore(file).set('enableStoreBkp', false);

		assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
		assert.equal(fs.readFileSync(real, 'utf8'), '{\n\t"enableStoreBkp": false\n}');
		assert.deepEqual(fs.readdirSync(path.dirname(real)), ['drawio.json']);
	});

	test('writes in place in a snap', () =>
	{
		const snap = process.env.SNAP;
		process.env.SNAP = '/snap/drawio/current';

		try
		{
			const store = new SettingsStore(file);
			store.set('enableStoreBkp', true);
			const inode = fs.statSync(file).ino;

			store.set('enableStoreBkp', false);
			assert.equal(fs.statSync(file).ino, inode);
			assert.equal(store.get('enableStoreBkp'), false);
		}
		finally
		{
			if (snap === undefined)
			{
				delete process.env.SNAP;
			}
			else
			{
				process.env.SNAP = snap;
			}
		}
	});

	test('replaces the file without writing into it', {skip: process.platform === 'win32'}, () =>
	{
		const store = new SettingsStore(file);
		store.set('enableStoreBkp', true);
		const inode = fs.statSync(file).ino;

		store.set('enableStoreBkp', false);
		assert.notEqual(fs.statSync(file).ino, inode);
	});
});
