import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getNativeForms, onceForEachPath, moveToNewest, getNewestPaths } from '../main/blessed-paths.js';

// A file system with a mapped drive O: (\\server\share), a subst drive S:
// (C:\work), a link and the case on disk. native is the OS realpath, walker
// the JS walker of 31.5.2 and older, which keeps drive letters and case
function windows()
{
	const files = new Map([
		['O:\\Concepts\\SA.drawio', {native: '\\\\server\\share\\Concepts\\SA.drawio'}],
		['S:\\plan.drawio', {native: 'C:\\work\\plan.drawio'}],
		['c:\\users\\me\\a.drawio', {native: 'C:\\Users\\me\\a.drawio'}],
		['C:\\Users\\me\\b.drawio', {native: 'C:\\Users\\me\\b.drawio'}],
		['C:\\Users\\me\\link.drawio', {native: 'C:\\Users\\me\\Secret\\keys.txt', walker: 'C:\\Users\\me\\Secret\\keys.txt'}],
		['O:\\Concepts\\swapped.drawio', {native: 'C:\\Users\\me\\Secret\\keys.txt', walker: 'C:\\Users\\me\\Secret\\keys.txt'}]
	]);
	let running = 0;
	let most = 0;
	const lookup = (key) => async (p) =>
	{
		running++;
		most = Math.max(most, running);
		await new Promise(resolve => setTimeout(resolve, 1));
		running--;
		const file = files.get(p);

		if (file == null)
		{
			throw Object.assign(new Error('ENOENT: ' + p), {code: 'ENOENT'});
		}

		return file[key] ?? p;
	};

	return {native: lookup('native'), walker: lookup('walker'), most: () => most};
}

// Answers each call with the next step, in this order, so a test can change
// the file system between two calls as a local user can. A step is the kind of
// call expected and its answer
function scripted(steps)
{
	const calls = [];
	const next = (kind) => async (p) =>
	{
		calls.push(kind);
		const step = steps.shift();
		assert.ok(step != null, 'unexpected ' + kind + ' call for ' + p);
		assert.equal(kind, step[0]);

		return step[1];
	};

	return {native: next('native'), walker: next('walker'), calls: calls,
		left: () => steps.length};
}

describe('getNativeForms', () =>
{
	test('converts mapped and subst drive letters and the case as given', async () =>
	{
		const fsys = windows();
		assert.deepEqual((await getNativeForms(['O:\\Concepts\\SA.drawio', 'S:\\plan.drawio',
			'c:\\users\\me\\a.drawio'], fsys.native, fsys.walker)).forms, [
			['O:\\Concepts\\SA.drawio', '\\\\server\\share\\Concepts\\SA.drawio'],
			['S:\\plan.drawio', 'C:\\work\\plan.drawio'],
			['c:\\users\\me\\a.drawio', 'C:\\Users\\me\\a.drawio']]);
	});

	test('leaves native forms, links, missing paths and anything else alone', async () =>
	{
		const fsys = windows();
		assert.deepEqual((await getNativeForms(['C:\\Users\\me\\b.drawio', 'C:\\Users\\me\\link.drawio',
			'O:\\Concepts\\swapped.drawio', 'O:\\gone.drawio', null, '', 42, 'O:\\Concepts\\SA.drawio'],
			fsys.native, fsys.walker)).forms, [['O:\\Concepts\\SA.drawio', '\\\\server\\share\\Concepts\\SA.drawio']]);
	});

	test('counts the paths it could not check', async () =>
	{
		const fsys = windows();
		const {forms, failed} = await getNativeForms(['O:\\Concepts\\SA.drawio', 'O:\\gone.drawio',
			'C:\\Users\\me\\b.drawio', null], fsys.native, fsys.walker);
		assert.equal(forms.length, 1);
		assert.equal(failed, 1);
	});

	test('a link in a folder for the native call only is not authorised', async () =>
	{
		// O:\\Concepts is a link to C:\\Users\\me\\Secret for the native call
		// and a real folder again for the walker. Converted before
		const fsys = scripted([
			['native', 'C:\\Users\\me\\Secret\\SA.drawio'],
			['walker', 'O:\\Concepts\\SA.drawio'],
			['native', '\\\\server\\share\\Concepts\\SA.drawio']]);
		const {forms, failed} = await getNativeForms(['O:\\Concepts\\SA.drawio'], fsys.native, fsys.walker);
		assert.deepEqual(forms, []);
		assert.equal(failed, 0);
		assert.equal(fsys.left(), 0);
	});

	test('a link that comes back after the first walker call is not authorised', async () =>
	{
		const fsys = scripted([
			['native', 'C:\\Users\\me\\Secret\\SA.drawio'],
			['walker', 'O:\\Concepts\\SA.drawio'],
			['native', 'C:\\Users\\me\\Secret\\SA.drawio'],
			['walker', 'C:\\Users\\me\\Secret\\SA.drawio']]);
		assert.deepEqual((await getNativeForms(['O:\\Concepts\\SA.drawio'], fsys.native, fsys.walker)).forms, []);
		assert.equal(fsys.left(), 0);
	});

	test('a link that is there for the first walker call only is not authorised', async () =>
	{
		const fsys = scripted([
			['native', '\\\\server\\share\\Concepts\\SA.drawio'],
			['walker', 'C:\\Users\\me\\Secret\\SA.drawio']]);
		assert.deepEqual((await getNativeForms(['O:\\Concepts\\SA.drawio'], fsys.native, fsys.walker)).forms, []);
		assert.equal(fsys.left(), 0);
	});

	test('a path is converted if the walker finds no link before and after a second native call', async () =>
	{
		const fsys = scripted([
			['native', '\\\\server\\share\\Concepts\\SA.drawio'],
			['walker', 'O:\\Concepts\\SA.drawio'],
			['native', '\\\\server\\share\\Concepts\\SA.drawio'],
			['walker', 'O:\\Concepts\\SA.drawio'],
			['native', 'C:\\Users\\me\\b.drawio']]);
		assert.deepEqual((await getNativeForms(['O:\\Concepts\\SA.drawio', 'C:\\Users\\me\\b.drawio'],
			fsys.native, fsys.walker)).forms, [['O:\\Concepts\\SA.drawio', '\\\\server\\share\\Concepts\\SA.drawio']]);
		// A path in its native form needs only the first call
		assert.deepEqual(fsys.calls, ['native', 'walker', 'native', 'walker', 'native']);
	});

	test('asks for one path at a time', async () =>
	{
		const fsys = windows();
		await getNativeForms(['O:\\Concepts\\SA.drawio', 'S:\\plan.drawio', 'O:\\gone.drawio',
			'c:\\users\\me\\a.drawio'], fsys.native, fsys.walker);
		assert.equal(fsys.most(), 1);
	});
});

