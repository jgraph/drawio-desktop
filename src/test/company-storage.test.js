// Unit tests for writing the company configuration into the renderer's storage —
// exercises src/main/company-storage.js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyCompanyConfiguration, getCompanyReply } from '../main/company-storage.js';
import { loadCompanyConfig } from '../main/company-config.js';
import path from 'path';

// localStorage as a plain object of strings, changed like the preload does
function start(storage, company)
{
	const result = applyCompanyConfiguration({
		configuration: storage['.configuration'] ?? null,
		record: storage['.configuration-company'] ?? null,
		settings: storage['.drawio-config'] ?? null
	}, Object.assign({defaults: {}, enforced: {}}, company));
	const items = {configuration: '.configuration', record: '.configuration-company',
		settings: '.drawio-config'};

	for (const name of Object.keys(items))
	{
		if (result[name] === null)
		{
			delete storage[items[name]];
		}
		else if (result[name] !== undefined)
		{
			storage[items[name]] = result[name];
		}
	}

	return result;
}

function config(storage)
{
	return (storage['.configuration'] != null) ? JSON.parse(storage['.configuration']) : null;
}

function libraries(storage)
{
	return JSON.parse(storage['.drawio-config']).customLibraries;
}

function unchanged(result)
{
	return result.configuration === undefined && result.record === undefined &&
		result.settings === undefined;
}

describe('company defaults', () =>
{
	test('are written where the user has no value', () =>
	{
		const storage = {'.configuration': JSON.stringify({defaultGridSize: 5})};
		start(storage, {defaults: {defaultGridSize: 20, zoomWheel: true}});

		assert.deepEqual(config(storage), {defaultGridSize: 5, zoomWheel: true});
	});

	test('create the configuration if there is none', () =>
	{
		const storage = {};
		start(storage, {defaults: {zoomWheel: true}});

		assert.deepEqual(config(storage), {zoomWheel: true});
	});

	test('change nothing on the next start', () =>
	{
		const storage = {};
		const company = {defaults: {zoomWheel: true, sidebarWidth: 300}};
		start(storage, company);

		assert.equal(unchanged(start(storage, company)), true);
	});

	test('follow the company while the user leaves them as written', () =>
	{
		const storage = {};
		start(storage, {defaults: {sidebarWidth: 300, defaultColors: ['FF0000', '00FF00']}});
		start(storage, {defaults: {sidebarWidth: 250, defaultColors: ['0000FF']}});

		assert.deepEqual(config(storage), {sidebarWidth: 250, defaultColors: ['0000FF']});
	});

	test('stay as the user changed them', () =>
	{
		const storage = {};
		start(storage, {defaults: {sidebarWidth: 300}});
		const user = config(storage);
		user.sidebarWidth = 400;
		storage['.configuration'] = JSON.stringify(user);
		start(storage, {defaults: {sidebarWidth: 250}});

		assert.deepEqual(config(storage), {sidebarWidth: 400});

		start(storage, {});

		assert.deepEqual(config(storage), {sidebarWidth: 400});
	});

	test('compare objects without the order of their keys', () =>
	{
		const storage = {};
		start(storage, {defaults: {defaultVertexStyle: {fillColor: '#fff', strokeColor: '#000'}}});
		storage['.configuration'] = JSON.stringify({defaultVertexStyle: {strokeColor: '#000', fillColor: '#fff'}});
		start(storage, {defaults: {defaultVertexStyle: {fillColor: '#eee'}}});

		assert.deepEqual(config(storage), {defaultVertexStyle: {fillColor: '#eee'}});
	});

	test('are removed with the company configuration, and the user values stay', () =>
	{
		const storage = {'.configuration': JSON.stringify({defaultGridSize: 5})};
		start(storage, {defaults: {zoomWheel: true}, enforced: {enableAi: false}});
		const result = start(storage, {});

		assert.deepEqual(config(storage), {defaultGridSize: 5});
		assert.equal(result.record, null);
		assert.equal(storage['.configuration-company'], undefined);
	});

	test('leave no configuration behind that only they made', () =>
	{
		const storage = {};
		start(storage, {defaults: {zoomWheel: true}});
		start(storage, {});

		assert.deepEqual(storage, {});
	});
});

