// Tests of the files that the builder configs pack into app.asar. The files list is an
// allowlist of what the app loads: package.json, LICENSE, src/main and the web app in
// drawio/src/main/webapp (less the parts the desktop app never loads), plus drawio/LICENSE,
// the Apache 2.0 license of the draw.io core that the web app comes from. Docs, tests,
// builder configs, the drawio submodule's own build tools and local folders such as
// .claude stay out. So do the web app files that the release workflows delete before
// they build, so that builds without those steps pack the same web app. The production dependencies in node_modules are added by
// electron-builder whatever the list says; its exclusions apply to them too.
// Decided with electron-builder's own file matcher
// Run with: npm test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
require('app-builder-lib');
const { getMainFileMatchers } = require('app-builder-lib/out/fileMatcher.js');

// The public repository has the Linux configs only
const CONFIGS = fs.readdirSync(root).filter(name => /^electron-builder-.+\.json$/.test(name)).sort();
const WEBAPP = 'drawio/src/main/webapp/';

const readConfig = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));

// The release workflows, which the public repository does not have
const WORKFLOWS = ['electron-builder.yml', 'electron-builder-win.yml'].filter(name =>
	fs.existsSync(path.join(root, '.github/workflows', name)));

// The paths under drawio/ that a release workflow deletes before it builds, from the
// rm -rf lines of the bash step and the Remove-Item lists of the PowerShell step,
// relative to the repository (each step starts there)
function releaseDeletions(workflow)
{
	const result = [];
	let cwd = '';

	for (const line of fs.readFileSync(path.join(root, '.github/workflows', workflow), 'utf8').split('\n'))
	{
		const text = line.trim();
		let paths = null;

		if (text.startsWith('- name:'))
		{
			cwd = '';
		}
		else if (/^cd \S+$/.test(text))
		{
			cwd = path.posix.join(cwd, text.slice(3).replace(/\\/g, '/'));
		}
		else if (text.startsWith('rm -rf '))
		{
			paths = text.slice('rm -rf '.length).split(/\s+/);
		}
		else if (/^'[^']+'(,'[^']+')*\s*\|.*\bRemove-Item\b/.test(text))
		{
			paths = text.slice(0, text.indexOf('|')).match(/'[^']+'/g).map(p => p.slice(1, -1));
		}

		if (paths != null)
		{
			result.push(...paths.map(p => path.posix.join(cwd, p.replace(/\\/g, '/'))));
		}
	}

	return result.filter(p => p.startsWith('drawio/'));
}

// The filter electron-builder copies the app's own files with (node_modules aside)
function createFilter(config)
{
	const platformPackager = {info: {projectDir: root, buildResourcesDir: 'build', isPrepackedAppAsar: false,
		config, debugLogger: {isEnabled: false}}};
	const matchers = getMainFileMatchers(root, '/app', s => s, {}, platformPackager, path.join(root, 'dist'), false);
	assert.equal(matchers.length, 1);

	return matchers[0].createFilter();
}

// Whether a path relative to the repository is packed: electron-builder only enters
// the folders the filter lets through
function isPacked(filter, rel)
{
	const parts = rel.split('/');

	for (let i = 1; i <= parts.length; i++)
	{
		const isDir = i < parts.length;

		if (!filter(path.join(root, ...parts.slice(0, i)), {isDirectory: () => isDir}))
		{
			return false;
		}
	}

	return true;
}

// The files of this checkout that the filter packs, walked as electron-builder does
function packedFiles(filter, dir = root, result = [])
{
	for (const name of fs.readdirSync(dir))
	{
		const file = path.join(dir, name);
		const stat = fs.statSync(file, {throwIfNoEntry: false});

		if (stat == null || !filter(file, stat))
		{
			continue;
		}

		if (stat.isDirectory())
		{
			packedFiles(filter, file, result);
		}
		else
		{
			result.push(path.relative(root, file).split(path.sep).join('/'));
		}
	}

	return result;
}

