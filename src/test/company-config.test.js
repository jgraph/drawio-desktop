// Unit tests for the company configuration sources, precedence and checks —
// exercises src/main/company-config.js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadCompanyConfig, parseCompanyConfig, parseRegQuery, checkRootOwned,
	getCompanyConfigFile, getDesktopSetting, isEnforced, isUpdateDisabled,
	getEditorLayer, isEmptyCompanyConfig, mergeCompanyLayers, getTrustedUrls, MAX_SIZE,
	keepDesktopSettings, EDITOR_KEYS, DENIED_KEYS, TRUSTED_URLS_KEY,
	DESKTOP_RECORD_KEY, isFullPath } from '../main/company-config.js';
import { ConfigPathGrants, collectConfigPaths } from '../main/config-paths.js';
import vm from 'vm';
import { fileURLToPath } from 'url';

const LINUX_FILE = '/etc/draw.io/company-config.json';
const MAC_FILE = '/Library/Application Support/draw.io/company-config.json';
const MANAGED = '/Library/Managed Preferences/com.jgraph.drawio.desktop.plist';
const MANAGED_USER = '/Library/Managed Preferences/alice/com.jgraph.drawio.desktop.plist';

function enoent(file)
{
	const e = new Error('ENOENT: no such file or directory, \'' + file + '\'');
	e.code = 'ENOENT';

	return e;
}

// files maps a POSIX path to its content or to {content, uid, gid, mode, size}.
// Folders above them are root's with mode 755 unless listed in dirs. links
// maps a path to the real path it is a link to, read at each call.
function fakeFs(files, dirs = {}, links = {})
{
	const entry = (name) =>
	{
		const file = Object.prototype.hasOwnProperty.call(links, name) ? links[name] : name;

		if (Object.prototype.hasOwnProperty.call(files, file))
		{
			const value = files[file];
			const info = (typeof value === 'string') ? {content: value} : value;

			return Object.assign({uid: 0, gid: 0, mode: 0o100644, file: true,
				size: Buffer.byteLength(info.content || '')}, info);
		}

		if (Object.prototype.hasOwnProperty.call(dirs, file))
		{
			return Object.assign({uid: 0, gid: 0, mode: 0o40755, file: false}, dirs[file]);
		}

		const isDir = Object.keys(files).some((f) => f.startsWith(file === '/' ? '/' : file + '/'));

		return isDir ? {uid: 0, gid: 0, mode: 0o40755, file: false} : null;
	};

	const reads = [];

	return {
		reads,
		statSync(file)
		{
			const info = entry(file);

			if (info == null)
			{
				throw enoent(file);
			}

			return {uid: info.uid, gid: info.gid, mode: info.mode, size: info.size,
				isFile: () => info.file};
		},
		realpathSync(file)
		{
			if (entry(file) == null)
			{
				throw enoent(file);
			}

			return Object.prototype.hasOwnProperty.call(links, file) ? links[file] : file;
		},
		existsSync(file)
		{
			return entry(file) != null;
		},
		readFileSync(file)
		{
			const info = entry(file);

			if (info == null || !info.file)
			{
				throw enoent(file);
			}

			reads.push(file);

			return info.content;
		}
	};
}

function load(opts)
{
	const logged = [];
	const result = loadCompanyConfig(Object.assign({
		platform: 'linux',
		env: {},
		username: 'alice',
		fs: fakeFs({}),
		execFileSync: () => { throw new Error('not expected'); },
		regExe: 'C:\\Windows\\System32\\reg.exe',
		log: (msg) => logged.push(msg)
	}, opts));

	return {result, logged};
}

function json(value)
{
	return JSON.stringify(value);
}

describe('getCompanyConfigFile', () =>
{
	test('is in /etc on Linux, in /Library on macOS and none on Windows', () =>
	{
		assert.equal(getCompanyConfigFile('linux'), LINUX_FILE);
		assert.equal(getCompanyConfigFile('freebsd'), LINUX_FILE);
		assert.equal(getCompanyConfigFile('darwin'), MAC_FILE);
		assert.equal(getCompanyConfigFile('win32'), null);
	});
});

describe('parseCompanyConfig', () =>
{
	test('splits defaults and enforced', () =>
	{
		const logged = [];
		const layer = parseCompanyConfig({defaults: {defaultGridSize: 20},
			enforced: {enableAi: false}}, 'test', (msg) => logged.push(msg));

		assert.deepEqual(layer, {defaults: {defaultGridSize: 20}, enforced: {enableAi: false}});
		assert.deepEqual(logged, []);
	});

	test('takes an object without defaults and enforced as defaults', () =>
	{
		const layer = parseCompanyConfig({defaultGridSize: 20, enableAi: false}, 'test', () => {});

		assert.deepEqual(layer, {defaults: {defaultGridSize: 20, enableAi: false}, enforced: {}});
	});

	test('enforces a key named in both', () =>
	{
		const layer = parseCompanyConfig({defaults: {zoomWheel: true, defaultGridSize: 5},
			enforced: {zoomWheel: false}}, 'test', () => {});

		assert.deepEqual(layer, {defaults: {defaultGridSize: 5}, enforced: {zoomWheel: false}});
	});

	test('drops and logs unknown, refused and mistyped keys', () =>
	{
		const logged = [];
		const layer = parseCompanyConfig(JSON.parse('{"enforced": {"noSuchKey": 1, ' +
			'"settingsName": "x", "plugins": ["a.js"], "configurationEditor": true, ' +
			'"enableSpellCheck": "yes", "__proto__": {"polluted": true}, "css": "a{}"}}'),
			'test', (msg) => logged.push(msg));

		assert.deepEqual(layer, {defaults: {}, enforced: {css: 'a{}'}});
		assert.equal(Object.getPrototypeOf(layer.enforced), Object.prototype);
		assert.equal({}.polluted, undefined);
		assert.equal(logged.length, 6);
		assert.ok(logged.some((msg) => msg.includes('unknown key noSuchKey')));
		assert.ok(logged.some((msg) => msg.includes('unknown key __proto__')));
		assert.ok(logged.some((msg) => msg.includes('settingsName is ignored')));
		assert.ok(logged.some((msg) => msg.includes('plugins is ignored')));
		assert.ok(logged.some((msg) => msg.includes('enableSpellCheck is ignored, it must be true or false')));
	});

	test('leaves out null values', () =>
	{
		const layer = parseCompanyConfig({enforced: {defaultGridSize: null, enableAi: false}},
			'test', () => {});

		assert.deepEqual(layer, {defaults: {}, enforced: {enableAi: false}});
	});

	test('refuses anything but an object', () =>
	{
		for (const value of [null, [], 'text', 42, true])
		{
			const logged = [];

			assert.deepEqual(parseCompanyConfig(value, 'test', (msg) => logged.push(msg)),
				{defaults: {}, enforced: {}});
			assert.equal(logged.length, 1);
		}
	});

	test('logs other top-level keys and sections that are not objects', () =>
	{
		const logged = [];
		const layer = parseCompanyConfig({defaults: [1], enforced: {enableAi: false}, extra: 1},
			'test', (msg) => logged.push(msg));

		assert.deepEqual(layer, {defaults: {}, enforced: {enableAi: false}});
		assert.equal(logged.length, 2);
		assert.ok(logged.some((msg) => msg.includes('extra is ignored')));
		assert.ok(logged.some((msg) => msg.includes('defaults must be a JSON object')));
	});

	test('denies keys that the editor knows', () =>
	{
		for (const key of DENIED_KEYS.keys())
		{
			assert.equal(EDITOR_KEYS.has(key), false, key);
		}
	});
});