describe('enforced values', () =>
{
	test('replace the user value, which comes back when they are no longer enforced', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true, defaultGridSize: 5})};
		start(storage, {enforced: {enableAi: false}});

		assert.deepEqual(config(storage), {enableAi: false, defaultGridSize: 5});

		start(storage, {enforced: {enableAi: false}});
		start(storage, {});

		assert.deepEqual(config(storage), {enableAi: true, defaultGridSize: 5});
	});

	test('are written again when the user changes them', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true})};
		start(storage, {enforced: {enableAi: false}});
		storage['.configuration'] = JSON.stringify({enableAi: 'changed'});
		start(storage, {enforced: {enableAi: false}});

		assert.deepEqual(config(storage), {enableAi: false});

		start(storage, {});

		assert.deepEqual(config(storage), {enableAi: 'changed'});
	});

	test('are written again when the user removes them', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true})};
		start(storage, {enforced: {enableAi: false}});
		storage['.configuration'] = JSON.stringify({});
		start(storage, {enforced: {enableAi: false}});

		assert.deepEqual(config(storage), {enableAi: false});

		start(storage, {});

		assert.deepEqual(config(storage), {enableAi: true});
	});

	test('leave nothing behind where the user had no value', () =>
	{
		const storage = {'.configuration': JSON.stringify({defaultGridSize: 5})};
		start(storage, {enforced: {enableAi: false}});
		start(storage, {});

		assert.deepEqual(config(storage), {defaultGridSize: 5});
	});

	test('give the user value back, not the company default, when they become a default', () =>
	{
		const storage = {'.configuration': JSON.stringify({sidebarWidth: 400})};
		start(storage, {enforced: {sidebarWidth: 200}});
		start(storage, {defaults: {sidebarWidth: 300}});

		assert.deepEqual(config(storage), {sidebarWidth: 400});
	});

	test('become the company default where the user had no value', () =>
	{
		const storage = {};
		start(storage, {enforced: {sidebarWidth: 200}});
		start(storage, {defaults: {sidebarWidth: 300}});

		assert.deepEqual(config(storage), {sidebarWidth: 300});

		start(storage, {defaults: {sidebarWidth: 350}});

		assert.deepEqual(config(storage), {sidebarWidth: 350});
	});

	test('replace a user value equal to the company default', () =>
	{
		const storage = {'.configuration': JSON.stringify({sidebarWidth: 300})};
		start(storage, {defaults: {sidebarWidth: 300}});
		start(storage, {enforced: {sidebarWidth: 200}});
		start(storage, {});

		assert.deepEqual(config(storage), {sidebarWidth: 300});
	});
});

describe('bad storage', () =>
{
	test('leaves a configuration that is not a JSON object as it is', () =>
	{
		for (const text of ['{broken', '[1, 2]', '"text"'])
		{
			const storage = {'.configuration': text};
			const result = start(storage, {enforced: {enableAi: false}});

			assert.equal(result.invalidConfiguration, true);
			assert.equal(storage['.configuration'], text);
		}
	});

	test('keeps the record while the configuration is broken', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true})};
		start(storage, {enforced: {enableAi: false}});
		const record = storage['.configuration-company'];
		storage['.configuration'] = '{broken';
		start(storage, {enforced: {enableAi: false}});

		assert.equal(storage['.configuration-company'], record);
	});

	test('takes a broken record as none', () =>
	{
		for (const record of ['{broken', '[]', JSON.stringify({applied: 1, overridden: [], libraries: 'x'})])
		{
			const storage = {'.configuration': JSON.stringify({sidebarWidth: 400}),
				'.configuration-company': record};
			start(storage, {defaults: {sidebarWidth: 300, zoomWheel: true}});

			assert.deepEqual(config(storage), {sidebarWidth: 400, zoomWheel: true});
		}
	});

	test('pollutes no prototype from the record', () =>
	{
		const storage = {'.configuration': '{}', '.configuration-company':
			'{"applied": {"__proto__": {"polluted": true}}, "overridden": {"__proto__": {"polluted": true}}}'};
		start(storage, {});

		assert.equal({}.polluted, undefined);
		assert.equal(config(storage).polluted, undefined);
	});
});

