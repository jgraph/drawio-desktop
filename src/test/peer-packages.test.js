// The build workflows install with `npm ci --omit=peer`, which leaves out every package
// that the lock reaches through peer dependencies only. Checks that these are dev-only
// (so app.asar loses nothing) and all belong to electron-builder's Squirrel.Windows
// target, which no builder config builds (doc/agent/packaging.md, Build Dependencies)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

// Packages whose whole subtree the build may leave out
const omittedRoots = ['electron-builder-squirrel-windows'];

// The lock entry a dependency of the entry at from resolves to, by Node's lookup
// through the node_modules folders above it
function resolveEntry(packages, from, name)
{
	let base = from;

	while (true)
	{
		const candidate = (base ? base + '/' : '') + 'node_modules/' + name;

		if (packages[candidate] != null)
		{
			return candidate;
		}
		else if (!base)
		{
			return null;
		}

		const i = base.lastIndexOf('/node_modules/');
		base = (i < 0) ? '' : base.substring(0, i);
	}
}

function subtree(packages, start)
{
	const seen = new Set();
	const queue = [start];

	while (queue.length > 0)
	{
		const key = queue.pop();

		if (key == null || seen.has(key))
		{
			continue;
		}

		seen.add(key);
		const entry = packages[key];

		for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'])
		{
			for (const name of Object.keys(entry[field] || {}))
			{
				queue.push(resolveEntry(packages, key, name));
			}
		}
	}

	return seen;
}

function peerOnlyProblems(packages, roots)
{
	const allowed = new Set();

	for (const name of roots)
	{
		const key = 'node_modules/' + name;

		if (packages[key] != null)
		{
			for (const k of subtree(packages, key))
			{
				allowed.add(k);
			}
		}
	}

	const peers = Object.keys(packages).filter(key => key !== '' && packages[key].peer);

	return {
		notDev: peers.filter(key => !packages[key].dev),
		outside: peers.filter(key => !allowed.has(key))
	};
}

describe('packages left out by npm ci --omit=peer', () =>
{
	test('none of them ships in the app', () =>
	{
		const {notDev} = peerOnlyProblems(lock.packages, omittedRoots);

		assert.deepEqual(notDev, [], 'npm ci --omit=peer in the build workflows would leave these ' +
			'peer-only production packages out of app.asar: add them to the dependencies in package.json');
	});

	test('all of them belong to the Squirrel.Windows target', () =>
	{
		const {outside} = peerOnlyProblems(lock.packages, omittedRoots);

		assert.deepEqual(outside, [], 'npm ci --omit=peer in the build workflows would leave these ' +
			'out: check that no target we build loads them (doc/agent/packaging.md, Build Dependencies), ' +
			'then add their root to omittedRoots');
	});

	test('a production package that only a peer dependency reaches is found', () =>
	{
		// @cantoo/pdf-lib has html-entities as a peer, which only node-html-better-parser keeps in the tree
		const packages = {
			'': {dependencies: {'@cantoo/pdf-lib': '^2'}, devDependencies: {'electron-builder': '^26'}},
			'node_modules/@cantoo/pdf-lib': {dependencies: {'node-html-better-parser': '>=1.5.9'}, peerDependencies: {'html-entities': '>=2.3.2'}},
			'node_modules/node-html-better-parser': {},
			'node_modules/html-entities': {peer: true},
			'node_modules/electron-builder': {dev: true, dependencies: {'app-builder-lib': '26'}},
			'node_modules/app-builder-lib': {dev: true, peerDependencies: {'electron-builder-squirrel-windows': '26'}},
			'node_modules/electron-builder-squirrel-windows': {dev: true, peer: true, dependencies: {'electron-winstaller': '5'}},
			'node_modules/electron-winstaller': {dev: true, peer: true, dependencies: {'fs-extra': '^7'}},
			'node_modules/electron-winstaller/node_modules/fs-extra': {dev: true, peer: true},
			'node_modules/fs-extra': {dev: true}
		};

		assert.deepEqual(peerOnlyProblems(packages, omittedRoots), {
			notDev: ['node_modules/html-entities'],
			outside: ['node_modules/html-entities']
		});
	});

	test('a dev package outside the Squirrel.Windows target is found, nested copies resolved', () =>
	{
		const packages = {
			'': {devDependencies: {'app-builder-lib': '26'}},
			'node_modules/app-builder-lib': {dev: true, peerDependencies: {'electron-builder-squirrel-windows': '26', 'new-peer': '1'}},
			'node_modules/electron-builder-squirrel-windows': {dev: true, peer: true, dependencies: {'@scope/a': '1'}},
			'node_modules/@scope/a': {dev: true, peer: true, dependencies: {'b': '2'}},
			'node_modules/@scope/a/node_modules/b': {dev: true, peer: true},
			'node_modules/b': {dev: true, peer: true},
			'node_modules/new-peer': {dev: true, peer: true}
		};

		assert.deepEqual(peerOnlyProblems(packages, omittedRoots), {
			notDev: [],
			outside: ['node_modules/b', 'node_modules/new-peer']
		});
	});
});
