// Regression tests for GUI backup symlink writes [GHSA-36x5-vw5q-29rv].
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { pathToFileURL } from 'url';
import { writeBackupFile } from '../main/backup-file.js';
import { ConfigPathGrants, collectConfigPaths } from '../main/config-paths.js';
import { isInsideFolders, appFolderError } from '../main/folder-guard.js';
import { getNativeForms, onceForEachPath, moveToNewest } from '../main/blessed-paths.js';
import { createMissingArgPaths } from '../main/missing-arg-paths.js';
import { loadCompanyConfig, getEditorLayer, getTrustedUrls } from '../main/company-config.js';
import { getCompanyReply } from '../main/company-storage.js';

const original = '<mxfile><diagram name="ATTACKER-CONTROLLED-BACKUP-MARKER"/></mxfile>';
const edited = '<mxfile><diagram name="USER-EDIT"/></mxfile>';
const sentinel = 'SAFE-VICTIM-TARGET\n';

// Run the actual main-process helpers without starting Electron. Only the
// Electron globals are stubbed; authorisation and saving use the real disk.
const source = fs.readFileSync(new URL('../main/electron.js', import.meta.url), 'utf8');
function section(start, end)
{
	const from = source.indexOf(start);
	const to = source.indexOf(end, from);
	assert.ok(from >= 0 && to > from, 'main-process helper boundaries exist');
	return source.slice(from, to);
}
const helpers = section('function blessPath(p)', '// Paths declared') + '\n' +
	section('const { O_SYNC, O_CREAT, O_WRONLY, O_TRUNC, O_RDONLY }', 'function getDocumentsFolder()');

function fixture(t)
{
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-backup-')));
	t.after(() => fs.rmSync(root, {recursive: true, force: true}));
	const directory = path.join(root, 'diagrams');
	const privateDir = path.join(root, 'private');
	const userData = path.join(root, 'user-data');
	const appDir = path.join(root, 'app');
	for (const dir of [directory, privateDir, userData, appDir]) fs.mkdirSync(dir);
	const diagram = path.join(directory, 'poc.drawio');
	const backup = path.join(directory, '.$poc.drawio.bkp');
	const target = path.join(privateDir, 'target.txt');
	fs.writeFileSync(diagram, original);
	fs.writeFileSync(target, sentinel);
	const files = Object.create(fs.promises);
	const context = vm.createContext({
		fs, fsProm: files, path, Buffer, TextDecoder, writeBackupFile,
		isInsideFolders, appFolderError, getNativeForms, onceForEachPath, moveToNewest, createMissingArgPaths, blessedPathsConversion: null, store: null,
		app: {getPath: () => userData}, appBaseDir: appDir + path.sep,
		blessedPaths: new Set(),
		configPathGrants: new ConfigPathGrants(Object.create(fs, {promises: {value: files}}), null, async () => true),
		persistBlessedPaths: () => {}, BLESSED_PATHS_KEEP: 200,
		legacyLibrariesMigration: null, enableStoreBkp: true, isWin: false, __DEV__: false,
		companyConfig: {defaults: {}, enforced: {}, files: []}
	});
	vm.runInContext(helpers, context, {filename: 'electron-file-helpers.js'});
	context.blessPath(diagram);
	const save = () => context.saveFile({path: diagram, encoding: 'utf8'},
		edited, fs.statSync(diagram), false);
	return {root, directory, diagram, backup, target, userData, appDir, files, context, save};
}

// An editor window whose configuration has been read, see ConfigPathGrants
async function editorWindow(f, config)
{
	const page = vm.createContext({Editor: {config}});
	const win = {page, executeJavaScript: async (script) => vm.runInContext(script, page)};
	f.context.configPathGrants.register(win);
	await f.context.configPathGrants.collect(win);
	return win;
}

function symlink(t, target, linkPath, type = 'file')
{
	try
	{
		fs.symlinkSync(target, linkPath, type);
		return true;
	}
	catch (e)
	{
		if (process.platform === 'win32' && e.code === 'EPERM')
		{
			t.skip('creating symbolic links requires Windows Developer Mode or admin rights');
			return false;
		}
		throw e;
	}
}

// A company configuration of the host's platform, whose path rules the fixture
// paths in os.tmpdir() follow (C:\ on Windows), without the host's registry
// policy or managed preferences
function loadHostCompanyConfig(env, log)
{
	return loadCompanyConfig({platform: (process.platform === 'win32') ? 'win32' : 'linux',
		env, fs, log, execFileSync: () => { throw Object.assign(new Error('no policy'), {status: 1}); }});
}

