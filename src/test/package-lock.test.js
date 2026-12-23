// Tests of package-lock.json, which the release workflow installs as committed with npm ci
// and which Flathub vendors from the release tag for its offline build. Every package
// entry needs its registry URL (resolved) and its hash (integrity): flatpak-node-generator
// makes a source only of an entry with resolved, and npm ci --offline then misses the
// others in its cache (jgraph/drawio-desktop#2301). npm writes entries without them when it
// takes them from an existing node_modules, such as one another package manager installed,
// and a later npm install does not add them back
// Run with: npm test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REGISTRY = 'https://registry.npmjs.org/';

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));

// The entries of the lock that an offline build cannot fetch, as "<path>: <problem>". The
// root project, links and the local folders they point to (any path outside node_modules)
// are in the source tree, and a bundled dependency comes in the tarball of the package that
// bundles it
function incompleteEntries(lock)
{
	const result = [];

	for (const [key, entry] of Object.entries(lock.packages ?? {}))
	{
		if (!/(^|\/)node_modules\//.test(key) || entry.link || entry.inBundle)
		{
			continue;
		}

		if (typeof entry.resolved != 'string')
		{
			result.push(key + ': no resolved');
		}
		else if (!entry.resolved.startsWith(REGISTRY))
		{
			result.push(key + ': resolved from ' + entry.resolved + ', not ' + REGISTRY);
		}

		if (typeof entry.integrity != 'string' || !/^sha\d+-\S+/.test(entry.integrity))
		{
			result.push(key + ': no integrity');
		}
	}

	return result;
}

describe('package-lock.json', () =>
{
	const lock = readJson('package-lock.json');
	const pkg = readJson('package.json');

	test('has the packages map of lockfile version 2 or later', () =>
	{
		assert.ok(lock.lockfileVersion >= 2, 'lockfileVersion ' + lock.lockfileVersion);
		assert.equal(typeof lock.packages?.[''], 'object');
	});

	test('every package has its registry URL and integrity hash', () =>
	{
		assert.deepEqual(incompleteEntries(lock), [], 'Remove these entries from package-lock.json ' +
			'and run npm install --package-lock-only, which resolves them again with both fields');
	});

	test('has the dependencies of package.json, which npm ci requires', () =>
	{
		assert.deepEqual(lock.packages[''].dependencies ?? {}, pkg.dependencies ?? {});
		assert.deepEqual(lock.packages[''].devDependencies ?? {}, pkg.devDependencies ?? {});
	});
});

describe('incompleteEntries', () =>
{
	const entry = (name, version) => ({
		version,
		resolved: REGISTRY + name + '/-/' + name + '-' + version + '.tgz',
		integrity: 'sha512-' + Buffer.from(name + version).toString('base64')
	});

	const lockOf = (packages) => ({lockfileVersion: 3, packages: {'': {name: 'app', version: '1.0.0'}, ...packages}});

	test('accepts entries with both fields', () =>
	{
		assert.deepEqual(incompleteEntries(lockOf({
			'node_modules/a': entry('a', '1.0.0'),
			'node_modules/a/node_modules/b': entry('b', '2.0.0')
		})), []);
	});

	test('finds an entry without integrity', () =>
	{
		const {integrity, ...noIntegrity} = entry('a', '1.0.0');
		assert.deepEqual(incompleteEntries(lockOf({'node_modules/a': noIntegrity})), ['node_modules/a: no integrity']);
	});

	test('finds an entry without resolved, as #2301 had', () =>
	{
		assert.deepEqual(incompleteEntries(lockOf({
			'node_modules/b': entry('b', '2.0.0'),
			'node_modules/yauzl': {version: '2.10.0', dev: true}
		})), ['node_modules/yauzl: no resolved', 'node_modules/yauzl: no integrity']);
	});

	test('finds an entry resolved from another registry', () =>
	{
		const mirrored = {...entry('a', '1.0.0'), resolved: 'https://npm.example.com/a/-/a-1.0.0.tgz'};
		assert.deepEqual(incompleteEntries(lockOf({'node_modules/a': mirrored})),
			['node_modules/a: resolved from https://npm.example.com/a/-/a-1.0.0.tgz, not ' + REGISTRY]);
	});

	test('skips the root project, links, local folders and bundled dependencies', () =>
	{
		assert.deepEqual(incompleteEntries(lockOf({
			'node_modules/local': {resolved: 'packages/local', link: true},
			'packages/local': {version: '0.1.0'},
			'node_modules/c': entry('c', '3.0.0'),
			'node_modules/c/node_modules/d': {version: '4.0.0', inBundle: true}
		})), []);
	});

	test('checks the dependencies of a local folder', () =>
	{
		assert.deepEqual(incompleteEntries(lockOf({
			'packages/local': {version: '0.1.0'},
			'packages/local/node_modules/e': {version: '5.0.0'}
		})), ['packages/local/node_modules/e: no resolved', 'packages/local/node_modules/e: no integrity']);
	});
});