describe('mergeCompanyLayers', () =>
{
	test('takes each key and its mode from the highest layer that names it', () =>
	{
		const merged = mergeCompanyLayers([
			{defaults: {a: 1, b: 1}, enforced: {c: 1}},
			{defaults: {c: 2}, enforced: {a: 2}},
			{defaults: {}, enforced: {}}]);

		assert.deepEqual(merged, {defaults: {b: 1, c: 2}, enforced: {a: 2}});
	});
});

describe('loadCompanyConfig', () =>
{
	test('is empty without any source', () =>
	{
		const {result, logged} = load({});

		assert.deepEqual(result, {defaults: {}, enforced: {}, files: [], incomplete: false, decided: []});
		assert.equal(isEmptyCompanyConfig(result), true);
		assert.deepEqual(logged, []);
	});

	test('reads DRAWIO_CONFIG and DRAWIO_CONFIG_FILE', () =>
	{
		const file = '/home/alice/drawio.json';
		const {result, logged} = load({
			env: {DRAWIO_CONFIG: json({enforced: {enableAi: false}}), DRAWIO_CONFIG_FILE: file},
			fs: fakeFs({[file]: json({defaultGridSize: 25})})
		});

		assert.deepEqual(result.defaults, {defaultGridSize: 25});
		assert.deepEqual(result.enforced, {enableAi: false});
		assert.ok(result.files.includes(file));
		assert.deepEqual(logged, []);
	});

	test('puts DRAWIO_CONFIG above DRAWIO_CONFIG_FILE and the machine file above both', () =>
	{
		const file = '/home/alice/drawio.json';
		const {result} = load({
			env: {
				DRAWIO_CONFIG_FILE: file,
				DRAWIO_CONFIG: json({defaults: {defaultGridSize: 2, zoomWheel: true},
					enforced: {enableAi: true}})
			},
			fs: fakeFs({
				[file]: json({enforced: {defaultGridSize: 1, zoomWheel: false, sidebarWidth: 300}}),
				[LINUX_FILE]: json({defaults: {enableAi: false}, enforced: {zoomWheel: false}})
			})
		});

		assert.deepEqual(result.defaults, {defaultGridSize: 2, enableAi: false});
		assert.deepEqual(result.enforced, {sidebarWidth: 300, zoomWheel: false});
		assert.deepEqual(result.files, [file, LINUX_FILE]);
	});

	test('keeps the machine file when the user sets an environment variable', () =>
	{
		const {result} = load({
			env: {DRAWIO_CONFIG: json({enforced: {enableAi: true}, defaults: {enableSpellCheck: true}})},
			fs: fakeFs({[LINUX_FILE]: json({enforced: {enableAi: false, enableSpellCheck: false}})})
		});

		assert.deepEqual(result.enforced, {enableAi: false, enableSpellCheck: false});
		assert.deepEqual(result.defaults, {});
	});

	test('logs invalid JSON in each source and keeps the others', () =>
	{
		const file = '/home/alice/broken.json';
		const {result, logged} = load({
			env: {DRAWIO_CONFIG: '{enforced: ', DRAWIO_CONFIG_FILE: file},
			fs: fakeFs({[file]: 'not json', [LINUX_FILE]: json({enforced: {enableAi: false}})})
		});

		assert.deepEqual(result.enforced, {enableAi: false});
		assert.equal(logged.length, 2);
		assert.ok(logged[0].startsWith('Company configuration: DRAWIO_CONFIG_FILE'));
		assert.ok(logged[0].includes('invalid JSON'));
		assert.ok(logged[1].startsWith('Company configuration: DRAWIO_CONFIG: invalid JSON'));
	});

	test('logs a DRAWIO_CONFIG_FILE that does not exist, not a missing machine file', () =>
	{
		const file = '/home/alice/missing.json';
		const {result, logged} = load({env: {DRAWIO_CONFIG_FILE: file}});

		assert.deepEqual(result.defaults, {});
		assert.equal(logged.length, 1);
		assert.ok(logged[0].includes('cannot read ' + file));
		// Named, so no window may create it, the machine file is not there
		assert.deepEqual(result.files, [file]);
	});

	test('ignores an empty DRAWIO_CONFIG', () =>
	{
		const {logged} = load({env: {DRAWIO_CONFIG: '  ', DRAWIO_CONFIG_FILE: ''}});

		assert.deepEqual(logged, []);
	});

	// A relative path was resolved against the working directory, the folder
	// of a diagram opened from a file manager, so it named a file shipped next
	// to the diagram. Refused as a source that cannot be read: the keys of the
	// sources above it are decided, the others keep what earlier starts wrote.
	test('refuses a DRAWIO_CONFIG_FILE that is not an absolute path', () =>
	{
		for (const file of ['drawio.json', './drawio.json', '../share/drawio.json', '~/drawio.json'])
		{
			const fsImpl = fakeFs({[path.posix.resolve(file)]: json({enforced: {enableAi: false}})});
			const {result, logged} = load({fs: fsImpl, env: {DRAWIO_CONFIG_FILE: file,
				DRAWIO_CONFIG: json({defaults: {zoomWheel: true}})}});

			assert.deepEqual(logged, ['Company configuration: DRAWIO_CONFIG_FILE: ' + file +
				' is ignored, it must be an absolute path'], file);
			assert.equal(result.incomplete, true, file);
			assert.deepEqual(result.enforced, {}, file);
			assert.deepEqual(result.defaults, {zoomWheel: true}, file);
			assert.deepEqual(result.decided, ['zoomWheel'], file);
			assert.deepEqual(result.files, [], file);
			assert.deepEqual(fsImpl.reads, [], file);
		}
	});

	test('strips a byte order mark', () =>
	{
		const {result, logged} = load({
			fs: fakeFs({[LINUX_FILE]: '\uFEFF' + json({enforced: {enableAi: false}})})
		});

		assert.deepEqual(result.enforced, {enableAi: false});
		assert.deepEqual(logged, []);
	});

	test('refuses files larger than the limit without reading them', () =>
	{
		const fsImpl = fakeFs({[LINUX_FILE]: {content: '{}', size: MAX_SIZE + 1}});
		const {result, logged} = load({fs: fsImpl});

		assert.deepEqual(result.defaults, {});
		assert.deepEqual(fsImpl.reads, []);
		assert.ok(logged[0].includes('larger than'));
	});

	test('refuses a machine file that root does not own', () =>
	{
		const fsImpl = fakeFs({[LINUX_FILE]: {content: json({enforced: {enableAi: false}}), uid: 1000}});
		const {result, logged} = load({fs: fsImpl});

		assert.deepEqual(result.enforced, {});
		assert.deepEqual(fsImpl.reads, []);
		assert.ok(logged[0].includes('is not owned by root'));
		assert.deepEqual(result.files, [LINUX_FILE]);
	});

	test('refuses a machine file in a folder that others may write', () =>
	{
		for (const dirs of [{'/etc/draw.io': {mode: 0o40777}}, {'/etc/draw.io': {mode: 0o40775, gid: 100}},
			{'/etc/draw.io': {uid: 1000}}, {'/etc': {mode: 0o40757}}])
		{
			const {result, logged} = load({
				fs: fakeFs({[LINUX_FILE]: json({enforced: {enableAi: false}})}, dirs)
			});

			assert.deepEqual(result.enforced, {}, JSON.stringify(dirs));
			assert.equal(logged.length, 1);
		}
	});

	test('refuses a machine file that its group or everyone may write', () =>
	{
		for (const mode of [0o100666, 0o100664])
		{
			const {result} = load({
				fs: fakeFs({[LINUX_FILE]: {content: json({enforced: {enableAi: false}}), mode, gid: 100}})
			});

			assert.deepEqual(result.enforced, {});
		}
	});

	test('accepts group write for group 0 and a sticky folder', () =>
	{
		const {result, logged} = load({
			fs: fakeFs({[LINUX_FILE]: {content: json({enforced: {enableAi: false}}), mode: 0o100664}},
				{'/etc/draw.io': {mode: 0o41777}})
		});

		assert.deepEqual(result.enforced, {enableAi: false});
		assert.deepEqual(logged, []);
	});

	// The check is of the real path: a link that changes after it must not
	// point the read at a file of a user
	test('reads the machine file by the real path that it checked', () =>
	{
		const real = '/opt/company/drawio/company-config.json';
		const mine = '/home/alice/company-config.json';
		const links = {[LINUX_FILE]: real};
		const fsImpl = fakeFs({[real]: json({enforced: {enableAi: false}}),
			[mine]: {content: json({enforced: {enableAi: true}}), uid: 1000}}, {}, links);
		const realpathSync = fsImpl.realpathSync;
		fsImpl.realpathSync = (file) =>
		{
			const result = realpathSync(file);
			links[LINUX_FILE] = mine;

			return result;
		};
		const {result, logged} = load({fs: fsImpl});

		assert.deepEqual(logged, []);
		assert.deepEqual(result.enforced, {enableAi: false});
		assert.deepEqual(fsImpl.reads, [real]);
		assert.deepEqual(result.files, [LINUX_FILE]);
	});

	test('reads the machine file of macOS', () =>
	{
		const {result} = load({
			platform: 'darwin',
			fs: fakeFs({[MAC_FILE]: json({enforced: {enableAi: false}})}),
			execFileSync: () => { throw new Error('no plutil without managed preferences'); }
		});

		assert.deepEqual(result.enforced, {enableAi: false});
	});

	test('never throws, even if the file system or the log does', () =>
	{
		const fsImpl = {
			statSync() { throw new TypeError('broken'); },
			existsSync() { throw new TypeError('broken'); },
			realpathSync() { throw new TypeError('broken'); },
			readFileSync() { throw new TypeError('broken'); }
		};

		for (const platform of ['linux', 'darwin', 'win32'])
		{
			const result = loadCompanyConfig({platform, env: {DRAWIO_CONFIG: '{', DRAWIO_CONFIG_FILE: '/x'},
				username: 'alice', fs: fsImpl, execFileSync() { throw new TypeError('broken'); },
				regExe: 'reg.exe', log() { throw new Error('log failed'); }});

			assert.deepEqual(result.defaults, {});
			assert.deepEqual(result.enforced, {});
		}
	});
});