// Windows maps a network drive (Z: to \\server\share) in the path root, which
// Node's JS walker fs.realpathSync steps over, so it keeps Z:\ where the native
// realpath returns \\server\share [jgraph/drawio-desktop#2559]. A directory
// link stands in for the drive. This walker keeps it as given and resolves the
// links below it, as the JS walker does with a real drive.
function mapDrive(f)
{
	const drive = path.join(f.root, 'Z');
	fs.symlinkSync(f.directory, drive, 'junction');
	const walker = (p, options) =>
	{
		const resolved = path.resolve(p);

		if (resolved.startsWith(drive + path.sep))
		{
			// Missing files throw ENOENT as in the real walker
			const real = fs.realpathSync(path.join(f.directory, path.relative(drive, resolved)), options);
			const rest = path.relative(f.directory, real);
			return (rest.startsWith('..') || path.isAbsolute(rest)) ? real : path.join(drive, rest);
		}

		return fs.realpathSync(p, options);
	};
	walker.native = fs.realpathSync.native;
	const walkerAsync = (p, options, callback) =>
	{
		if (typeof options === 'function')
		{
			callback = options;
			options = undefined;
		}

		let real;

		try
		{
			real = walker(p, options);
		}
		catch (e)
		{
			callback(e);
			return;
		}

		callback(null, real);
	};
	walkerAsync.native = fs.realpath.native;
	f.context.fs = Object.assign(Object.create(fs), {realpathSync: walker, realpath: walkerAsync});
	f.context.blessedPaths.clear();
	return drive;
}

// What 31.5.2 and older remembered for a file opened through the file picker:
// the lexical path and the JS walker's realpath
function blessLikeOldVersions(f, p)
{
	f.context.blessedPaths.add(path.resolve(p));
	f.context.blessedPaths.add(f.context.fs.realpathSync(path.resolve(p)));
}

