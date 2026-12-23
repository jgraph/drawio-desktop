// Without a company configuration everything behaves as in the releases before
// it: the user's settings and storage, the command-line flags and environment
// variables, portable installs, first starts and upgrades. The code of
// electron.js and the preload runs here as it is, next to the expressions of
// the release before [jgraph/drawio-desktop#2461] [jgraph/drawio-desktop#2607]
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import vm from 'vm';
import { loadCompanyConfig, getDesktopSetting, isEnforced, isUpdateDisabled, getEditorLayer,
	isEmptyCompanyConfig, keepDesktopSettings, EDITOR_KEYS, DESKTOP_KEYS } from '../main/company-config.js';
import { getCompanyReply } from '../main/company-storage.js';
import { collectConfigPaths, ConfigPathGrants } from '../main/config-paths.js';

const mainDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'main');
const electronSource = fs.readFileSync(path.join(mainDir, 'electron.js'), 'utf8');
const preloadSource = fs.readFileSync(path.join(mainDir, 'electron-preload.js'), 'utf8');

// The variables and flags the app read before, set as a user may have them
const EXISTING_ENV = {
	DRAWIO_ENV: 'dev',
	DRAWIO_DISABLE_UPDATE: 'true',
	DRAWIO_NO_SILENT_UPDATE: 'true',
	PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\draw.io.exe',
	APPIMAGE: '/home/alice/Applications/drawio.AppImage',
	SNAP: '/snap/drawio/current',
	NoDefaultCurrentDirectoryInExePath: '1',
	HOME: '/home/alice',
	APPDATA: 'C:\\Users\\alice\\AppData\\Roaming',
	PROGRAMDATA: 'C:\\ProgramData'
};

// A machine without any file: records what draw.io looks at
function emptyFs()
{
	const calls = [];
	const missing = (name) => (file) =>
	{
		calls.push([name, file]);
		const e = new Error('ENOENT: no such file or directory, \'' + file + '\'');
		e.code = 'ENOENT';
		throw e;
	};

	return {
		calls,
		statSync: missing('statSync'),
		lstatSync: missing('lstatSync'),
		realpathSync: missing('realpathSync'),
		readFileSync: missing('readFileSync'),
		existsSync: (file) =>
		{
			calls.push(['existsSync', file]);
			return false;
		}
	};
}

// reg.exe on a machine without the policy key: exit code 1
function regWithoutPolicy()
{
	const calls = [];
	const exec = (file, args, opts) =>
	{
		calls.push({file, args, opts});
		const e = new Error('Command failed: ' + file + ' ' + args.join(' '));
		e.status = 1;
		throw e;
	};

	return {exec, calls};
}

function loadNothing(platform, env)
{
	const fsImpl = emptyFs();
	const reg = regWithoutPolicy();
	const logged = [];
	const result = loadCompanyConfig({platform, env, username: 'alice', fs: fsImpl,
		execFileSync: reg.exec, regExe: 'C:\\Windows\\System32\\reg.exe',
		log: (msg) => logged.push(msg)});

	return {result, logged, fsCalls: fsImpl.calls, regCalls: reg.calls};
}

// Runs the statements of electron.js that pattern finds, in a context of the
// given globals, and returns the values of names
function runElectronCode(patterns, names, globals)
{
	const code = patterns.map((pattern) =>
	{
		const match = pattern.exec(electronSource);
		assert.ok(match != null, 'electron.js has no ' + pattern);

		return match[0];
	}).join('\n');

	return vm.runInNewContext('(function() {\n' + code + '\nreturn {' + names.join(', ') +
		'};\n})()', globals);
}

const SETTING_PATTERNS = [
	/^const disableUpdate = [\s\S]*?;\n/m,
	/^let enableSpellCheck = [\s\S]*?;\n/m,
	/^let enableStoreBkp = [\s\S]*?;\n/m,
	/^let isGoogleFontsEnabled = [\s\S]*?;\n/m,
	/^function isAutoUpdateEnabled\(\)\n\{[\s\S]*?\n\}\n/m,
	/^function refuseManagedSetting\(e, key\)\n\{[\s\S]*?\n\}\n/m
];