describe('Windows policy', () =>
{
	const HKCU = 'HKCU\\SOFTWARE\\Policies\\JGraph\\draw.io';
	const HKLM = 'HKLM\\SOFTWARE\\Policies\\JGraph\\draw.io';

	function regOutput(key, values)
	{
		return '\r\n' + key.replace('HKCU', 'HKEY_CURRENT_USER').replace('HKLM', 'HKEY_LOCAL_MACHINE') +
			'\r\n' + values.map((v) => '    ' + v.join('    ') + '\r\n').join('') + '\r\n';
	}

	function reg(keys)
	{
		const calls = [];
		const exec = (file, args, opts) =>
		{
			calls.push({file, args, opts});

			if (!Object.prototype.hasOwnProperty.call(keys, args[1]))
			{
				const e = new Error('Command failed');
				e.status = 1;
				throw e;
			}

			return keys[args[1]];
		};

		return {exec, calls};
	}

	test('reads Config and ConfigFile, HKLM above HKCU and Config above ConfigFile', () =>
	{
		const file = 'C:\\ProgramData\\Corp\\drawio.json';
		const {exec, calls} = reg({
			[HKCU]: regOutput(HKCU, [['Config', 'REG_SZ', json({enforced: {enableAi: true, zoomWheel: true}})]]),
			[HKLM]: regOutput(HKLM, [
				['ConfigFile', 'REG_EXPAND_SZ', '%ProgramData%\\Corp\\drawio.json'],
				['Config', 'REG_SZ', json({defaults: {defaultGridSize: 30}})]])
		});
		const {result, logged} = load({
			platform: 'win32',
			env: {PROGRAMDATA: 'C:\\ProgramData'},
			execFileSync: exec,
			fs: fakeFs({[file]: json({enforced: {enableAi: false, defaultGridSize: 10}})})
		});

		assert.deepEqual(logged, []);
		assert.deepEqual(result.enforced, {zoomWheel: true, enableAi: false});
		assert.deepEqual(result.defaults, {defaultGridSize: 30});
		assert.deepEqual(calls.map((c) => c.args), [['query', HKCU], ['query', HKLM]]);
		assert.equal(calls[0].file, 'C:\\Windows\\System32\\reg.exe');
		assert.equal(calls[0].opts.windowsHide, true);
		assert.ok(calls[0].opts.timeout > 0);
		assert.ok(result.files.includes(file));
	});

	// A source that could not be read may name any key, and decides the keys
	// it names over every source below it
	test('decides only the keys that sources above every source that could not be read name', () =>
	{
		const file = 'C:\\ProgramData\\Corp\\drawio.json';
		const hkcu = regOutput(HKCU, [['ConfigFile', 'REG_SZ', file],
			['Config', 'REG_SZ', json({defaults: {zoomWheel: true}})]]);
		const hklm = regOutput(HKLM, [['Config', 'REG_SZ', json({enforced: {defaultGridSize: 10}})]]);
		const env = {DRAWIO_CONFIG: json({defaults: {enableAi: true, defaultGridSize: 20}})};
		const readable = fakeFs({[file]: json({defaults: {sidebarTitles: true}})});
		const missing = load({platform: 'win32', env, fs: fakeFs({}),
			execFileSync: reg({[HKCU]: hkcu, [HKLM]: hklm}).exec}).result;

		assert.equal(missing.incomplete, true);
		assert.deepEqual(missing.enforced, {defaultGridSize: 10});
		assert.deepEqual(missing.defaults, {enableAi: true, zoomWheel: true});
		assert.deepEqual(missing.decided.sort(), ['defaultGridSize', 'zoomWheel']);

		const hklmFails = (exe, args, opts) =>
		{
			if (args[1] === HKLM)
			{
				const e = new Error('timed out');
				e.status = null;
				throw e;
			}

			return reg({[HKCU]: hkcu}).exec(exe, args, opts);
		};

		assert.deepEqual(load({platform: 'win32', env, fs: readable, execFileSync: hklmFails}).result.decided, []);

		const complete = load({platform: 'win32', env, fs: readable,
			execFileSync: reg({[HKCU]: hkcu, [HKLM]: hklm}).exec}).result;

		assert.equal(complete.incomplete, false);
		assert.deepEqual(complete.decided.sort(), ['defaultGridSize', 'enableAi', 'sidebarTitles', 'zoomWheel']);
	});

	test('reads no machine file on Windows', () =>
	{
		const fsImpl = fakeFs({[LINUX_FILE]: json({enforced: {enableAi: false}})});
		const {result} = load({platform: 'win32', fs: fsImpl, execFileSync: reg({}).exec});

		assert.deepEqual(result.enforced, {});
		assert.deepEqual(result.files, []);
	});

	test('logs a policy that reg.exe cannot read, but not a missing key', () =>
	{
		const exec = () =>
		{
			const e = new Error('spawn failed');
			e.status = null;
			throw e;
		};
		const {logged} = load({platform: 'win32', execFileSync: exec});

		assert.equal(logged.length, 2);
		assert.ok(logged[0].includes('cannot read the policy'));
		assert.deepEqual(load({platform: 'win32', execFileSync: reg({}).exec}).logged, []);
	});

	test('refuses values with characters other than ASCII and other value types', () =>
	{
		const logged = [];
		const values = parseRegQuery(regOutput(HKLM, [
			['Config', 'REG_SZ', '{"defaults": {"defaultFonts": ["Z\xfcrich"]}}'],
			['ConfigFile', 'REG_MULTI_SZ', 'a\\0b'],
			['Other', 'REG_SZ', 'x']]), HKLM, {}, (msg) => logged.push(msg));

		assert.deepEqual(values, {});
		assert.equal(logged.length, 2);
		assert.ok(logged[0].includes('ASCII'));
		assert.ok(logged[1].includes('REG_SZ or REG_EXPAND_SZ'));
	});

	test('takes names without case, empty values as missing and keeps unknown variables', () =>
	{
		const values = parseRegQuery(regOutput(HKLM, [['configfile', 'REG_EXPAND_SZ', '%NOPE%\\%windir%\\a.json'],
			['CONFIG', 'REG_SZ']]), HKLM, {WINDIR: 'C:\\Windows'}, () => {});

		assert.deepEqual(values, {ConfigFile: '%NOPE%\\C:\\Windows\\a.json'});
	});

	test('keeps runs of spaces inside the JSON', () =>
	{
		const text = '{"defaults":    {"defaultGridSize":    10}}';
		const values = parseRegQuery(regOutput(HKLM, [['Config', 'REG_SZ', text]]), HKLM, {}, () => {});

		assert.deepEqual(values, {Config: text});
	});

	// Each was resolved against the working directory, which is the folder of
	// a diagram opened from Explorer: a relative path, one on the drive of the
	// working directory (\x), one in the working directory of a drive (C:x),
	// and a variable that is not set, which expansion keeps. A REG_SZ value is
	// not expanded. Refused as a source that cannot be read, below Config.
	test('refuses a ConfigFile that is not an absolute path or has a variable that is not set', () =>
	{
		for (const [type, value, problem] of [
			['REG_SZ', 'drawio.json', 'it must be an absolute path'],
			['REG_SZ', '..\\Corp\\drawio.json', 'it must be an absolute path'],
			['REG_SZ', '\\Corp\\drawio.json', 'it must be an absolute path'],
			['REG_SZ', '/Corp/drawio.json', 'it must be an absolute path'],
			['REG_SZ', 'C:drawio.json', 'it must be an absolute path'],
			['REG_EXPAND_SZ', '%CORP%\\drawio.json', '%CORP% was not expanded'],
			['REG_EXPAND_SZ', 'C:\\%CORP%\\drawio.json', '%CORP% was not expanded'],
			['REG_SZ', '%ProgramData%\\Corp\\drawio.json', '%ProgramData% was not expanded']])
		{
			const fsImpl = fakeFs({});
			const {result, logged} = load({
				platform: 'win32',
				env: {PROGRAMDATA: 'C:\\ProgramData'},
				fs: fsImpl,
				execFileSync: reg({[HKLM]: regOutput(HKLM, [['ConfigFile', type, value],
					['Config', 'REG_SZ', json({defaults: {zoomWheel: true}})]])}).exec
			});

			assert.deepEqual(logged, ['Company configuration: ' + HKLM + ' ConfigFile: ' + value +
				' is ignored, ' + problem], value);
			assert.equal(result.incomplete, true, value);
			assert.deepEqual(result.defaults, {zoomWheel: true}, value);
			assert.deepEqual(result.enforced, {}, value);
			assert.deepEqual(result.decided, ['zoomWheel'], value);
			assert.deepEqual(result.files, [], value);
			assert.deepEqual(fsImpl.reads, [], value);
		}

		for (const file of ['drawio.json', '\\Users\\alice\\drawio.json', '%APPDATA%\\drawio.json'])
		{
			const {result, logged} = load({platform: 'win32', env: {DRAWIO_CONFIG_FILE: file},
				execFileSync: reg({}).exec});

			assert.equal(logged.length, 1, file);
			assert.ok(logged[0].startsWith('Company configuration: DRAWIO_CONFIG_FILE: ' + file +
				' is ignored, '), logged[0]);
			assert.equal(result.incomplete, true, file);
		}
	});

	test('reads a ConfigFile whose variables are set, with either separator', () =>
	{
		const file = 'C:\\Corp\\drawio\\company-config.json';

		for (const [type, value] of [['REG_EXPAND_SZ', '%Corp%\\drawio\\company-config.json'],
			['REG_SZ', 'C:/Corp/drawio/company-config.json'],
			['REG_SZ', 'C:\\Corp\\old\\..\\drawio\\company-config.json']])
		{
			const {result, logged} = load({
				platform: 'win32',
				env: {CORP: 'C:\\Corp'},
				fs: fakeFs({[file]: json({enforced: {enableAi: false}})}),
				execFileSync: reg({[HKLM]: regOutput(HKLM, [['ConfigFile', type, value]])}).exec
			});

			assert.deepEqual(logged, [], value);
			assert.equal(result.incomplete, false, value);
			assert.deepEqual(result.enforced, {enableAi: false}, value);
			assert.deepEqual(result.files, [file], value);
		}
	});
});

