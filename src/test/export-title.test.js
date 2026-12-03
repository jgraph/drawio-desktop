// Unit tests for the title of exported documents — exercises src/main/export-title.js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getExportTitle } from '../main/export-title.js';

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