describe('company libraries', () =>
{
	const A = 'Sfile%3A%2F%2F%2Fshare%2Fa.xml';
	const B = 'Uhttps%3A%2F%2Fexample.com%2Fb.xml';
	const MINE = 'Sfile%3A%2F%2F%2Fhome%2Fu%2Fmine.xml';

	function settings(libs)
	{
		return JSON.stringify({language: '', customLibraries: libs});
	}

	test('are opened once as defaults, and stay closed when the user closes them', () =>
	{
		const storage = {'.drawio-config': settings([MINE])};
		const company = {defaults: {defaultCustomLibraries: [A, B]}};
		start(storage, company);

		assert.deepEqual(libraries(storage), [MINE, A, B]);
		assert.deepEqual(config(storage), {defaultCustomLibraries: [A, B]});

		storage['.drawio-config'] = settings([MINE, B]);

		assert.equal(start(storage, company).settings, undefined);
		assert.deepEqual(libraries(storage), [MINE, B]);
	});

	test('are opened again whenever the user closes them if enforced', () =>
	{
		const storage = {'.drawio-config': settings([MINE])};
		const company = {enforced: {defaultCustomLibraries: [A]}};
		start(storage, company);
		storage['.drawio-config'] = settings([MINE]);
		start(storage, company);

		assert.deepEqual(libraries(storage), [MINE, A]);
	});

	test('are opened when newly named', () =>
	{
		const storage = {'.drawio-config': settings([])};
		start(storage, {defaults: {defaultCustomLibraries: [A]}});
		start(storage, {defaults: {defaultCustomLibraries: [A, B]}});

		assert.deepEqual(libraries(storage), [A, B]);
	});

	test('are closed when the company removes them, the user libraries stay', () =>
	{
		const storage = {'.drawio-config': settings([MINE, B])};
		start(storage, {defaults: {defaultCustomLibraries: [A, B]}});

		assert.deepEqual(libraries(storage), [MINE, B, A]);

		start(storage, {});

		assert.deepEqual(libraries(storage), [MINE, B]);
		assert.equal(storage['.configuration-company'], undefined);
	});

	test('are not created in settings that the web app has not made yet', () =>
	{
		const storage = {};
		start(storage, {defaults: {defaultCustomLibraries: [A]}});

		assert.equal(storage['.drawio-config'], undefined);
		assert.deepEqual(config(storage), {defaultCustomLibraries: [A]});

		// The web app creates the settings from the configuration
		storage['.drawio-config'] = settings([A]);
		start(storage, {});

		assert.deepEqual(libraries(storage), []);
	});

	test('leave settings that are not JSON as they are', () =>
	{
		const storage = {'.drawio-config': '{broken'};
		const result = start(storage, {enforced: {defaultCustomLibraries: [A]}});

		assert.equal(result.settings, undefined);
		assert.equal(storage['.drawio-config'], '{broken');
	});
});

