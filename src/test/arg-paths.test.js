// Unit tests for command-line file paths made absolute against the working
// directory of the process that got them — exercises src/main/arg-paths.js and
// its use in electron.js [jgraph/drawio-desktop#2623]
// Run with: npm test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveArgPaths, getSecondInstanceFile } from '../main/arg-paths.js';

const posix = path.posix;
const win32 = path.win32;

describe('resolveArgPaths', () =>
{
	test('relative names become absolute against the given directory', () =>
	{
		assert.deepEqual(resolveArgPaths(['a.drawio', 'sub/b.drawio', '../c.drawio'], '/tmp/a', posix),
			['/tmp/a/a.drawio', '/tmp/a/sub/b.drawio', '/tmp/c.drawio']);
	});

	test('absolute paths stay as they are', () =>
	{
		assert.deepEqual(resolveArgPaths(['/tmp/b/b.drawio'], '/tmp/a', posix), ['/tmp/b/b.drawio']);
	});

	test('the default directory is that of this process', () =>
	{
		assert.deepEqual(resolveArgPaths(['a.drawio']), [path.join(process.cwd(), 'a.drawio')]);
	});

	test('Windows names, drive paths and shares', () =>
	{
		assert.deepEqual(resolveArgPaths(['a.drawio', 'D:\\x\\b.drawio', '\\\\srv\\share\\c.drawio'], 'C:\\work', win32),
			['C:\\work\\a.drawio', 'D:\\x\\b.drawio', '\\\\srv\\share\\c.drawio']);
	});

	test('values that are no path are dropped, no list stays no list', () =>
	{
		assert.deepEqual(resolveArgPaths(['', null, 5, 'a.drawio'], '/tmp/a', posix), ['/tmp/a/a.drawio']);
		assert.equal(resolveArgPaths(null, '/tmp/a', posix), null);
		assert.equal(resolveArgPaths(undefined, '/tmp/a', posix), undefined);
	});
});

describe('getSecondInstanceFile', () =>
{
	test('takes the file the second instance resolved itself', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio', '--original-process-start-time=1'], '/tmp/b',
			{files: ['/tmp/b/b.drawio']}, posix), '/tmp/b/b.drawio');
	});

	test('takes the last of several files, as before', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio'], '/tmp/b',
			{files: ['/tmp/b/a.drawio', '/tmp/b/b.drawio']}, posix), '/tmp/b/b.drawio');
	});

	test('no file given means none, whatever the command line ends with', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio', '/usr/bin/drawio'], '/tmp/b', {files: []}, posix), null);
	});

	test('files that are not absolute paths are not taken', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio'], '/tmp/b', {files: ['b.drawio', 7, null]}, posix), null);
	});

	test('without the files, the last token is resolved against the second instance\'s directory', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio'], '/tmp/b', null, posix), '/tmp/b/b.drawio');
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio'], '/tmp/b', {}, posix), '/tmp/b/b.drawio');
		assert.equal(getSecondInstanceFile(['drawio', '/tmp/c/c.drawio'], '/tmp/b', undefined, posix), '/tmp/c/c.drawio');
		assert.equal(getSecondInstanceFile(['drawio.exe', 'b.drawio'], 'D:\\b', null, win32), 'D:\\b\\b.drawio');
	});

	test('never resolves against the directory of this process', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio'], undefined, null, posix), null);
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio'], '', null, posix), null);
		assert.equal(getSecondInstanceFile(['drawio', 'b.drawio'], 'rel', null, posix), null);
	});

	test('a switch or nothing at the end is no file', () =>
	{
		assert.equal(getSecondInstanceFile(['drawio', '--enable-logging'], '/tmp/b', null, posix), null);
		assert.equal(getSecondInstanceFile([], '/tmp/b', null, posix), null);
		assert.equal(getSecondInstanceFile(null, '/tmp/b', null, posix), null);
	});
});

// The main process cannot be loaded without Electron, so its use of the two
// functions is checked in its source
describe('electron.js', () =>
{
	const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),
		'..', 'main', 'electron.js'), 'utf8');

	test('resolves the command-line paths before it asks for the single instance lock and passes them with it', () =>
	{
		const resolved = source.indexOf('parsedArgs = resolveArgPaths(parsedArgs)');
		const lock = source.indexOf('app.requestSingleInstanceLock({files: parsedArgs})');

		assert.notEqual(resolved, -1);
		assert.ok(lock > resolved);
	});

	test('the second instance\'s file comes from its own working directory', () =>
	{
		assert.match(source, /app\.on\('second-instance', \(event, commandLine, workingDirectory, additionalData\) =>/);
		assert.match(source, /getSecondInstanceFile\(commandLine, workingDirectory, additionalData\)/);
		assert.doesNotMatch(source, /commandLine\.pop\(\)/);
	});
});
