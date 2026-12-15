// Unit tests for the read grant of command-line paths that do not exist —
// exercises src/main/missing-arg-paths.js against a scratch folder
// [jgraph/drawio#5867]
// Run with: npm test
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMissingArgPaths } from '../main/missing-arg-paths.js';

let tmp, canLink;

// The path that canonicalisePath in electron.js checks: the native realpath,
// for a missing file that of its folder with its name, or the resolved path
// where the folder has none. A dangling link is refused (null)
async function canonical(p)
{
	const resolved = path.resolve(p);

	try
	{
		return await fs.promises.realpath(resolved);
	}
	catch (e)
	{
		try
		{
			if (fs.lstatSync(resolved).isSymbolicLink()) return null;
		}
		catch (statError) {}

		try
		{
			return path.join(await fs.promises.realpath(path.dirname(resolved)), path.basename(resolved));
		}
		catch (e2)
		{
			return resolved;
		}
	}
}

before(() =>
{
	// No realpath: on macOS the temp folder sits below the /var -> /private/var
	// link, so the resolved path and the native form differ
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-missing-arg-'));
	fs.writeFileSync(path.join(tmp, 'secret.txt'), 'private');

	// Creating symbolic links on Windows needs Developer Mode or admin rights
	try
	{
		fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(tmp, 'probe'), 'file');
		fs.unlinkSync(path.join(tmp, 'probe'));
		canLink = true;
	}
	catch (e)
	{
		canLink = false;
	}
});

after(() =>
{
	fs.rmSync(tmp, {recursive: true, force: true});
});

describe('createMissingArgPaths', () =>
{
	test('a missing file is readable and is not created', async () =>
	{
		const grants = createMissingArgPaths();
		const p = path.join(tmp, 'x');
		grants.add(p);

		assert.equal(grants.has(await canonical(p)), true);
		assert.equal(grants.has(path.resolve(p)), true);
		assert.equal(fs.existsSync(p), false);
	});

	test('a relative path resolves against the working folder', async () =>
	{
		const cwd = process.cwd();
		const grants = createMissingArgPaths();

		try
		{
			process.chdir(tmp);
			grants.add('x');
		}
		finally
		{
			process.chdir(cwd);
		}

		assert.equal(grants.has(await canonical(path.join(tmp, 'x'))), true);
		assert.equal(grants.has(await canonical(path.join(cwd, 'x'))), false);
	});

	test('a missing folder falls back to the resolved path', async () =>
	{
		const grants = createMissingArgPaths();
		const p = path.join(tmp, 'no', 'such', 'plan.drawio');
		grants.add(p);

		assert.equal(await canonical(p), path.resolve(p));
		assert.equal(grants.has(await canonical(p)), true);
	});

	test('a folder without a realpath falls back to the resolved path', async () =>
	{
		const grants = createMissingArgPaths(() =>
		{
			throw new Error('ENOSYS');
		});
		const p = path.join(tmp, 'plan.drawio');
		grants.add(p);

		assert.equal(grants.has(path.resolve(p)), true);
	});

	test('only the named path is covered', async () =>
	{
		const grants = createMissingArgPaths();
		grants.add(path.join(tmp, 'x'));

		for (const other of ['secret.txt', 'y', 'x.drawio', '.$x.dtmp', '.$x.bkp', path.join('x', 'child')])
		{
			assert.equal(grants.has(await canonical(path.join(tmp, other))), false, other);
		}

		assert.equal(grants.has(await canonical(tmp)), false);
		assert.equal(grants.has(path.dirname(await canonical(path.join(tmp, 'x')))), false);
	});

	test('a file that appears at the path later is readable', async () =>
	{
		const grants = createMissingArgPaths();
		const p = path.join(tmp, 'later.drawio');
		grants.add(p);
		fs.writeFileSync(p, '<mxfile/>');

		try
		{
			assert.equal(grants.has(await canonical(p)), true);
		}
		finally
		{
			fs.unlinkSync(p);
		}
	});

	test('a link that appears at the path later is not followed', async (t) =>
	{
		if (!canLink) return t.skip('cannot create symbolic links');

		const grants = createMissingArgPaths();
		const p = path.join(tmp, 'link.drawio');
		const target = path.join(tmp, 'secret.txt');
		grants.add(p);
		fs.symlinkSync(target, p, 'file');

		try
		{
			assert.equal(await canonical(p), await canonical(target));
			assert.equal(grants.has(await canonical(p)), false);

			// Dangling, canonicalisePath refuses it before any grant is checked
			fs.unlinkSync(p);
			fs.symlinkSync(path.join(tmp, 'gone.txt'), p, 'file');
			assert.equal(await canonical(p), null);
		}
		finally
		{
			fs.unlinkSync(p);
		}
	});

	test('anything other than a path is ignored', async () =>
	{
		const grants = createMissingArgPaths();

		for (const value of ['', null, undefined, 1, {}, ['x'], 'x\0y'])
		{
			grants.add(value);
		}

		// An empty string would otherwise resolve to the working folder
		assert.equal(grants.has(path.resolve('')), false);
		assert.equal(grants.has(await canonical(process.cwd())), false);
		assert.equal(grants.has(path.resolve('x\0y')), false);
	});

	test('each set is its own', async () =>
	{
		const a = createMissingArgPaths();
		const b = createMissingArgPaths();
		a.add(path.join(tmp, 'x'));

		assert.equal(b.has(await canonical(path.join(tmp, 'x'))), false);
	});
});