describe('getCompanyReply', () =>
{
	const company = {defaults: {defaultGridSize: 20, enableSpellCheck: true},
		enforced: {enableAi: false, autoUpdate: false}, files: ['/etc/draw.io/company-config.json']};

	test('writes the editor keys only and passes both layers to the page', () =>
	{
		const logged = [];
		const reply = getCompanyReply({configuration: '{"enableAi":true}', record: null, settings: null},
			company, (msg) => logged.push(msg));

		assert.deepEqual(JSON.parse(reply.configuration), {enableAi: false, defaultGridSize: 20});
		assert.equal(typeof reply.record, 'string');
		assert.deepEqual(reply.company, {defaults: company.defaults, enforced: company.enforced});
		assert.deepEqual(logged, []);
	});

	test('removes what an earlier start wrote once the company configuration is gone', () =>
	{
		const first = getCompanyReply({configuration: null, record: null, settings: null}, company, () => {});
		const reply = getCompanyReply({configuration: first.configuration, record: first.record, settings: null},
			{defaults: {}, enforced: {}, files: []}, () => {});

		assert.equal(reply.configuration, null);
		assert.equal(reply.record, null);
		assert.deepEqual(reply.company, {defaults: {}, enforced: {}});
	});

	test('leaves a configuration that is not JSON alone and logs it', () =>
	{
		const logged = [];
		const reply = getCompanyReply({configuration: '{broken', record: null, settings: null},
			company, (msg) => logged.push(msg));

		assert.equal(reply.configuration, undefined);
		assert.equal(logged.length, 1);
		assert.ok(logged[0].startsWith('Company configuration: not applied'));
	});

	test('logs nothing for a configuration that is not JSON when only desktop settings are set', () =>
	{
		const logged = [];
		const reply = getCompanyReply({configuration: '{broken', record: null, settings: null},
			{defaults: {}, enforced: {autoUpdate: false}, files: []}, (msg) => logged.push(msg));

		assert.equal(reply.configuration, undefined);
		assert.deepEqual(reply.company.enforced, {autoUpdate: false});
		assert.deepEqual(logged, []);
	});
});

