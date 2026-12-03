import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getNativeForms } from '../main/blessed-paths.js';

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

	test('asks for one path at a time', async () =>
	{
		const fsys = windows();
		await getNativeForms(['O:\\Concepts\\SA.drawio', 'S:\\plan.drawio', 'O:\\gone.drawio',
			'c:\\users\\me\\a.drawio'], fsys.native, fsys.walker);
		assert.equal(fsys.most(), 1);
	});
});