describe('macOS managed preferences', () =>
{
	function plutil(plists)
	{
		const calls = [];
		const exec = (file, args) =>
		{
			calls.push([file, ...args]);

			return json(plists[args[args.length - 1]]);
		};

		return {exec, calls};
	}

	test('reads the machine above the user, Config as text or a dictionary', () =>
	{
		const {exec, calls} = plutil({
			[MANAGED_USER]: {Config: {enforced: {enableAi: true, zoomWheel: true}}, PayloadUUID: 'x'},
			[MANAGED]: {Config: json({enforced: {enableAi: false}})}
		});
		const {result, logged} = load({
			platform: 'darwin',
			execFileSync: exec,
			fs: fakeFs({[MANAGED_USER]: 'plist', [MANAGED]: 'plist'})
		});

		assert.deepEqual(logged, []);
		assert.deepEqual(result.enforced, {zoomWheel: true, enableAi: false});
		assert.deepEqual(calls, [
			['/usr/bin/plutil', '-convert', 'json', '-o', '-', MANAGED_USER],
			['/usr/bin/plutil', '-convert', 'json', '-o', '-', MANAGED]]);
	});

	test('reads ConfigFile below Config', () =>
	{
		const file = '/Volumes/Corp/drawio.json';
		const {exec} = plutil({[MANAGED]: {ConfigFile: file, Config: {defaults: {defaultGridSize: 40}}}});
		const {result} = load({
			platform: 'darwin',
			execFileSync: exec,
			fs: fakeFs({[MANAGED]: 'plist', [file]: {content: json({defaults: {defaultGridSize: 4,
				zoomWheel: false}}), uid: 501}})
		});

		assert.deepEqual(result.defaults, {defaultGridSize: 40, zoomWheel: false});
	});

	test('runs no plutil without managed preferences', () =>
	{
		const {exec, calls} = plutil({});
		load({platform: 'darwin', execFileSync: exec});

		assert.deepEqual(calls, []);
	});

	test('refuses managed preferences that root does not own', () =>
	{
		const {exec, calls} = plutil({[MANAGED]: {Config: {enforced: {enableAi: false}}}});
		const {result, logged} = load({
			platform: 'darwin',
			execFileSync: exec,
			fs: fakeFs({[MANAGED]: {content: 'plist', uid: 501}})
		});

		assert.deepEqual(result.enforced, {});
		assert.deepEqual(calls, []);
		assert.ok(logged[0].includes('is not owned by root'));
	});

	test('logs plutil errors and other content', () =>
	{
		const {logged} = load({
			platform: 'darwin',
			execFileSync: () => { throw new Error('plutil failed'); },
			fs: fakeFs({[MANAGED]: 'plist'})
		});

		assert.equal(logged.length, 1);
		assert.ok(logged[0].includes('plutil failed'));

		const {exec} = plutil({[MANAGED]: {Config: 42, ConfigFile: 7}});
		const second = load({platform: 'darwin', execFileSync: exec, fs: fakeFs({[MANAGED]: 'plist'})});

		assert.equal(second.logged.length, 2);
	});

	test('reads no user preferences for a user name with a slash', () =>
	{
		const {exec, calls} = plutil({});
		load({platform: 'darwin', username: '../x', execFileSync: exec,
			fs: fakeFs({'/Library/Managed Preferences/../x/com.jgraph.drawio.desktop.plist': 'plist'})});

		assert.deepEqual(calls, []);
	});

	test('converts the managed preferences of the real path that it checked', () =>
	{
		const real = '/var/db/ManagedPreferences/com.jgraph.drawio.desktop.plist';
		const {exec, calls} = plutil({[real]: {Config: {enforced: {enableAi: false}}}});
		const {result, logged} = load({platform: 'darwin', execFileSync: exec,
			fs: fakeFs({[real]: 'plist'}, {}, {[MANAGED]: real})});

		assert.deepEqual(logged, []);
		assert.deepEqual(result.enforced, {enableAi: false});
		assert.deepEqual(calls, [['/usr/bin/plutil', '-convert', 'json', '-o', '-', real]]);
	});
});