// The expressions of the release before the company configuration
function settingsBefore({store, isMac, env, argv, packageDisabled})
{
	let enableSpellCheck = store != null ? store.get('enableSpellCheck') : false;
	enableSpellCheck = enableSpellCheck != null ? enableSpellCheck : isMac;
	const enableStoreBkp = store != null ? (store.get('enableStoreBkp') != null ?
		store.get('enableStoreBkp') : true) : false;
	const isGoogleFontsEnabled = store != null ? (store.get('isGoogleFontsEnabled') != null ?
		store.get('isGoogleFontsEnabled') : false) : false;
	const autoUpdate = store == null || store.get('dontCheckUpdates') !== true;
	const disableUpdate = packageDisabled || env.DRAWIO_DISABLE_UPDATE === 'true' ||
		argv.indexOf('--disable-update') !== -1;

	return {disableUpdate, enableSpellCheck, enableStoreBkp, isGoogleFontsEnabled, autoUpdate};
}

function settingsNow({store, isMac, env, argv, packageDisabled}, company)
{
	const dialogs = [];
	const values = runElectronCode(SETTING_PATTERNS, ['disableUpdate', 'enableSpellCheck',
		'enableStoreBkp', 'isGoogleFontsEnabled', 'isAutoUpdateEnabled', 'refuseManagedSetting'], {
		store, isMac, companyConfig: company, process: {env, argv},
		disUpPkg: () => packageDisabled,
		getDesktopSetting, isEnforced, isUpdateDisabled,
		BrowserWindow: {fromWebContents: () => null},
		dialog: {showMessageBox: (options) => { dialogs.push(options); return Promise.resolve(); }}
	});
	const refused = [...DESKTOP_KEYS].filter((key) => values.refuseManagedSetting(null, key));

	return {
		settings: {disableUpdate: values.disableUpdate, enableSpellCheck: values.enableSpellCheck,
			enableStoreBkp: values.enableStoreBkp, isGoogleFontsEnabled: values.isGoogleFontsEnabled,
			autoUpdate: values.isAutoUpdateEnabled()},
		refused, dialogs
	};
}

const STORE_VALUES = [undefined, null, true, false, 'true', 'false', '', 0, 1, {}];
const STORE_KEYS = ['enableSpellCheck', 'enableStoreBkp', 'isGoogleFontsEnabled', 'dontCheckUpdates'];

// Stores with every value under every key, a different one for each key, and
// no store at all (the settings could not be read)
function storeCases()
{
	const cases = [null];

	for (let i = 0; i < STORE_VALUES.length; i++)
	{
		const values = {};

		STORE_KEYS.forEach((key, k) =>
		{
			const value = STORE_VALUES[(i + k) % STORE_VALUES.length];

			if (value !== undefined)
			{
				values[key] = value;
			}
		});

		cases.push({values, get: (key) => values[key]});
	}

	return cases;
}

// window.localStorage that records what is written
function storage(items)
{
	const values = Object.assign({}, items);
	const writes = [];

	return {
		values, writes,
		getItem: (key) => Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null,
		setItem: (key, value) => { writes.push(['setItem', key]); values[key] = String(value); },
		removeItem: (key) => { writes.push(['removeItem', key]); delete values[key]; }
	};
}

// Runs the preload with a fake electron module. main answers sendSync as
// electron.js does
function runPreload(items, argv, company)
{
	const localStorage = storage(items);
	const exposed = {};
	const sync = [];
	const sent = [];
	const listeners = [];
	const errors = [];
	const electron = {
		contextBridge: {exposeInMainWorld: (name, api) => { exposed[name] = api; }},
		ipcRenderer: {
			sendSync: (channel, current) =>
			{
				sync.push(channel);
				return getCompanyReply(current, company, (msg) => errors.push(msg));
			},
			send: (channel) => sent.push(channel),
			on: (channel) => listeners.push(channel),
			once: (channel) => listeners.push(channel)
		}
	};

	vm.runInNewContext(preloadSource, {
		require: (name) =>
		{
			assert.equal(name, 'electron');
			return electron;
		},
		process: {argv: ['electron'].concat(argv), type: 'renderer', versions: {electron: '44.0.0'}},
		window: {localStorage, navigation: {addEventListener: (type) => listeners.push('navigation:' + type)}},
		console: {error: (...args) => errors.push(args.join(' '))}
	});

	return {localStorage, exposed, sync, sent, listeners, errors};
}

