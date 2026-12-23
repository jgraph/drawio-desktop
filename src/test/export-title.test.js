// Unit tests for the title of exported documents — exercises src/main/export-title.js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { getExportTitle } from '../main/export-title.js';
import { getExportFileName } from '../main/export-files.js';

describe('getExportTitle', () =>
{
	test('extensions are removed', () =>
	{
		assert.equal(getExportTitle('plan.pdf'), 'plan');
		assert.equal(getExportTitle('plan.drawio.pdf'), 'plan');
		assert.equal(getExportTitle('plan.drawio'), 'plan');
		assert.equal(getExportTitle('plan-Page-1.pdf'), 'plan-Page-1');
		assert.equal(getExportTitle('plan.png'), 'plan.png');
		assert.equal(getExportTitle('plan.pdf.drawio'), 'plan.pdf');
		assert.equal(getExportTitle('plan.drawio.drawio.pdf'), 'plan.drawio');
		assert.equal(getExportTitle('a.pdf.txt'), 'a.pdf.txt');
		assert.equal(getExportTitle('plan.pdf\n'), 'plan.pdf\n');
	});

	test('extensions in upper case are removed', () =>
	{
		assert.equal(getExportTitle('Report.PDF'), 'Report');
		assert.equal(getExportTitle('Report.Drawio.Pdf'), 'Report');
	});

	test('a percent sign stays as it is', () =>
	{
		// All of them threw in decodeURIComponent, or were changed by it
		assert.equal(getExportTitle('100% plan.pdf'), '100% plan');
		assert.equal(getExportTitle('100%.drawio.pdf'), '100%');
		assert.equal(getExportTitle('%E0%A4%A.pdf'), '%E0%A4%A');
		assert.equal(getExportTitle('50%20off.pdf'), '50%20off');
		assert.equal(getExportTitle('a%2Fb%00.pdf'), 'a%2Fb%00');
	});

	test('other characters stay as they are', () =>
	{
		assert.equal(getExportTitle('Größe + a&b=c #1?.pdf'), 'Größe + a&b=c #1?');
	});

	test('no file name', () =>
	{
		assert.equal(getExportTitle(null), null);
		assert.equal(getExportTitle(undefined), null);
		assert.equal(getExportTitle(''), null);
	});

	test('anything else than a string is no file name', () =>
	{
		for (const value of [1, true, {}, {toString: 1}, ['a.pdf']])
		{
			assert.equal(getExportTitle(value), null);
		}
	});
});

// PDFs of the command line had the title export3.html [jgraph/drawio-desktop#2642]
describe('title of a CLI export', () =>
{
	const title = (...args) => getExportTitle(path.basename(getExportFileName(...args)));

	test('is the name of the output file', () =>
	{
		const input = path.join('in', 'diagram.drawio');

		assert.equal(title(input, 'pdf', path.join('out', 'sample.pdf'), false), 'sample');
		assert.equal(title(input, 'pdf', 'report.v2', false), 'report.v2');
		assert.equal(title(input, 'pdf', 'out', true), 'diagram');
		assert.equal(title(input, 'pdf', null, false), 'diagram');
		assert.equal(title('100% Größe.drawio.png', 'pdf', null, false), '100% Größe');
	});

	// The main process cannot be loaded without Electron, so this is checked
	// in its source. The arguments are shared by all files of a run, so each
	// file has to set its name
	test('is set for each file before its export starts', () =>
	{
		const source = fs.readFileSync(new URL('../main/electron.js', import.meta.url), 'utf8');
		const start = source.indexOf('function startExport()');
		const name = source.indexOf('expArgs.filename = path.basename(options.check ?', start);
		const run = source.indexOf('exportDiagram(mockEvent, expArgs, true);', start);

		assert.notEqual(start, -1);
		assert.notEqual(name, -1);
		assert.ok(run > name);
	});
});