describe('isFullPath', () =>
{
	test('takes only paths that do not depend on the working directory', () =>
	{
		for (const file of ['C:\\Corp\\drawio.json', 'c:/Corp/drawio.json', '\\\\fs01\\drawio\\x.json',
			'//fs01/drawio/x.json', '\\\\?\\C:\\Corp\\x.json'])
		{
			assert.equal(isFullPath(file, 'win32'), true, file);
		}

		for (const file of ['drawio.json', '.\\drawio.json', '..\\drawio.json', '\\Corp\\drawio.json',
			'/Corp/drawio.json', 'C:drawio.json', 'C:', ''])
		{
			assert.equal(isFullPath(file, 'win32'), false, file);
		}

		for (const platform of ['linux', 'darwin'])
		{
			assert.equal(isFullPath('/etc/draw.io/company-config.json', platform), true, platform);

			for (const file of ['drawio.json', './drawio.json', '~/drawio.json', 'C:\\Corp\\drawio.json'])
			{
				assert.equal(isFullPath(file, platform), false, platform + ' ' + file);
			}
		}
	});
});

describe('checkRootOwned', () =>
{
	test('refuses a file that the current user owns', {skip: process.getuid == null || process.getuid() === 0}, () =>
	{
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'company-config-'));
		const file = path.join(dir, 'company-config.json');

		try
		{
			fs.writeFileSync(file, '{}');
			assert.match(checkRootOwned(file, fs), /is not owned by root$/);
		}
		finally
		{
			fs.rmSync(dir, {recursive: true, force: true});
		}
	});

	test('accepts a file of root in folders of root', {skip: process.platform === 'win32' ||
		!fs.existsSync('/etc/hostname') || fs.statSync('/etc/hostname').uid !== 0}, () =>
	{
		assert.equal(checkRootOwned('/etc/hostname', fs), null);
	});
});