const NO_COMPANY = {defaults: {}, enforced: {}, files: [], incomplete: false, decided: []};

describe('without a company configuration', () =>
{
	test('reads nothing, logs nothing and names no file on Linux and macOS', () =>
	{
		for (const platform of ['linux', 'darwin'])
		{
			for (const env of [{}, EXISTING_ENV, Object.assign({DRAWIO_CONFIG: '',
				DRAWIO_CONFIG_FILE: ''}, EXISTING_ENV)])
			{
				const {result, logged, fsCalls, regCalls} = loadNothing(platform, env);

				assert.deepEqual(result, NO_COMPANY, platform);
				assert.deepEqual(logged, []);
				assert.deepEqual(regCalls, []);
				assert.ok(fsCalls.every(([name]) => name === 'statSync' || name === 'existsSync'),
					JSON.stringify(fsCalls));
			}
		}
	});

	test('only queries the two policy keys on Windows, without writing or logging', () =>
	{
		for (const env of [{}, EXISTING_ENV])
		{
			const {result, logged, fsCalls, regCalls} = loadNothing('win32', env);

			assert.deepEqual(result, NO_COMPANY);
			assert.deepEqual(logged, []);
			assert.deepEqual(fsCalls, []);
			assert.deepEqual(regCalls.map((c) => [c.file, c.args]), [
				['C:\\Windows\\System32\\reg.exe', ['query', 'HKCU\\SOFTWARE\\Policies\\JGraph\\draw.io']],
				['C:\\Windows\\System32\\reg.exe', ['query', 'HKLM\\SOFTWARE\\Policies\\JGraph\\draw.io']]]);

			for (const call of regCalls)
			{
				assert.equal(call.opts.windowsHide, true);
				assert.ok(call.opts.timeout > 0 && call.opts.timeout <= 5000);
			}
		}
	});

	test('enforces, disables and trusts nothing', () =>
	{
		assert.equal(isEmptyCompanyConfig(NO_COMPANY), true);
		assert.equal(isUpdateDisabled(NO_COMPANY), false);
		assert.deepEqual(getEditorLayer(NO_COMPANY), {defaults: {}, enforced: {}});
		assert.deepEqual(collectConfigPaths({}), []);

		for (const key of [...DESKTOP_KEYS, ...EDITOR_KEYS])
		{
			assert.equal(isEnforced(NO_COMPANY, key), false, key);
		}
	});

	test('keeps no desktop settings in the store', () =>
	{
		for (const store of storeCases())
		{
			const writes = [];
			const recording = (store != null) ? Object.assign({}, store, {
				set: (key) => writes.push(['set', key]),
				delete: (key) => writes.push(['delete', key])}) : null;

			for (const platform of ['linux', 'darwin', 'win32'])
			{
				assert.deepEqual(keepDesktopSettings(loadNothing(platform, {}).result, recording), NO_COMPANY);
			}

			assert.deepEqual(writes, []);
		}
	});

	test('gives the desktop settings of electron.js the values of the release before', () =>
	{
		const argvs = [[], ['--disable-update'], ['--no-silent-update', 'file.drawio']];
		const envs = [{}, EXISTING_ENV, {DRAWIO_DISABLE_UPDATE: 'false'}];
		let cases = 0;

		for (const store of storeCases())
		{
			for (const isMac of [false, true])
			{
				for (const argv of argvs)
				{
					for (const env of envs)
					{
						for (const packageDisabled of [false, true])
						{
							const input = {store, isMac, env, argv, packageDisabled};
							const now = settingsNow(input, NO_COMPANY);

							assert.deepEqual(now.settings, settingsBefore(input),
								JSON.stringify({store: store && store.values, isMac, env, argv, packageDisabled}));
							assert.deepEqual(now.refused, []);
							assert.deepEqual(now.dialogs, []);
							cases++;
						}
					}
				}
			}
		}

		assert.equal(cases, 11 * 2 * 3 * 3 * 2);
	});

	test('answers every window with null, so the preload writes nothing', () =>
	{
		const states = [{}, {configuration: null, record: null, settings: null},
			{configuration: '{"defaultGridSize":20}', record: null, settings: '{"customLibraries":["L.scratchpad"]}'},
			{configuration: 'not json', record: null, settings: 'not json'},
			{configuration: 42, record: undefined, settings: {}}];

		for (const current of [...states, null, undefined, 'text', 1])
		{
			const errors = [];

			assert.equal(getCompanyReply(current, NO_COMPANY, (msg) => errors.push(msg)), null);
			assert.deepEqual(errors, []);
		}
	});

	describe('preload', () =>
	{
		const USER_CONFIG = JSON.stringify({defaultGridSize: 20, defaultAdaptiveColors: 'simple'});
		const SETTINGS = JSON.stringify({customLibraries: ['L.scratchpad', 'Uhttps%3A%2F%2Fexample.com%2Flib.xml'],
			language: 'de'});

		function assertUnchangedApi(run)
		{
			assert.deepEqual(Object.keys(run.exposed).sort(), ['electron', 'process']);
			assert.deepEqual(Object.keys(run.exposed.electron).sort(), ['companyConfig', 'exportDiagram',
				'listenOnce', 'registerMsgListener', 'request', 'sendMessage']);
			assert.equal(run.exposed.electron.companyConfig, null);
			assert.deepEqual(Object.keys(run.exposed.process).sort(), ['type', 'versions']);
			assert.deepEqual(run.sync, ['companyConfiguration']);
			assert.deepEqual(run.sent, []);
			assert.deepEqual(run.listeners, ['navigation:navigate', 'mainResp', 'fileChanged']);
		}

		test('seeds defaultAdaptiveColors on a first start and writes nothing else', () =>
		{
			const run = runPreload({}, ['--initial-adaptive-colors=auto'], NO_COMPANY);

			assertUnchangedApi(run);
			assert.deepEqual(run.localStorage.writes, [['setItem', '.configuration']]);
			assert.deepEqual(run.localStorage.values, {'.configuration': '{"defaultAdaptiveColors":"auto"}'});
			assert.deepEqual(run.errors, []);
		});

		test('keeps the storage of an upgrade from the release before', () =>
		{
			const items = {'.configuration': JSON.stringify({defaultGridSize: 20}), '.drawio-config': SETTINGS,
				'.scratchpad': '<mxlibrary>[]</mxlibrary>'};
			const run = runPreload(items, ['--initial-adaptive-colors=simple'], NO_COMPANY);

			assertUnchangedApi(run);
			assert.deepEqual(run.localStorage.writes, [['setItem', '.configuration']]);
			assert.deepEqual(run.localStorage.values, Object.assign({}, items,
				{'.configuration': USER_CONFIG}));
		});

		test('writes nothing on later starts, with any storage', () =>
		{
			const cases = [
				{},
				{'.configuration': USER_CONFIG, '.drawio-config': SETTINGS},
				{'.configuration': 'not json', '.drawio-config': 'not json'},
				{'.configuration': '[]', '.drawio-config': '{"customLibraries":"x"}'}
			];

			for (const items of cases)
			{
				for (const argv of [[], ['--initial-adaptive-colors=simple']])
				{
					const run = runPreload(items, argv, NO_COMPANY);

					assertUnchangedApi(run);

					// The seeding writes only where defaultAdaptiveColors is missing, as before
					const seeds = argv.length > 0 && items['.configuration'] !== USER_CONFIG &&
						items['.configuration'] !== 'not json';
					assert.deepEqual(run.localStorage.writes, seeds ? [['setItem', '.configuration']] : [],
						JSON.stringify({items, argv}));

					if (!seeds)
					{
						assert.deepEqual(run.localStorage.values, items);
					}
				}
			}
		});
	});

	test('makes the same configured paths readable after an empty trust', async (t) =>
	{
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-compat-')));
		t.after(() => fs.rmSync(root, {recursive: true, force: true}));
		const [library, other, secret] = ['library.xml', 'other.xml', 'secret.json'].map((name) =>
		{
			const file = path.join(root, name);
			fs.writeFileSync(file, '<mxlibrary>[]</mxlibrary>');
			return file;
		});
		const config = (...files) => ({libraries: [{entries: [{id: 'local',
			libs: files.map((f) => ({url: pathToFileURL(f).href}))}]}]});

		// A first launch that adopts, a later one that asks, and one without a store
		async function scenario(emptyTrust)
		{
			const transcript = [];

			for (const [store, answer, configs] of [
				[{}, false, [config(library), config(library, other)]],
				[{allowedConfigPathsMigrated: true, allowedConfigPaths: [library]}, true, [config(other, library), {}]],
				[null, false, [config(library), config(other)]]])
			{
				const values = store;
				const grants = new ConfigPathGrants(fs, (values == null) ? null :
					{get: (key) => values[key], set: (key, value) => { values[key] = value; }},
				async (owner, entries) =>
				{
					transcript.push(['asked', entries.map((e) => e.path)]);
					return answer;
				});

				if (emptyTrust)
				{
					grants.trust(collectConfigPaths({}));
				}

				for (const windowConfig of configs)
				{
					const page = vm.createContext({Editor: {config: windowConfig}});
					const win = {executeJavaScript: async (script) => vm.runInContext(script, page)};
					grants.register(win);
					await grants.collect(win);

					for (const file of [library, other, secret])
					{
						transcript.push([path.basename(file), await grants.isReadable(win, file)]);
					}
				}

				transcript.push(['store', JSON.stringify(values)]);
			}

			return transcript;
		}

		const transcript = await scenario(true);
		const readable = (l, o, s) => [['library.xml', l], ['other.xml', o], ['secret.json', s]];
		const short = transcript.map((e) => (e[0] === 'asked') ? ['asked', e[1].map((f) => path.basename(f))] :
			((e[0] === 'store') ? ['store', JSON.parse(e[1] || 'null')] : e));

		// As in the release before: the first launch adopts, a new path is asked
		// for, a refused one stays unreadable, without a store nothing is kept
		assert.deepEqual(short, [
			...readable(true, false, false), ['asked', ['other.xml']], ...readable(true, false, false),
			['store', {allowedConfigPaths: [library], allowedConfigPathsMigrated: true}],
			['asked', ['other.xml']], ...readable(true, true, false), ...readable(false, false, false),
			['store', {allowedConfigPathsMigrated: true, allowedConfigPaths: [library, other]}],
			['asked', ['library.xml']], ...readable(false, false, false),
			['asked', ['other.xml']], ...readable(false, false, false),
			['store', null]]);
		assert.deepEqual(transcript, await scenario(false));
	});
});