// A laptop off the network cannot read the ConfigFile on a share: that start
// looked like one without a company configuration, closed the libraries the
// company had opened and forgot those it had named, so the next start on the
// network opened the ones the user had closed again
describe('a start where a company source cannot be read', () =>
{
	const SHARE_FILE = '/mnt/share/drawio/company-config.json';
	const POLICY_FILE = '\\\\fs01\\drawio\\company-config.json';
	const POLICY_KEY = 'HKLM\\SOFTWARE\\Policies\\JGraph\\draw.io';
	const A = 'Sfile%3A%2F%2F%2Fshare%2Fa.xml';
	const B = 'Uhttps%3A%2F%2Fexample.com%2Fb.xml';
	const MINE = 'Sfile%3A%2F%2F%2Fhome%2Fu%2Fmine.xml';

	function settings(libs)
	{
		return JSON.stringify({language: '', customLibraries: libs});
	}

	function fail(file, code)
	{
		const e = new Error(code + ': ' + file);
		e.code = code;
		throw e;
	}

	// The company configuration as read at a start, from a file on a share
	// (null: the share does not answer) and DRAWIO_CONFIG
	function load(share, inline)
	{
		const fs = {
			statSync: (file) => (file === SHARE_FILE && share != null) ?
				{isFile: () => true, size: share.length} :
				fail(file, (file === SHARE_FILE) ? 'EHOSTDOWN' : 'ENOENT'),
			readFileSync: (file) => (file === SHARE_FILE && share != null) ? share : fail(file, 'ENOENT')
		};
		const env = {DRAWIO_CONFIG_FILE: SHARE_FILE};

		if (inline != null)
		{
			env.DRAWIO_CONFIG = inline;
		}

		return loadCompanyConfig({platform: 'linux', env, fs, log: () => {}});
	}

	// The same with the file named by the machine policy (HKLM ConfigFile),
	// which ranks above DRAWIO_CONFIG
	function loadPolicy(share, inline)
	{
		const file = path.resolve(POLICY_FILE);
		const fs = {
			statSync: (f) => (f === file && share != null) ? {isFile: () => true, size: share.length} :
				fail(f, (f === file) ? 'EHOSTDOWN' : 'ENOENT'),
			readFileSync: (f) => (f === file && share != null) ? share : fail(f, 'ENOENT')
		};
		const execFileSync = (exe, args) =>
		{
			if (args[1] !== POLICY_KEY)
			{
				const e = new Error('Command failed');
				e.status = 1;
				throw e;
			}

			return '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\JGraph\\draw.io\r\n' +
				'    ConfigFile    REG_SZ    ' + POLICY_FILE + '\r\n\r\n';
		};

		return loadCompanyConfig({platform: 'win32', env: (inline != null) ? {DRAWIO_CONFIG: inline} : {},
			fs, execFileSync, regExe: 'reg.exe', log: () => {}});
	}

	// The preload of a window: getCompanyReply on its storage
	function startWith(storage, company)
	{
		const reply = getCompanyReply({configuration: storage['.configuration'] ?? null,
			record: storage['.configuration-company'] ?? null,
			settings: storage['.drawio-config'] ?? null}, company, () => {});
		const items = {configuration: '.configuration', record: '.configuration-company',
			settings: '.drawio-config'};

		for (const name of Object.keys(items))
		{
			if (reply != null && reply[name] === null)
			{
				delete storage[items[name]];
			}
			else if (reply != null && reply[name] !== undefined)
			{
				storage[items[name]] = reply[name];
			}
		}

		return reply;
	}

	const SHARE = JSON.stringify({defaults: {defaultCustomLibraries: [A, B], defaultGridSize: 20},
		enforced: {enableAi: false}});

	test('keeps the libraries the user closed closed and those the company opened open', () =>
	{
		const storage = {'.drawio-config': settings([MINE])};
		startWith(storage, load(SHARE));

		assert.deepEqual(libraries(storage), [MINE, A, B]);

		// The user closes A, then starts away from the network
		storage['.drawio-config'] = settings([MINE, B]);
		startWith(storage, load(null));

		assert.deepEqual(libraries(storage), [MINE, B]);

		// Back on the network
		startWith(storage, load(SHARE));

		assert.deepEqual(libraries(storage), [MINE, B]);
	});

	test('keeps the values it wrote, and leaves the storage as it is', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true}), '.drawio-config': settings([])};
		startWith(storage, load(SHARE));
		const before = Object.assign({}, storage);
		const reply = startWith(storage, load(null));

		assert.ok(reply == null || unchanged(reply), JSON.stringify(reply));
		assert.deepEqual(storage, before);
		assert.deepEqual(config(storage), {enableAi: false, defaultCustomLibraries: [A, B], defaultGridSize: 20});

		// The user's own value comes back once the company no longer enforces it
		startWith(storage, load(JSON.stringify({defaults: {defaultGridSize: 20}})));

		assert.deepEqual(config(storage), {enableAi: true, defaultGridSize: 20});
		assert.deepEqual(libraries(storage), []);
	});

	// Else a user could keep enforced values out with a DRAWIO_CONFIG_FILE that
	// names no file
	test('still writes the enforced values and new defaults of the sources it can read', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true, sidebarTitles: true}),
			'.drawio-config': settings([])};
		startWith(storage, load(SHARE));
		storage['.configuration'] = JSON.stringify(Object.assign(config(storage),
			{enableAi: true, sidebarTitles: true}));
		startWith(storage, load(null, JSON.stringify({enforced: {sidebarTitles: false},
			defaults: {zoomWheel: true}})));

		// enableAi stays enforced as the share enforced it at the last start
		assert.deepEqual(config(storage), {enableAi: false, sidebarTitles: false,
			defaultCustomLibraries: [A, B], defaultGridSize: 20, zoomWheel: true});
		assert.deepEqual(libraries(storage), [A, B]);

		// The user's sidebarTitles comes back when it is no longer enforced
		startWith(storage, load(SHARE));

		assert.deepEqual(config(storage), {enableAi: false, sidebarTitles: true,
			defaultCustomLibraries: [A, B], defaultGridSize: 20});
	});

	// A DRAWIO_CONFIG_FILE that names no file makes every start incomplete, so
	// the old value of a default the company changed stayed for good
	test('writes a default that a source it can read changed', () =>
	{
		const storage = {'.drawio-config': settings([])};
		startWith(storage, load(SHARE, JSON.stringify({defaults: {defaultLibraries: 'general;uml'}})));
		startWith(storage, load(null, JSON.stringify({defaults: {defaultLibraries: 'general;uml'}})));
		startWith(storage, load(null, JSON.stringify({defaults: {defaultLibraries: 'general'}})));

		assert.deepEqual(config(storage), {defaultLibraries: 'general', enableAi: false,
			defaultCustomLibraries: [A, B], defaultGridSize: 20});

		startWith(storage, load(SHARE, JSON.stringify({defaults: {defaultLibraries: 'general'}})));

		assert.deepEqual(config(storage), {defaultLibraries: 'general', enableAi: false,
			defaultCustomLibraries: [A, B], defaultGridSize: 20});
	});

	test('keeps the user value of a default that a source it can read changed', () =>
	{
		const storage = {'.drawio-config': settings([])};
		startWith(storage, load(null, JSON.stringify({defaults: {defaultLibraries: 'general;uml'}})));
		storage['.configuration'] = JSON.stringify(Object.assign(config(storage),
			{defaultLibraries: 'uml'}));
		startWith(storage, load(null, JSON.stringify({defaults: {defaultLibraries: 'general'}})));

		assert.deepEqual(config(storage), {defaultLibraries: 'uml'});
	});

	test('gives the user value back when a source it can read makes an enforced value a default', () =>
	{
		const storage = {'.configuration': JSON.stringify({zoomWheel: false}), '.drawio-config': settings([])};
		startWith(storage, load(null, JSON.stringify({enforced: {zoomWheel: true}})));

		assert.deepEqual(config(storage), {zoomWheel: true});

		startWith(storage, load(null, JSON.stringify({defaults: {zoomWheel: true}})));

		assert.deepEqual(config(storage), {zoomWheel: false});
	});

	// A lower source, such as the user's own DRAWIO_CONFIG, cannot tell what
	// the source above it that could not be read decides: its default undid
	// the enforced value
	test('keeps a value that a source above the others enforced while that source cannot be read', () =>
	{
		const storage = {'.configuration': JSON.stringify({enableAi: true}), '.drawio-config': settings([])};
		const own = JSON.stringify({defaults: {enableAi: true}});
		startWith(storage, loadPolicy(JSON.stringify({enforced: {enableAi: false}}), own));

		assert.deepEqual(config(storage), {enableAi: false});

		// Away from the network
		startWith(storage, loadPolicy(null, own));

		assert.deepEqual(config(storage), {enableAi: false});

		// The user changes it in Extras > Configuration, still away
		storage['.configuration'] = JSON.stringify({enableAi: true, zoomWheel: true});
		startWith(storage, loadPolicy(null, own));

		assert.deepEqual(config(storage), {enableAi: false, zoomWheel: true});

		// Back on the network, the policy no longer enforces it: the user's
		// own value comes back
		startWith(storage, loadPolicy(JSON.stringify({defaults: {zoomWheel: false}}), own));

		assert.deepEqual(config(storage), {enableAi: true, zoomWheel: true});
	});

	test('keeps a default of a source above the others while that source cannot be read', () =>
	{
		const storage = {'.drawio-config': settings([MINE])};
		const own = JSON.stringify({defaults: {defaultGridSize: 10, defaultCustomLibraries: [B]}});
		startWith(storage, loadPolicy(JSON.stringify({defaults: {defaultGridSize: 20,
			defaultCustomLibraries: [A]}}), own));

		assert.deepEqual(config(storage), {defaultGridSize: 20, defaultCustomLibraries: [A]});
		assert.deepEqual(libraries(storage), [MINE, A]);

		startWith(storage, loadPolicy(null, own));

		assert.deepEqual(config(storage), {defaultGridSize: 20, defaultCustomLibraries: [A]});
		assert.deepEqual(libraries(storage), [MINE, A]);

		startWith(storage, loadPolicy(JSON.stringify({defaults: {defaultGridSize: 20,
			defaultCustomLibraries: [A]}}), own));

		assert.deepEqual(libraries(storage), [MINE, A]);
	});

	test('writes what a lower source names where earlier starts wrote nothing', () =>
	{
		const storage = {'.drawio-config': settings([])};
		startWith(storage, loadPolicy(null, JSON.stringify({enforced: {zoomWheel: true},
			defaults: {defaultCustomLibraries: [B]}})));

		assert.deepEqual(config(storage), {zoomWheel: true, defaultCustomLibraries: [B]});
		assert.deepEqual(libraries(storage), [B]);
	});
});