describe('desktop settings', () =>
{
	const company = {defaults: {enableStoreBkp: false, enableSpellCheck: true},
		enforced: {isGoogleFontsEnabled: false, autoUpdate: false}};

	test('takes enforced, then the user, then the company default, then the built-in', () =>
	{
		assert.equal(getDesktopSetting(company, 'isGoogleFontsEnabled', true, true), false);
		assert.equal(getDesktopSetting(company, 'enableStoreBkp', true, true), true);
		assert.equal(getDesktopSetting(company, 'enableStoreBkp', undefined, true), false);
		assert.equal(getDesktopSetting(company, 'enableSpellCheck', null, false), true);
		assert.equal(getDesktopSetting({defaults: {}, enforced: {}}, 'enableSpellCheck', null, false), false);
		assert.equal(getDesktopSetting(null, 'enableSpellCheck', null, true), true);
	});

	test('knows enforced keys', () =>
	{
		assert.equal(isEnforced(company, 'autoUpdate'), true);
		assert.equal(isEnforced(company, 'enableStoreBkp'), false);
		assert.equal(isEnforced(null, 'autoUpdate'), false);
	});

	test('turns updates off from either section', () =>
	{
		assert.equal(isUpdateDisabled({defaults: {disableUpdate: true}, enforced: {}}), true);
		assert.equal(isUpdateDisabled({defaults: {}, enforced: {disableUpdate: true}}), true);
		assert.equal(isUpdateDisabled({defaults: {}, enforced: {disableUpdate: false}}), false);
		assert.equal(isUpdateDisabled(company), false);
	});

	test('leaves desktop settings out of the editor configuration', () =>
	{
		assert.deepEqual(getEditorLayer({defaults: {enableStoreBkp: false, defaultGridSize: 5},
			enforced: {autoUpdate: false, disableUpdate: true, enableAi: false}}),
			{defaults: {defaultGridSize: 5}, enforced: {enableAi: false}});
	});
});

// A source that is there but cannot be taken makes the configuration
// incomplete, so a start keeps what earlier starts wrote (company-storage.js)
describe('incomplete', () =>
{
	const file = '/mnt/share/drawio.json';

	test('is set for a named file that cannot be read, is not a file or is not JSON', () =>
	{
		const unreachable = fakeFs({});
		unreachable.statSync = (p) =>
		{
			const e = new Error('EHOSTDOWN: host is down, stat \'' + p + '\'');
			e.code = (p === file) ? 'EHOSTDOWN' : 'ENOENT';
			throw e;
		};

		for (const fsImpl of [fakeFs({}), unreachable, fakeFs({[file]: 'not json'}),
			fakeFs({[file]: {content: '{}', size: MAX_SIZE + 1}}), fakeFs({[file + '/x.json']: '{}'})])
		{
			const {result, logged} = load({env: {DRAWIO_CONFIG_FILE: file}, fs: fsImpl});

			assert.equal(result.incomplete, true, JSON.stringify(logged));
			assert.equal(logged.length, 1);
		}
	});

	test('is set for a machine file that root does not own, not for a missing one', () =>
	{
		assert.equal(load({}).result.incomplete, false);
		assert.equal(load({fs: fakeFs({[LINUX_FILE]: {content: '{}', uid: 1000}})}).result.incomplete, true);
		assert.equal(load({fs: fakeFs({[LINUX_FILE]: '{}'})}).result.incomplete, false);
	});

	test('is set for a policy reg.exe cannot read, not for a missing key', () =>
	{
		const exec = () =>
		{
			const e = new Error('timed out');
			e.status = null;
			throw e;
		};

		assert.equal(load({platform: 'win32', execFileSync: exec}).result.incomplete, true);
		assert.equal(load({platform: 'win32', execFileSync: () =>
		{
			const e = new Error('Command failed');
			e.status = 1;
			throw e;
		}}).result.incomplete, false);
	});

	// Text in a variable or a policy is there at every start: an error in it
	// is no reason to keep the values of earlier starts
	test('is not set for values that are read but wrong', () =>
	{
		const {result, logged} = load({env: {DRAWIO_CONFIG: '{broken', DRAWIO_CONFIG_FILE: file},
			fs: fakeFs({[file]: json({defaults: {unknownKey: 1}, enforced: []})})});

		assert.equal(result.incomplete, false);
		assert.equal(logged.length, 3);
	});

	// Else every save under it was refused as a company file
	test('names no folder in files', () =>
	{
		const folder = '/home/alice';
		const {result, logged} = load({env: {DRAWIO_CONFIG_FILE: folder},
			fs: fakeFs({[folder + '/diagram.drawio']: '<mxfile/>'})});

		assert.deepEqual(result.files, []);
		assert.ok(logged[0].includes('is not a file'));
	});
});