describe('onceForEachPath', () =>
{
	test('checks a path once per session whatever the result', async () =>
	{
		// A remembered file deleted since fails at every check, which kept
		// the start-up conversion from finishing and let the renderer have
		// any path checked again and again
		const asked = [];
		const convert = onceForEachPath(async (p) =>
		{
			asked.push(p);

			return p != 'O:\\gone.drawio';
		});

		for (let i = 0; i < 3; i++)
		{
			assert.equal(await convert('O:\\gone.drawio'), false);
			assert.equal(await convert('O:\\Concepts\\SA.drawio'), true);
		}

		assert.deepEqual(asked, ['O:\\gone.drawio', 'O:\\Concepts\\SA.drawio']);
	});

	test('checks at the same time wait for the same conversion', async () =>
	{
		let calls = 0;
		let finish;
		const convert = onceForEachPath(() =>
		{
			calls++;

			return new Promise(resolve => finish = resolve);
		});
		const first = convert('S:\\plan.drawio');
		const second = convert('S:\\plan.drawio');
		finish(true);
		assert.deepEqual(await Promise.all([first, second]), [true, true]);
		assert.equal(calls, 1);
	});
});

describe('moveToNewest', () =>
{
	test('moves a path older than the newest keep to the newest end', () =>
	{
		const paths = new Set(['/lib.xml', '/a.drawio', '/b.drawio', '/c.drawio']);
		assert.equal(moveToNewest(paths, '/lib.xml', 2), true);
		assert.deepEqual(Array.from(paths), ['/a.drawio', '/b.drawio', '/c.drawio', '/lib.xml']);
	});

	test('leaves a path among the newest keep where it is', () =>
	{
		const paths = new Set(['/a.drawio', '/b.drawio', '/lib.xml', '/c.drawio']);
		assert.equal(moveToNewest(paths, '/lib.xml', 2), false);
		assert.equal(moveToNewest(paths, '/c.drawio', 2), false);
		assert.deepEqual(Array.from(paths), ['/a.drawio', '/b.drawio', '/lib.xml', '/c.drawio']);
	});

	test('adds no path that is not there', () =>
	{
		const paths = new Set(['/a.drawio', '/b.drawio']);
		assert.equal(moveToNewest(paths, '/secret.txt', 1), false);
		assert.deepEqual(Array.from(paths), ['/a.drawio', '/b.drawio']);
	});
});

describe('getNewestPaths', () =>
{
	test('keeps the newest max', () =>
	{
		assert.deepEqual(getNewestPaths(new Set(['/a', '/b', '/c']), 2), ['/b', '/c']);
		assert.deepEqual(getNewestPaths(new Set(['/a', '/b']), 2), ['/a', '/b']);
	});

	// A library opened once and restored at every start, then 500 other files
	// opened: it was dropped from the store and refused at the next start. Here
	// each other file takes two entries, as on a mapped drive
	test('keeps a path in use however many paths come after it', () =>
	{
		const max = 1000;
		let stored = ['/lib.xml'];

		for (let start = 0; start < 10; start++)
		{
			const paths = new Set(stored);
			moveToNewest(paths, '/lib.xml', 200);

			for (let i = 0; i < 400; i++)
			{
				paths.add('Z:\\f' + start + '-' + i + '.drawio');
				paths.add('\\\\server\\share\\f' + start + '-' + i + '.drawio');
			}

			stored = getNewestPaths(paths, max);
			assert.ok(stored.includes('/lib.xml'), 'dropped at start ' + start);
		}
	});

	test('drops a path that is not used once max paths come after it', () =>
	{
		const paths = new Set(['/lib.xml']);

		for (let i = 0; i < 1000; i++)
		{
			paths.add('/f' + i + '.drawio');
		}

		assert.ok(getNewestPaths(new Set(Array.from(paths).slice(0, 1000)), 1000).includes('/lib.xml'));
		assert.ok(!getNewestPaths(paths, 1000).includes('/lib.xml'));
	});
});
