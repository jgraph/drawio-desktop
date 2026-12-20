// Compares the configuration keys that a company configuration may set
// (EDITOR_KEYS and DENIED_KEYS in src/main/company-config.js) with the keys
// that the web app in the drawio submodule reads. Fails after a submodule
// update that adds or removes keys: add them to EDITOR_KEYS (or DENIED_KEYS if
// no company should set them) or remove them, and update the list of keys in
// doc/COMPANY_CONFIGURATION.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import url from 'url';
import { EDITOR_KEYS, DENIED_KEYS, DESKTOP_KEYS } from '../main/company-config.js';

const webapp = path.join(path.dirname(url.fileURLToPath(import.meta.url)),
	'..', '..', 'drawio', 'src', 'main', 'webapp');
const editorFile = path.join(webapp, 'js', 'diagramly', 'Editor.js');
const guide = path.join(path.dirname(url.fileURLToPath(import.meta.url)),
	'..', '..', 'doc', 'COMPANY_CONFIGURATION.md');

function read(file)
{
	return fs.readFileSync(path.join(webapp, file), 'utf8');
}

// Body of the function that starts at marker, up to the closing brace at its
// indentation
function body(src, marker)
{
	const start = src.indexOf(marker);
	assert.ok(start >= 0, 'missing ' + marker);

	return src.substring(start, src.indexOf('\n\t};', start));
}

function getWebKeys()
{
	const keys = new Set();
	const add = (re, src) =>
	{
		for (const match of src.matchAll(re))
		{
			keys.add(match[1]);
		}
	};

	const editor = read('js/diagramly/Editor.js');
	add(/\bconfig\.(\w+)/g, body(editor, 'Editor.configure = function(config)'));
	add(/\bconfig: '(\w+)'/g, editor);

	for (const dir of ['js/diagramly', 'js/grapheditor'])
	{
		for (const file of fs.readdirSync(path.join(webapp, dir)).filter((f) => f.endsWith('.js')))
		{
			add(/Editor\.config\.(\w+)/g, read(path.join(dir, file)));
		}
	}

	add(/\bconfig\.(\w+)/g, body(read('js/diagramly/ElectronApp.js'),
		'Editor.configure = function(config)'));
	const configEditor = read('js/diagramly/ConfigEditor.js');
	add(/\{ key: '(\w+)'/g, configEditor);
	add(/data-key="(\w+)"/g, configEditor);
	add(/DRAWIO_CONFIG\.(\w+)/g, read('js/diagramly/Init.js'));

	return keys;
}

// Skipped without the submodule, except in CI (CI is set on GitHub Actions),
// where a skip hid a submodule update that added keys
const hasWebApp = fs.existsSync(editorFile);

test('the allowed keys are those of the web app', {skip: !hasWebApp && !process.env.CI &&
	'the drawio submodule is not checked out'}, () =>
{
	assert.ok(hasWebApp, 'the drawio submodule is not checked out (' + editorFile +
		'), check it out in this CI job');
	const web = getWebKeys();
	const missing = [...web].filter((key) => !EDITOR_KEYS.has(key) && !DENIED_KEYS.has(key)).sort();
	const stale = [...EDITOR_KEYS].filter((key) => !web.has(key)).sort();

	assert.deepEqual(missing, [], 'keys of the web app missing in EDITOR_KEYS');
	assert.deepEqual(stale, [], 'keys in EDITOR_KEYS that the web app no longer reads');
});

test('the administrator guide lists exactly the allowed keys', () =>
{
	const text = fs.readFileSync(guide, 'utf8');
	const start = text.indexOf('<!-- keys:begin -->');
	const end = text.indexOf('<!-- keys:end -->');
	assert.ok(start >= 0 && end > start, 'no list of keys in ' + guide);
	const listed = [...text.substring(start, end).matchAll(/`(\w+)`/g)].map((m) => m[1]);
	const sorted = [...listed].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

	assert.deepEqual(listed, sorted, 'keys in the guide are not in alphabetical order');
	assert.deepEqual(listed.filter((key) => !EDITOR_KEYS.has(key)), [], 'keys in the guide that cannot be set');
	assert.deepEqual([...EDITOR_KEYS].filter((key) => !listed.includes(key)).sort(), [],
		'keys missing in the guide');
	assert.equal(listed.length, EDITOR_KEYS.size, 'keys listed twice in the guide');

	for (const key of [...DESKTOP_KEYS, ...DENIED_KEYS.keys()])
	{
		assert.ok(text.includes('`' + key + '`'), key + ' missing in the guide');
	}
});