// Settings store that records what is written
function memoryStore(values = {})
{
	const calls = [];

	return {
		values, calls,
		get: (key) => values[key],
		set: (key, value) => { calls.push(['set', key]); values[key] = value; },
		delete: (key) => { calls.push(['delete', key]); delete values[key]; }
	};
}

describe('getTrustedUrls', () =>
{
	const complete = {defaults: {}, enforced: {}, files: [], incomplete: false};
	const incomplete = Object.assign({}, complete, {incomplete: true});

	test('keeps the paths of a start that read every source and adds them where one could not be read', () =>
	{
		const store = memoryStore();

		assert.deepEqual(getTrustedUrls(['/opt/a.xml', '/opt/b.xml'], complete, store), ['/opt/a.xml', '/opt/b.xml']);
		assert.deepEqual(store.values[TRUSTED_URLS_KEY], ['/opt/a.xml', '/opt/b.xml']);
		assert.deepEqual(getTrustedUrls(['/opt/c.xml', '/opt/a.xml'], incomplete, store),
			['/opt/c.xml', '/opt/a.xml', '/opt/b.xml']);
		assert.deepEqual(store.values[TRUSTED_URLS_KEY], ['/opt/a.xml', '/opt/b.xml']);

		// The same paths again write nothing
		getTrustedUrls(['/opt/a.xml', '/opt/b.xml'], complete, store);

		assert.deepEqual(store.calls, [['set', TRUSTED_URLS_KEY]]);
	});

	test('writes nothing without a company configuration, and removes the paths of one that is gone', () =>
	{
		const store = memoryStore({other: 1});

		assert.deepEqual(getTrustedUrls([], complete, store), []);
		assert.deepEqual(store.calls, []);

		store.values[TRUSTED_URLS_KEY] = ['/opt/a.xml'];

		assert.deepEqual(getTrustedUrls([], complete, store), []);
		assert.deepEqual(store.values, {other: 1});
		assert.deepEqual(getTrustedUrls([], incomplete, memoryStore()), []);
	});

	test('trusts the paths of this start without a store or when it fails', () =>
	{
		assert.deepEqual(getTrustedUrls(['/opt/a.xml'], incomplete, null), ['/opt/a.xml']);
		assert.deepEqual(getTrustedUrls(['/opt/a.xml'], complete,
			{get: () => { throw new Error('broken'); }}), ['/opt/a.xml']);
		assert.deepEqual(getTrustedUrls(['/opt/a.xml'], incomplete,
			memoryStore({[TRUSTED_URLS_KEY]: [5, '/opt/b.xml']})), ['/opt/a.xml', '/opt/b.xml']);
	});

	// The start keeps the company library in the configuration of the window
	// (company-storage.js), and must not ask the user about it
	test('lets a window read the libraries a start keeps without asking', async (t) =>
	{
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-company-trust-')));
		t.after(() => fs.rmSync(root, {recursive: true, force: true}));
		const library = path.join(root, 'network.xml');
		fs.writeFileSync(library, '<mxlibrary>[]</mxlibrary>');
		const id = 'S' + encodeURIComponent(library);
		const store = memoryStore({allowedConfigPathsMigrated: true});
		const asked = [];
		const urls = (company) => collectConfigPaths(Object.assign({},
			getEditorLayer(company).defaults, getEditorLayer(company).enforced));

		for (const company of [{defaults: {defaultCustomLibraries: [id]}, enforced: {}, incomplete: false},
			{defaults: {}, enforced: {}, incomplete: true}])
		{
			const grants = new ConfigPathGrants(fs, store, async (owner, entries) =>
			{
				asked.push(entries.map((e) => e.path));
				return false;
			});
			grants.trust(getTrustedUrls(urls(company), company, store));
			const page = vm.createContext({Editor: {config: {defaultCustomLibraries: [id]}}});
			const win = {executeJavaScript: async (script) => vm.runInContext(script, page)};
			grants.register(win);
			await grants.collect(win);

			assert.equal(await grants.isReadable(win, library), true);
		}

		assert.deepEqual(asked, []);
	});
});