describe('GUI save authorisation', () =>
{
	test('normal saves retain the previous diagram and replace an existing backup', async (t) =>
	{
		const f = fixture(t);
		fs.writeFileSync(f.backup, 'OLDER BACKUP');
		await f.save();
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.deepEqual(fs.readdirSync(f.directory).sort(), ['.$poc.drawio.bkp', 'poc.drawio']);
	});

	for (const missing of [false, true])
	{
		test('skips a backup symlink to an ' + (missing ? 'absent' : 'existing') + ' outside target', async (t) =>
		{
			const f = fixture(t);
			if (missing) fs.unlinkSync(f.target);
			if (!symlink(t, path.relative(f.directory, f.target), f.backup)) return;
			await assert.rejects(f.context.assertWritablePath(f.target), /path not authorised/);
			await assert.rejects(f.context.assertWritablePath(f.backup), /path not authorised/);
			await f.save();
			assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
			assert.ok(fs.lstatSync(f.backup).isSymbolicLink());
			if (missing) assert.equal(fs.existsSync(f.target), false);
			else assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		});
	}

	test('skips looping backup symlinks', async (t) =>
	{
		const f = fixture(t);
		if (!symlink(t, path.basename(f.backup), f.backup)) return;
		await assert.rejects(f.context.assertWritablePath(f.backup), /path not authorised/);
		await f.save();
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
	});

	test('does not authorise a blessed filename retargeted to another file', async (t) =>
	{
		const f = fixture(t);
		fs.unlinkSync(f.diagram);
		if (!symlink(t, f.target, f.diagram)) return;
		await assert.rejects(f.context.assertWritablePath(f.diagram), /path not authorised/);
		await assert.rejects(f.context.assertReadablePath(null, f.diagram), /path not authorised/);
		await assert.rejects(f.context.writeFile(f.diagram, edited, 'utf8'), /path not authorised/);
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
	});

	test('does not authorise draft symlinks for reading or writing', async (t) =>
	{
		const f = fixture(t);
		const draft = path.join(f.directory, '.$poc.drawio.dtmp');
		if (!symlink(t, f.target, draft)) return;
		await assert.rejects(f.context.assertReadablePath(null, draft), /path not authorised/);
		await assert.rejects(f.context.saveDraft({path: f.diagram, draftFileName: draft}, edited),
			/path not authorised/);
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
	});

	test('permits explicitly opened symlinks whose real target was blessed', async (t) =>
	{
		const f = fixture(t);
		const alias = path.join(f.directory, 'alias.drawio');
		if (!symlink(t, f.diagram, alias)) return;
		f.context.blessPath(alias);
		await f.context.assertReadablePath(null, alias);
		await f.context.saveFile({path: alias, encoding: 'utf8'}, edited, fs.statSync(alias), false);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(path.join(f.directory, '.$alias.drawio.bkp'), 'utf8'), original);
	});

	test('Save As and subsequent backups work in a symlinked directory', async (t) =>
	{
		const f = fixture(t);
		const alias = path.join(f.root, 'linked-directory');
		if (!symlink(t, f.directory, alias, 'dir')) return;
		const newFile = path.join(alias, 'new.drawio');
		f.context.blessPath(newFile);
		await f.context.saveFile({path: newFile, encoding: 'utf8'}, original, null, false);
		await f.context.saveFile({path: newFile, encoding: 'utf8'}, edited, fs.statSync(newFile), false);
		assert.equal(fs.readFileSync(path.join(f.directory, 'new.drawio'), 'utf8'), edited);
		assert.equal(fs.readFileSync(path.join(f.directory, '.$new.drawio.bkp'), 'utf8'), original);
	});

	test('opens, saves, drafts and saves as through a mapped network drive', async (t) =>
	{
		const f = fixture(t);
		const drive = mapDrive(f);
		const picked = path.join(drive, 'poc.drawio');
		f.context.blessPath(picked);
		await f.context.assertReadablePath(null, picked);
		await f.context.saveFile({path: picked, encoding: 'utf8'}, edited, fs.statSync(picked), false);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
		const draft = await f.context.saveDraft({path: picked}, edited);
		assert.deepEqual(Array.from(await f.context.getFileDrafts(null, {path: picked}), d => d.path), [draft]);
		const newFile = path.join(drive, 'new.drawio');
		f.context.blessPath(newFile);
		await f.context.saveFile({path: newFile, encoding: 'utf8'}, original, null, false);
		assert.equal(fs.readFileSync(path.join(f.directory, 'new.drawio'), 'utf8'), original);
	});

	// 31.5.3 and later bless the native form, so a file that 31.5.2 remembered
	// on a mapped drive needed opening once more [jgraph/drawio-desktop#2559]
	test('converts the paths 31.5.2 remembered on a mapped network drive', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		blessLikeOldVersions(f, picked);
		await assert.rejects(f.context.assertReadablePath(null, picked), /path not authorised/);
		await f.context.convertBlessedPaths();
		assert.deepEqual(Array.from(f.context.blessedPaths), [f.diagram]);
		await f.context.assertReadablePath(null, picked);
		await f.context.saveFile({path: picked, encoding: 'utf8'}, edited, fs.statSync(picked), false);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
		const draft = await f.context.saveDraft({path: picked}, edited);
		assert.deepEqual(Array.from(await f.context.getFileDrafts(null, {path: picked}), d => d.path), [draft]);
	});

	test('a check before the conversion of remembered paths is done waits for it', async (t) =>
	{
		const f = fixture(t);
		const drive = mapDrive(f);
		const picked = path.join(drive, 'poc.drawio');
		blessLikeOldVersions(f, picked);
		// Starts after the checks, as with many paths on a slow drive
		let converted = false;
		f.context.blessedPathsConversion = new Promise(resolve => setTimeout(resolve, 50)).then(async () =>
		{
			await f.context.convertBlessedPaths();
			converted = true;
		});
		// The backup is not remembered itself, only the file next to it
		await f.context.assertWritablePath(path.join(drive, '.$poc.drawio.bkp'));
		assert.equal(converted, true);
		await f.context.assertReadablePath(null, picked);
		await f.context.assertWritablePath(picked);
	});

	// Seen on Windows: a mapped drive whose server stopped answering held the
	// conversion for minutes, and with it Open Recent of a file on a subst drive
	test('a remembered path does not wait for the conversion of the others', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		blessLikeOldVersions(f, picked);
		f.context.blessedPathsConversion = new Promise(() => {});
		let timer;
		const waited = new Promise((resolve, reject) =>
		{
			timer = setTimeout(() => reject(new Error('waited for the conversion of the other paths')), 1000);
		});
		t.after(() => clearTimeout(timer));
		await Promise.race([f.context.assertReadablePath(null, picked), waited]);
		await Promise.race([f.context.assertWritablePath(picked), waited]);
		assert.deepEqual(Array.from(f.context.blessedPaths), [f.diagram]);
		const other = path.join(f.directory, 'other.drawio');
		fs.writeFileSync(other, original);
		await assert.rejects(Promise.race([f.context.assertReadablePath(null, other), waited]),
			/waited for the conversion/);
	});

	// Seen on Windows: a mapped drive that was offline at the first start kept
	// its files refused after it was back, as the conversion was marked done
	test('tries the remembered paths it could not check again at the next start', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		blessLikeOldVersions(f, picked);
		const settings = new Map();
		f.context.store = {get: (key) => settings.get(key), set: (key, value) => settings.set(key, value)};
		f.files.realpath = async (p) =>
		{
			throw Object.assign(new Error('UNKNOWN: unknown error, realpath \'' + p + '\''), {code: 'UNKNOWN'});
		};
		await f.context.startBlessedPathsConversion();
		assert.deepEqual(Array.from(f.context.blessedPaths), [picked]);
		assert.equal(settings.get('blessedPathsNativeMigrated'), undefined);
		delete f.files.realpath;
		await f.context.startBlessedPathsConversion();
		assert.deepEqual(Array.from(f.context.blessedPaths), [f.diagram]);
		assert.equal(settings.get('blessedPathsNativeMigrated'), true);
		assert.equal(f.context.startBlessedPathsConversion(), null);
		await f.context.assertReadablePath(null, picked);
	});

	// A remembered file deleted since fails at every start, so the start-up
	// conversion never finished and every check of a remembered path converted
	// it on its own again, which a renderer could repeat as often as it liked
	test('a check converts a remembered path on its own once per session', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		blessLikeOldVersions(f, picked);
		f.context.blessedPathsConversion = Promise.resolve();
		const walker = f.context.fs.realpath;
		let offline = true;
		let walked = 0;
		f.context.fs.realpath = (p, options, callback) =>
		{
			walked++;
			callback = (typeof options === 'function') ? options : callback;

			if (offline)
			{
				callback(Object.assign(new Error('UNKNOWN: unknown error, lstat \'' + p + '\''), {code: 'UNKNOWN'}));
			}
			else
			{
				walker(p, callback);
			}
		};

		for (let i = 0; i < 3; i++)
		{
			await assert.rejects(f.context.assertReadablePath(null, picked), /path not authorised/);
			await assert.rejects(f.context.assertWritablePath(picked), /path not authorised/);
		}

		assert.equal(walked, 1);
		// Back at the next start, not at the next check
		offline = false;
		await assert.rejects(f.context.assertReadablePath(null, picked), /path not authorised/);
		assert.equal(walked, 1);
		assert.deepEqual(Array.from(f.context.blessedPaths), [picked]);
	});

	test('does not convert a remembered path that is a link to another file now', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		blessLikeOldVersions(f, picked);
		fs.unlinkSync(f.diagram);
		if (!symlink(t, f.target, f.diagram)) return;
		await f.context.convertBlessedPaths();
		await assert.rejects(f.context.assertReadablePath(null, picked), /path not authorised/);
		await assert.rejects(f.context.writeFile(picked, edited, 'utf8'), /path not authorised/);
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
	});

	test('does not authorise a retargeted file on a mapped network drive', async (t) =>
	{
		const f = fixture(t);
		const picked = path.join(mapDrive(f), 'poc.drawio');
		f.context.blessPath(picked);
		fs.unlinkSync(f.diagram);
		if (!symlink(t, f.target, f.diagram)) return;
		await assert.rejects(f.context.assertReadablePath(null, picked), /path not authorised/);
		await assert.rejects(f.context.writeFile(picked, edited, 'utf8'), /path not authorised/);
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
	});

	test('opens and saves a file named in another case on a case-insensitive disk', async (t) =>
	{
		const f = fixture(t);
		const respelt = path.join(f.directory, 'POC.drawio');

		if (!fs.existsSync(respelt))
		{
			t.skip('case-sensitive filesystem');
			return;
		}

		f.context.blessedPaths.clear();
		f.context.blessPath(respelt);
		await f.context.assertReadablePath(null, respelt);
		await f.context.saveFile({path: respelt, encoding: 'utf8'}, edited, fs.statSync(respelt), false);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
	});

	test('configured reads require the current canonical target', async (t) =>
	{
		const f = fixture(t);
		const library = path.join(f.root, 'library.xml');
		const alias = path.join(f.directory, 'library.xml');
		fs.writeFileSync(library, '<mxlibrary>[]</mxlibrary>');
		if (!symlink(t, library, alias)) return;
		const win = await editorWindow(f, {fontCss: 'url(' + alias + ')'});
		await f.context.assertReadablePath(win, alias);
		fs.unlinkSync(alias);
		fs.symlinkSync(f.target, alias, 'file');
		await assert.rejects(f.context.assertReadablePath(win, alias), /path not authorised/);
	});

	test('does not read a path put into the configuration after the window loaded', async (t) =>
	{
		const f = fixture(t);
		const win = await editorWindow(f, {});
		// Any script in the page can rewrite its configuration once a diagram is
		// open, and send the message that the configuration is read at
		vm.runInContext('Editor.config = {fontCss: "url(' + pathToFileURL(f.target).href + ')"}', win.page);
		await f.context.configPathGrants.collect(win);
		await assert.rejects(f.context.assertReadablePath(win, f.target), /path not authorised/);
	});

	test('sends nothing read to a window before its configuration was read', async (t) =>
	{
		const f = fixture(t);
		const win = {executeJavaScript: async () => []};
		f.context.configPathGrants.register(win);
		let replied = false;
		const read = f.context.assertReadablePath(win, f.diagram).then(() => replied = true);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(replied, false);
		await f.context.configPathGrants.collect(win);
		await read;
		assert.equal(replied, true);
	});

	test('a missing command-line path can be read for its error but never written', async (t) =>
	{
		const f = fixture(t);
		const typo = path.join(f.directory, 'x');
		// A top-level const of the script, which is not a property of the context
		vm.runInContext('missingArgPaths', f.context).add(typo);
		await f.context.assertReadablePath(null, typo);
		await assert.rejects(f.context.assertReadablePath(null, path.join(f.directory, 'y')), /path not authorised/);
		await assert.rejects(f.context.assertWritablePath(typo), /path not authorised/);
		await assert.rejects(f.context.assertWritablePath(path.join(f.directory, '.$x.bkp')), /path not authorised/);
		assert.deepEqual(Array.from(f.context.blessedPaths), [f.diagram]);
		assert.equal(fs.existsSync(typo), false);
	});

	// A library opened once and restored at every start was dropped from the
	// stored paths once 500 other files had been opened, and then refused
	test('a remembered path that is read or written moves to the newest end', async (t) =>
	{
		const f = fixture(t);
		const others = [];

		for (let i = 0; i < 250; i++)
		{
			others.push(path.join(f.directory, 'f' + i + '.drawio'));
			f.context.blessPath(others[i]);
		}

		const newest = () => Array.from(f.context.blessedPaths).at(-1);
		await f.context.assertReadablePath(null, f.diagram);
		assert.equal(newest(), f.diagram);
		assert.equal(f.context.blessedPaths.size, 251);

		// Among the newest 200, so it stays where it is
		await f.context.assertReadablePath(null, others[100]);
		assert.equal(newest(), f.diagram);

		await f.context.assertWritablePath(others[0]);
		assert.equal(newest(), others[0]);

		// A path that is refused is not added
		await assert.rejects(f.context.assertReadablePath(null, f.target), /path not authorised/);
		assert.equal(f.context.blessedPaths.has(f.target), false);
		assert.equal(f.context.blessedPaths.size, 251);
	});

	// Backups and drafts are named after the path as given, so it must stay
	// remembered as long as the file it names
	test('the path as given moves to the newest end with its realpath', async (t) =>
	{
		const f = fixture(t);
		const alias = path.join(f.directory, 'alias.drawio');
		if (!symlink(t, f.diagram, alias)) return;
		f.context.blessedPaths.clear();
		f.context.blessPath(alias);
		assert.deepEqual(Array.from(f.context.blessedPaths), [alias, f.diagram]);

		for (let i = 0; i < 250; i++)
		{
			f.context.blessPath(path.join(f.directory, 'f' + i + '.drawio'));
		}

		await f.context.assertReadablePath(null, alias);
		assert.deepEqual(Array.from(f.context.blessedPaths).slice(-2), [alias, f.diagram]);
		await f.context.saveFile({path: alias, encoding: 'utf8'}, edited, fs.statSync(alias), false);
		assert.equal(fs.readFileSync(path.join(f.directory, '.$alias.drawio.bkp'), 'utf8'), original);
	});

	test('retains the app and userData write exclusions even for blessed paths', async (t) =>
	{
		const f = fixture(t);
		for (const [dir, message] of [[f.appDir, /own program folder/], [f.userData, /path not authorised/]])
		{
			const protectedFile = path.join(dir, 'file.drawio');
			fs.writeFileSync(protectedFile, original);
			f.context.blessPath(protectedFile);
			await assert.rejects(f.context.writeFile(protectedFile, edited, 'utf8'), message);
			assert.equal(fs.readFileSync(protectedFile, 'utf8'), original);
		}
	});

	// Opened as a file or named by the renderer, the company configuration must
	// not be changed from a window, also through a link to it
	// [jgraph/drawio-desktop#2461]
	test('refuses writes to the files of the company configuration even when blessed', async (t) =>
	{
		const f = fixture(t);
		const companyFile = path.join(f.directory, 'company-config.json');
		const link = path.join(f.directory, 'link.json');
		fs.writeFileSync(companyFile, '{}');
		fs.symlinkSync(companyFile, link);
		f.context.companyConfig = {defaults: {}, enforced: {}, files: [companyFile]};
		for (const file of [companyFile, link])
		{
			f.context.blessPath(file);
			await assert.rejects(f.context.writeFile(file, edited, 'utf8'), /path not authorised/);
		}
		assert.equal(fs.readFileSync(companyFile, 'utf8'), '{}');
		const other = path.join(f.directory, 'other.drawio');
		f.context.blessPath(other);
		await f.context.writeFile(other, edited, 'utf8');
		assert.equal(fs.readFileSync(other, 'utf8'), edited);
	});

	// DRAWIO_CONFIG_FILE or a policy ConfigFile of %USERPROFILE% that names a
	// folder is no configuration file, and saving in that folder still works
	test('saves in a folder that a company configuration path names by mistake', async (t) =>
	{
		const f = fixture(t);
		const sub = path.join(f.directory, 'sub');
		fs.mkdirSync(sub);
		const nested = path.join(sub, 'nested.drawio');
		fs.writeFileSync(nested, original);
		const logged = [];
		f.context.companyConfig = loadHostCompanyConfig({DRAWIO_CONFIG_FILE: f.directory},
			(msg) => logged.push(msg));
		assert.ok(logged.some((msg) => msg.includes('is not a file')), JSON.stringify(logged));
		for (const file of [f.diagram, nested])
		{
			f.context.blessPath(file);
			await f.context.saveFile({path: file, encoding: 'utf8'}, edited, fs.statSync(file), false);
			assert.equal(fs.readFileSync(file, 'utf8'), edited);
		}
		const newFile = path.join(f.directory, 'new.drawio');
		f.context.blessPath(newFile);
		await f.context.writeFile(newFile, edited, 'utf8');
		assert.equal(fs.readFileSync(newFile, 'utf8'), edited);
	});

	// Named by the admin or the user but not there yet, it may not be created
	test('refuses to create a missing company configuration file', async (t) =>
	{
		const f = fixture(t);
		const missing = path.join(f.directory, 'company-config.json');
		f.context.companyConfig = loadHostCompanyConfig({DRAWIO_CONFIG_FILE: missing}, () => {});
		f.context.blessPath(missing);
		await assert.rejects(f.context.writeFile(missing, edited, 'utf8'), /path not authorised/);
		assert.equal(fs.existsSync(missing), false);
	});

	// A ConfigFile on a Windows share that does not answer: its realpath takes
	// the network timeout. Looked up synchronously, it held the main process,
	// and every window, at the first save
	test('looks up the company files asynchronously, so a share that does not answer holds nothing else', async (t) =>
	{
		const f = fixture(t);
		const companyFile = path.join(f.root, 'share', 'company-config.json');
		fs.mkdirSync(path.dirname(companyFile));
		fs.writeFileSync(companyFile, '{}');
		f.context.companyConfig = {defaults: {}, enforced: {}, files: [companyFile]};
		let answer;
		const share = new Promise((resolve) => answer = resolve);
		f.files.realpath = async (p, ...args) =>
		{
			if (path.resolve(p) === companyFile) await share;
			return fs.promises.realpath(p, ...args);
		};
		const synchronous = [];
		const realpathSync = (p, ...args) =>
		{
			synchronous.push(p);
			return fs.realpathSync(p, ...args);
		};
		realpathSync.native = (p, ...args) =>
		{
			synchronous.push(p);
			return fs.realpathSync.native(p, ...args);
		};
		f.context.fs = Object.assign(Object.create(fs), {realpathSync});
		let saved = false;
		const saving = f.save().then(() => saved = true);
		// A read is answered while the save waits for the share
		await f.context.assertReadablePath(null, f.diagram);
		assert.equal(saved, false);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), original);
		answer();
		await saving;
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		// The program and userData folders are local, and stay synchronous
		assert.deepEqual(synchronous.filter((p) => p.startsWith(path.dirname(companyFile))), []);
		f.context.blessPath(companyFile);
		await assert.rejects(f.context.writeFile(companyFile, edited, 'utf8'), /path not authorised/);
		assert.equal(fs.readFileSync(companyFile, 'utf8'), '{}');
	});

	// The one-time migration of libraries opened before blessPath existed
	// blessed every local library in the settings, also those the company step
	// of the preload had put there, so a window could overwrite a company
	// library on a share the user can write [jgraph/drawio-desktop#2461]
	test('keeps company libraries read-only through the legacy library migration', async (t) =>
	{
		const f = fixture(t);
		const mine = path.join(f.directory, 'mine.xml');
		const shared = path.join(f.root, 'share');
		fs.mkdirSync(shared);
		const companyLib = path.join(shared, 'company.xml');
		const link = path.join(f.directory, 'company-link.xml');
		const library = '<mxlibrary>[]</mxlibrary>';
		fs.writeFileSync(mine, library);
		fs.writeFileSync(companyLib, library);
		if (!symlink(t, companyLib, link)) return;
		const id = (file) => 'S' + encodeURIComponent(file);
		const companyConfig = loadCompanyConfig({platform: 'linux', env: {DRAWIO_CONFIG:
			JSON.stringify({defaults: {defaultCustomLibraries: [id(companyLib)]}})}, fs, log: () => {}});
		const stored = new Map();
		const store = {get: (key) => stored.get(key), set: (key, value) => stored.set(key, value),
			delete: (key) => stored.delete(key)};
		Object.assign(f.context, {companyConfig, store, getEditorLayer, getTrustedUrls,
			collectConfigPaths, companyEditorConfig: getEditorLayer(companyConfig),
			BLESSED_LIBRARIES_MIGRATION_KEY: 'blessedLibrariesLegacyMigrated'});
		vm.runInContext(section('configPathGrants.trust(', '// Editor windows') + '\n' +
			section('async function migrateLegacyLibrariesOnce', 'let appZoom'), f.context);

		// The preload of the first window after the upgrade
		const reply = getCompanyReply({configuration: null, record: null,
			settings: JSON.stringify({customLibraries: [id(mine), id(link)]})}, companyConfig, () => {});
		assert.deepEqual(JSON.parse(reply.settings).customLibraries, [id(mine), id(link), id(companyLib)]);
		await f.context.migrateLegacyLibrariesOnce({executeJavaScript: async () => reply.settings});
		assert.equal(stored.get('blessedLibrariesLegacyMigrated'), true);

		await f.context.writeFile(mine, edited, 'utf8');
		assert.equal(fs.readFileSync(mine, 'utf8'), edited);
		for (const file of [companyLib, link])
		{
			await assert.rejects(f.context.writeFile(file, edited, 'utf8'), /path not authorised/);
		}
		assert.equal(fs.readFileSync(companyLib, 'utf8'), library);
		const win = await editorWindow(f, {});
		await f.context.assertReadablePath(win, companyLib);
	});

	// A zip or portable copy unpacked into a folder that also holds the
	// diagrams refused them with only "path not authorised" [jgraph/drawio#5631]
	test('refuses files in the program folder with a message that says what to do', async (t) =>
	{
		const f = fixture(t);
		const inApp = path.join(f.appDir, 'diagram.drawio');
		fs.writeFileSync(inApp, original);
		f.context.blessPath(inApp);
		const message = 'draw.io can\'t open or save files inside its own program folder (' +
			f.appDir + '). Please choose another folder.';
		await assert.rejects(f.context.assertReadablePath(null, inApp), {message});
		await assert.rejects(f.context.saveFile({path: inApp, encoding: 'utf8'}, edited, fs.statSync(inApp), false), {message});
		const newFile = path.join(f.appDir, 'new.drawio');
		f.context.blessPath(newFile);
		await assert.rejects(f.context.saveFile({path: newFile, encoding: 'utf8'}, original, null, false), {message});
		assert.equal(fs.readFileSync(inApp, 'utf8'), original);
		assert.equal(fs.existsSync(newFile), false);
		await assert.rejects(f.context.writeFile(path.join(f.appDir, 'version.dll'), edited, 'utf8'), {message});
		assert.equal(fs.existsSync(path.join(f.appDir, 'version.dll')), false);
		// A folder next to it whose name starts with the same letters is not inside
		const sibling = path.join(f.root, 'app2', 'diagram.drawio');
		fs.mkdirSync(path.dirname(sibling));
		fs.writeFileSync(sibling, original);
		f.context.blessPath(sibling);
		await f.context.saveFile({path: sibling, encoding: 'utf8'}, edited, fs.statSync(sibling), false);
		assert.equal(fs.readFileSync(sibling, 'utf8'), edited);
	});

	// A file in the .app named on the command line was remembered, though every
	// use of it is refused, and took the place of a path in use
	test('does not remember paths in the program folder', async (t) =>
	{
		const f = fixture(t);
		const inApp = path.join(f.appDir, 'Contents', 'Info.plist');
		fs.mkdirSync(path.dirname(inApp));
		fs.writeFileSync(inApp, original);
		const before = Array.from(f.context.blessedPaths);
		for (const file of [inApp, path.join(f.appDir, 'new.drawio'), f.appDir])
		{
			f.context.blessPath(file);
		}
		assert.deepEqual(Array.from(f.context.blessedPaths), before);
		const sibling = path.join(f.root, 'app2.drawio');
		f.context.blessPath(sibling);
		assert.ok(f.context.blessedPaths.has(sibling));
		const link = path.join(f.root, 'link');
		if (!symlink(t, f.appDir, link, 'junction')) return;
		const remembered = Array.from(f.context.blessedPaths);
		f.context.blessPath(path.join(link, 'Contents', 'Info.plist'));
		assert.deepEqual(Array.from(f.context.blessedPaths), remembered);
	});

	// Windows started from a shortcut or a command line in other capitals names
	// the app's folder in them, where the native realpath of a file has the
	// capitals on disk, so the check missed every file in the folder
	test('refuses the program and userData folders named in other capitals on Windows', async (t) =>
	{
		const f = fixture(t);
		f.context.isWin = true;
		f.context.appBaseDir = path.join(f.root, 'APP') + path.sep;
		f.context.app = {getPath: () => path.join(f.root, 'USER-DATA')};
		for (const [dir, message] of [[f.appDir, /own program folder/], [f.userData, /path not authorised/]])
		{
			const protectedFile = path.join(dir, 'file.drawio');
			fs.writeFileSync(protectedFile, original);
			f.context.blessPath(protectedFile);
			await assert.rejects(f.context.writeFile(protectedFile, edited, 'utf8'), message);
			assert.equal(fs.readFileSync(protectedFile, 'utf8'), original);
		}
	});

	test('refuses the program folder reached through a mapped network drive', async (t) =>
	{
		const f = fixture(t);
		f.context.appBaseDir = mapDrive(f) + path.sep;
		f.context.blessPath(f.diagram);
		await assert.rejects(f.context.assertReadablePath(null, f.diagram), /own program folder/);
		await assert.rejects(f.save(), /own program folder/);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), original);
	});

	test('retains regular file saves on filesystems without realpath support', async (t) =>
	{
		const f = fixture(t);
		f.files.realpath = async () => { throw Object.assign(new Error('unsupported'), {code: 'ENOSYS'}); };
		await f.save();
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		await assert.rejects(f.context.assertWritablePath(f.target), /path not authorised/);
	});

	test('skips backup symlinks even when realpath is unsupported', async (t) =>
	{
		const f = fixture(t);
		if (!symlink(t, f.target, f.backup)) return;
		f.files.realpath = async () => { throw Object.assign(new Error('unsupported'), {code: 'ENOSYS'}); };
		await assert.rejects(f.context.assertWritablePath(f.backup), /path not authorised/);
		await f.save();
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
	});

	test('disabled backups do not inspect or write the backup target', async (t) =>
	{
		const f = fixture(t);
		if (!symlink(t, f.target, f.backup)) return;
		f.context.enableStoreBkp = false;
		const checked = [];
		f.files.realpath = async (file) =>
		{
			checked.push(file);
			return fs.promises.realpath(file);
		};
		await f.save();
		assert.ok(!checked.includes(f.backup));
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
	});

	test('a backup symlink planted after authorisation cannot redirect the save', async (t) =>
	{
		const f = fixture(t);
		// Check link support before injecting the race into the save.
		const probe = path.join(f.root, 'probe');
		if (!symlink(t, f.target, probe)) return;
		let planted = false;
		f.files.readFile = async (...args) =>
		{
			const data = await fs.promises.readFile(...args);
			if (!planted && args[0] === f.diagram)
			{
				fs.symlinkSync(f.target, f.backup, 'file');
				planted = true;
			}
			return data;
		};
		await f.save();
		assert.ok(planted);
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
		assert.equal(fs.lstatSync(f.backup).isSymbolicLink(), false);
	});

	test('a failed backup replacement retains the old backup and still saves the diagram', async (t) =>
	{
		const f = fixture(t);
		fs.writeFileSync(f.backup, 'OLDER BACKUP');
		t.mock.method(fs.promises, 'rename', async () => { throw new Error('rename failed'); });
		await f.save();
		assert.equal(fs.readFileSync(f.diagram, 'utf8'), edited);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), 'OLDER BACKUP');
		assert.deepEqual(fs.readdirSync(f.directory).sort(), ['.$poc.drawio.bkp', 'poc.drawio']);
	});

	// Animation exports are written base64 encoded [jgraph/drawio-desktop#2580]
	test('writes animated GIF and MP4 exports and still refuses unknown data', async (t) =>
	{
		const f = fixture(t);
		const exports = {
			'gif87a.gif': Buffer.from('GIF87a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'),
			'gif89a.gif': Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'),
			'video.mp4': Buffer.concat([Buffer.from([0, 0, 0, 0x14]),
				Buffer.from('ftypisom\x00\x00\x02\x00isom', 'latin1')])
		};
		for (const [name, data] of Object.entries(exports))
		{
			const file = path.join(f.directory, name);
			f.context.blessPath(file);
			await f.context.writeFile(file, data.toString('base64'), 'base64');
			assert.deepEqual(fs.readFileSync(file), data);
		}
		const script = path.join(f.directory, 'script.sh');
		f.context.blessPath(script);
		await assert.rejects(f.context.writeFile(script,
			Buffer.from('#!/bin/sh\necho 1\n').toString('base64'), 'base64'), /Invalid file data/);
		assert.equal(fs.existsSync(script), false);
	});
});

