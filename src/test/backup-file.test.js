// Regression tests for GUI backup symlink writes [GHSA-36x5-vw5q-29rv].
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { pathToFileURL } from 'url';
import { writeBackupFile } from '../main/backup-file.js';
import { ConfigPathGrants } from '../main/config-paths.js';
import { isInsideFolders, appFolderError } from '../main/folder-guard.js';
import { getNativeForms } from '../main/blessed-paths.js';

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
		isInsideFolders, appFolderError, getNativeForms, blessedPathsConversion: null, store: null,
		app: {getPath: () => userData}, appBaseDir: appDir + path.sep,
		blessedPaths: new Set(), configPathGrants: new ConfigPathGrants(fs, null, async () => true),
		persistBlessedPaths: () => {},
		legacyLibrariesMigration: null, enableStoreBkp: true, isWin: false, __DEV__: false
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