describe('Packaged file set', () =>
{
	test('every builder config has the same files list', () =>
	{
		assert.ok(CONFIGS.includes('electron-builder-linux-mac.json'));
		assert.ok(CONFIGS.includes('electron-builder-snap.json'));
		const files = readConfig('electron-builder-linux-mac.json').files;

		for (const name of CONFIGS)
		{
			assert.deepEqual(readConfig(name).files, files, name);
		}
	});

	for (const name of CONFIGS)
	{
		const filter = createFilter(readConfig(name));

		test(name + ' packs package.json, the licenses, src/main and the web app only', () =>
		{
			const packed = packedFiles(filter);
			const others = packed.filter(file => file !== 'package.json' && file !== 'LICENSE' &&
				file !== 'drawio/LICENSE' && !file.startsWith('src/main/') && !file.startsWith(WEBAPP));
			assert.deepEqual(others, []);
			assert.ok(packed.includes('package.json'));
			assert.ok(packed.includes('LICENSE'));

			if (fs.existsSync(path.join(root, 'drawio/LICENSE')))
			{
				assert.ok(packed.includes('drawio/LICENSE'));
			}

			for (const file of fs.readdirSync(path.join(root, 'src/main')))
			{
				assert.ok(packed.includes('src/main/' + file), file);
			}
		});

		// The GPL of the app, the Apache 2.0 of the draw.io core and the licenses in the web app
		test(name + ' packs the licenses', () =>
		{
			for (const file of ['LICENSE', 'drawio/LICENSE', WEBAPP + 'img/LICENSE', WEBAPP + 'stencils/LICENSE',
				WEBAPP + 'templates/LICENSE', WEBAPP + 'js/libavoid-js/LICENSE'])
			{
				assert.equal(isPacked(filter, file), true, file);
			}
		});

		test(name + ' packs what the app loads', () =>
		{
			for (const file of ['package.json', 'LICENSE', 'src/main/electron.js', 'src/main/electron-preload.js',
				'src/main/disableUpdate.js', WEBAPP + 'index.html', WEBAPP + 'export3.html', WEBAPP + 'vsdxImporter.html',
				WEBAPP + 'js/bootstrap.js', WEBAPP + 'js/app.min.js', WEBAPP + 'js/fusion.min.js',
				WEBAPP + 'js/stencils.min.js', WEBAPP + 'js/shapes-14-6-5.min.js', WEBAPP + 'js/export.js',
				WEBAPP + 'js/diagramly/ElectronApp.js', WEBAPP + 'js/diagramly/DesktopLibrary.js',
				WEBAPP + 'styles/fusion.min.css', WEBAPP + 'styles/grapheditor.css', WEBAPP + 'images/drawlogo256.png',
				WEBAPP + 'resources/dia.txt', WEBAPP + 'math4/es5/startup.js', WEBAPP + 'templates/index.xml',
				WEBAPP + 'mxgraph/css/common.css', WEBAPP + 'js/orgchart.min.js', WEBAPP + 'js/mermaid/drawio-mermaid.min.js',
				WEBAPP + 'js/plantuml/drawio-plantuml.min.js'])
			{
				assert.equal(isPacked(filter, file), true, file);
			}
		});

		test(name + ' leaves out what the app never loads', () =>
		{
			for (const file of ['CLAUDE.md', 'README.md', 'DEVELOPMENT.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
				'doc/agent/security.md', 'doc/BUILDING_FOR_PERSONAL_USE.md', 'src/test/packaged-files.test.js',
				'electron-builder-linux-mac.json', 'electron-builder-win.json', 'sync.cjs', 'package-lock.json',
				'screenshot.png', 'dependency-diagram.png', '.gitmodules', '.nvmrc', 'preload.js', 'build/icon.png',
				'.github/workflows/electron-builder.yml', '.claude/settings.local.json',
				'.claude/worktrees/feature/CLAUDE.md', 'dist/mac-arm64/draw.io.app/Contents/Info.plist',
				// The backup that `sed -ie` leaves next to the Linux config in the Linux builds
				'electron-builder-linux-mac.jsone',
				'drawio/ChangeLog', 'drawio/VERSION', 'drawio/README.md', 'drawio/teams.html',
				'drawio/docs/code-review.md', 'drawio/etc/build/compiler.jar', 'drawio/src/main/server/pom.xml',
				'drawio/src/main/java/com/mxgraph/Example.java', WEBAPP + 'WEB-INF/web.xml',
				WEBAPP + 'stencils/basic.xml', WEBAPP + 'shapes/mxBasic.js', WEBAPP + 'js/diagramly/Editor.js',
				WEBAPP + 'js/grapheditor/Graph.js', WEBAPP + 'mxgraph/src/view/mxGraph.js', WEBAPP + 'mxgraph/mxClient.js',
				WEBAPP + 'js/app.min.js.map', 'src/main/electron.js.map',
				// Deleted by the release workflows
				WEBAPP + 'connect/common/js/mxReader.js', WEBAPP + 'service-worker.js', WEBAPP + 'workbox-05b6c01b.js',
				WEBAPP + 'js/integrate.min.js', WEBAPP + 'js/viewer-static.min.js', WEBAPP + 'js/viewer.min.js',
				WEBAPP + 'js/embed.dev.js', WEBAPP + 'js/jquery/jquery-3.8.0.min.js', WEBAPP + 'js/orgchart/mxOrgChartLayout.js'])
			{
				assert.equal(isPacked(filter, file), false, file);
			}
		});

		test(name + ' leaves out what the release workflows delete', {skip: WORKFLOWS.length == 0 &&
			'no release workflows in this tree'}, () =>
		{
			for (const workflow of WORKFLOWS)
			{
				const deleted = releaseDeletions(workflow);
				assert.ok(deleted.includes(WEBAPP + 'connect'), workflow);
				assert.ok(deleted.includes(WEBAPP + 'js/jquery'), workflow);

				for (const file of deleted)
				{
					// A file or a folder; a name with a wildcard stands for the names it matches
					const sample = file.replace(/\*/g, 'x');
					assert.equal(isPacked(filter, sample), false, workflow + ': ' + file);
					assert.equal(isPacked(filter, sample + '/index.js'), false, workflow + ': ' + file);
				}
			}
		});
	}
});