// The seed above is the built-in default of a first start, below the company:
// seeded first, it counted as the user's own value, so a company default for
// the key never applied on a new install
describe('the defaultAdaptiveColors seed next to a company configuration', () =>
{
	const company = (layer) => Object.assign({defaults: {}, enforced: {}, files: []}, layer);
	const adaptiveColors = (run) => JSON.parse(run.localStorage.values['.configuration']).defaultAdaptiveColors;

	test('leaves the key to a company default on a first start', () =>
	{
		for (const mode of ['auto', 'simple'])
		{
			const first = runPreload({}, ['--initial-adaptive-colors=' + mode],
				company({defaults: {defaultAdaptiveColors: 'none'}}));

			assert.equal(adaptiveColors(first), 'none', mode);
			assert.deepEqual(first.errors, []);

			// It follows the company while the user leaves it as written
			const next = runPreload(first.localStorage.values, [],
				company({defaults: {defaultAdaptiveColors: 'simple'}}));

			assert.equal(adaptiveColors(next), 'simple', mode);
		}
	});

	test('still seeds where the company does not name the key', () =>
	{
		const run = runPreload({}, ['--initial-adaptive-colors=auto'],
			company({defaults: {defaultGridSize: 20}}));

		assert.deepEqual(JSON.parse(run.localStorage.values['.configuration']),
			{defaultGridSize: 20, defaultAdaptiveColors: 'auto'});
	});

	test('keeps a value the user set before, under a company default', () =>
	{
		const run = runPreload({'.configuration': JSON.stringify({defaultAdaptiveColors: 'simple'})},
			['--initial-adaptive-colors=simple'], company({defaults: {defaultAdaptiveColors: 'none'}}));

		assert.equal(adaptiveColors(run), 'simple');
	});
});