describe('writeBackupFile', () =>
{
	for (const missing of [false, true])
	{
		test('replaces a ' + (missing ? 'dangling' : 'live') + ' symlink without writing its target', async (t) =>
		{
			const f = fixture(t);
			if (missing) fs.unlinkSync(f.target);
			if (!symlink(t, f.target, f.backup)) return;
			await writeBackupFile(f.backup, original, 'utf8');
			assert.equal(fs.lstatSync(f.backup).isSymbolicLink(), false);
			assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
			if (missing) assert.equal(fs.existsSync(f.target), false);
			else assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		});
	}

	test('does not overwrite other names of a hard-linked backup', async (t) =>
	{
		const f = fixture(t);
		fs.linkSync(f.target, f.backup);
		await f.save();
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		assert.equal(fs.readFileSync(f.backup, 'utf8'), original);
	});

	test('retains binary backup data', async (t) =>
	{
		const f = fixture(t);
		const data = Buffer.from([0, 255, 128, 10, 13]);
		await writeBackupFile(f.backup, data.toString('binary'), 'binary');
		assert.deepEqual(fs.readFileSync(f.backup), data);
	});

	test('does not follow or delete a collision at the temporary filename', async (t) =>
	{
		const f = fixture(t);
		if (!symlink(t, f.target, path.join(f.root, 'probe'))) return;
		const open = fs.promises.open;
		let collision;
		t.mock.method(fs.promises, 'open', async (file, ...args) =>
		{
			collision = file;
			fs.symlinkSync(f.target, file, 'file');
			return open(file, ...args);
		});
		await assert.rejects(writeBackupFile(f.backup, original, 'utf8'), {code: 'EEXIST'});
		assert.equal(fs.readFileSync(f.target, 'utf8'), sentinel);
		assert.ok(fs.lstatSync(collision).isSymbolicLink());
		assert.equal(fs.existsSync(f.backup), false);
	});

	test('cleans up a partial write without damaging the previous backup', async (t) =>
	{
		const f = fixture(t);
		fs.writeFileSync(f.backup, 'OLDER BACKUP');
		const open = fs.promises.open;
		let handle;
		t.mock.method(fs.promises, 'open', async (...args) =>
		{
			handle = await open(...args);
			t.mock.method(handle, 'writeFile', async () =>
			{
				await handle.write('PARTIAL');
				throw new Error('write failed');
			});
			return handle;
		});
		await assert.rejects(writeBackupFile(f.backup, original, 'utf8'), /write failed/);
		await assert.rejects(handle.stat(), {code: 'EBADF'});
		assert.equal(fs.readFileSync(f.backup, 'utf8'), 'OLDER BACKUP');
		assert.deepEqual(fs.readdirSync(f.directory).sort(), ['.$poc.drawio.bkp', 'poc.drawio']);
	});
});