// The settings the main process keeps follow the rule of the editor's keys in
// company-storage.js: a start that cannot read every source keeps, for the keys
// no source above the unreadable ones names, what the last start that read
// them all had, an enforced value still enforced
describe('keepDesktopSettings', () =>
{
	const KEY = DESKTOP_RECORD_KEY;

	test('keeps the desktop settings of a start that read every source, and only those', () =>
	{
		const store = memoryStore({other: 1, [KEY]: {defaults: {}, enforced: {autoUpdate: false}}});
		const company = {defaults: {enableStoreBkp: false, autoUpdate: true, defaultGridSize: 5},
			enforced: {disableUpdate: true, enableAi: false}, files: [], incomplete: false,
			decided: ['enableStoreBkp', 'autoUpdate', 'defaultGridSize', 'disableUpdate', 'enableAi']};

		assert.equal(keepDesktopSettings(company, store), company);
		assert.deepEqual(store.values, {other: 1, [KEY]: {defaults: {enableStoreBkp: false, autoUpdate: true},
			enforced: {disableUpdate: true}}});

		// The same values again write nothing
		keepDesktopSettings(company, store);

		assert.deepEqual(store.calls, [['set', KEY]]);
	});

	test('writes nothing without desktop settings, and removes the record of those that are gone', () =>
	{
		const store = memoryStore({other: 1});
		const editorOnly = {defaults: {defaultGridSize: 5}, enforced: {}, files: [], incomplete: false,
			decided: ['defaultGridSize']};

		for (const company of [editorOnly, {defaults: {}, enforced: {}, files: [], incomplete: false, decided: []}])
		{
			assert.equal(keepDesktopSettings(company, store), company);
		}

		assert.deepEqual(store.calls, []);

		store.values[KEY] = {defaults: {}, enforced: {autoUpdate: false}};
		keepDesktopSettings(editorOnly, store);

		assert.deepEqual(store.values, {other: 1});
	});

	test('keeps the value and the mode of each key no source above the unreadable ones names', () =>
	{
		const store = memoryStore({[KEY]: {defaults: {enableSpellCheck: true, isGoogleFontsEnabled: true},
			enforced: {autoUpdate: false, disableUpdate: true}}});
		// A source below the unreadable one turns autoUpdate on and enforces
		// isGoogleFontsEnabled and enableStoreBkp, one above it enforces enableSpellCheck
		const company = {defaults: {autoUpdate: true, defaultGridSize: 5},
			enforced: {isGoogleFontsEnabled: false, enableStoreBkp: false, enableSpellCheck: false},
			files: [], incomplete: true, decided: ['enableSpellCheck']};
		const before = JSON.stringify(company);
		const kept = keepDesktopSettings(company, store);

		assert.deepEqual(kept.enforced, {autoUpdate: false, disableUpdate: true, enableStoreBkp: false,
			enableSpellCheck: false});
		assert.deepEqual(kept.defaults, {isGoogleFontsEnabled: true, defaultGridSize: 5});
		assert.equal(kept.incomplete, true);
		assert.equal(kept.files, company.files);
		assert.deepEqual(kept.decided, company.decided);
		assert.equal(JSON.stringify(company), before);
		assert.deepEqual(store.calls, []);

		assert.equal(getDesktopSetting(kept, 'autoUpdate', true, true), false);
		assert.equal(isEnforced(kept, 'autoUpdate'), true);
		assert.equal(isUpdateDisabled(kept), true);
		assert.equal(getDesktopSetting(kept, 'isGoogleFontsEnabled', null, false), true);
		assert.equal(isEnforced(kept, 'isGoogleFontsEnabled'), false);
		assert.equal(getDesktopSetting(kept, 'enableSpellCheck', true, true), false);
	});

	test('takes the keys this start reads as decided where the configuration does not say which are', () =>
	{
		const store = memoryStore({[KEY]: {defaults: {}, enforced: {autoUpdate: false, enableStoreBkp: false}}});
		const kept = keepDesktopSettings({defaults: {autoUpdate: true}, enforced: {}, incomplete: true}, store);

		assert.deepEqual(kept.defaults, {autoUpdate: true});
		assert.deepEqual(kept.enforced, {enableStoreBkp: false});
	});

	test('takes only true and false of desktop keys from the record, and this start\'s values when the store fails', () =>
	{
		const company = {defaults: {autoUpdate: true}, enforced: {}, files: [], incomplete: true, decided: []};

		for (const record of [undefined, null, 'x', [], {defaults: [], enforced: 5},
			{defaults: {autoUpdate: 'false', defaultGridSize: 5}, enforced: {enableAi: false, unknownKey: true,
				enableSpellCheck: null}}])
		{
			assert.deepEqual(keepDesktopSettings(company, memoryStore({[KEY]: record})), company, JSON.stringify(record));
		}

		const complete = {defaults: {autoUpdate: true}, enforced: {}, files: [], incomplete: false, decided: ['autoUpdate']};

		assert.equal(keepDesktopSettings(company, null), company);
		assert.equal(keepDesktopSettings(company, {get: () => { throw new Error('broken'); }}), company);
		assert.equal(keepDesktopSettings(complete, {get: () => undefined, set: () => { throw new Error('full'); }}), complete);
		assert.equal(keepDesktopSettings(null, memoryStore()), null);
	});

	// The laptop of the administrator guide: a machine policy names a
	// ConfigFile on a share that enforces autoUpdate false, the user's own
	// DRAWIO_CONFIG turns it on as a default or is not there, and the user had
	// turned automatic updates on before
	test('keeps autoUpdate enforced off in electron.js at a start away from the share that enforces it', () =>
	{
		const SHARE = '\\\\fs01\\drawio\\company-config.json';
		const POLICY = 'HKLM\\SOFTWARE\\Policies\\JGraph\\draw.io';
		const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),
			'..', 'main', 'electron.js'), 'utf8');
		const code = [/^const companyConfig = [\s\S]*?;\n/m, /^const disableUpdate = [\s\S]*?;\n/m,
			/^function isAutoUpdateEnabled\(\)\n\{[\s\S]*?\n\}\n/m,
			/^function refuseManagedSetting\(e, key\)\n\{[\s\S]*?\n\}\n/m].map((pattern) =>
		{
			const match = pattern.exec(source);
			assert.ok(match != null, 'electron.js has no ' + pattern);

			return match[0];
		}).join('\n');

		// share is the content of the file, null where the share cannot be reached
		const start = (share, env, store) =>
		{
			const file = SHARE;
			const fsImpl = fakeFs((share != null) ? {[file]: share} : {});

			if (share == null)
			{
				fsImpl.statSync = (p) =>
				{
					const e = new Error('EHOSTDOWN: host is down, stat \'' + p + '\'');
					e.code = (p === file) ? 'EHOSTDOWN' : 'ENOENT';
					throw e;
				};
			}

			const execFileSync = (exe, args) =>
			{
				if (args[1] !== POLICY)
				{
					const e = new Error('Command failed');
					e.status = 1;
					throw e;
				}

				return '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\JGraph\\draw.io\r\n' +
					'    ConfigFile    REG_SZ    ' + SHARE + '\r\n\r\n';
			};

			return vm.runInNewContext('(function() {\n' + code + '\nreturn {companyConfig, disableUpdate, ' +
				'autoUpdate: isAutoUpdateEnabled(), refused: refuseManagedSetting(null, \'autoUpdate\')};\n})()', {
				process: {platform: 'win32', env, argv: []}, getUserName: () => 'alice', fs: fsImpl,
				execFileSync, getSystem32Path: (name) => 'C:\\Windows\\System32\\' + name,
				log: {error: () => {}}, store, loadCompanyConfig, keepDesktopSettings, getDesktopSetting,
				isEnforced, isUpdateDisabled, disUpPkg: () => false, BrowserWindow: {fromWebContents: () => null},
				dialog: {showMessageBox: () => Promise.resolve()}});
		};

		for (const env of [{}, {DRAWIO_CONFIG: json({defaults: {autoUpdate: true}})}])
		{
			const store = memoryStore({dontCheckUpdates: false});
			const online = start(json({enforced: {autoUpdate: false}}), env, store);

			assert.equal(online.companyConfig.incomplete, false);
			assert.deepEqual([online.autoUpdate, online.refused], [false, true]);

			const offline = start(null, env, store);

			assert.equal(offline.companyConfig.incomplete, true);
			assert.deepEqual([offline.autoUpdate, offline.refused], [false, true], 'away from the share ' + json(env));
			assert.equal(offline.disableUpdate, false);

			// Once the company lets go, the user's own value is back
			const lifted = start(json({}), env, store);

			assert.deepEqual([lifted.autoUpdate, lifted.refused], [true, false]);
			assert.equal(store.values.dontCheckUpdates, false);
		}
	});
});
