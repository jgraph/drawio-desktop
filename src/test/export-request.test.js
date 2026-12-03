// Unit tests for the export requests of the editor windows — exercises
// src/main/export-request.js with a fake export, no Electron needed
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { requestExport } from '../main/export-request.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

// Holds the exports that were started, with the number of their finalize calls
function fakeExport()
{
	const started = [];

	return {
		started: started,
		exportDiagram: (event, params, directFinalize) =>
		{
			const entry = {event: event, params: params, directFinalize: directFinalize, finalized: 0};
			event.finalize = () => { entry.finalized++; };
			started.push(entry);
		}
	};
}

describe('requestExport', () =>
{
	test('passes the parameters and ends its own window', async () =>
	{
		const fake = fakeExport();
		const params = {format: 'pdf', xml: 'a'};
		const a = requestExport(fake.exportDiagram, params);

		assert.equal(fake.started.length, 1);
		assert.equal(fake.started[0].params, params);
		assert.equal(fake.started[0].directFinalize, true);

		fake.started[0].event.reply('export-success', 'data');
		assert.equal(fake.started[0].finalized, 0, 'not in the callback of the window');
		assert.equal(await a, 'data');
		await tick();
		assert.equal(fake.started[0].finalized, 1);
	});

	test('answers overlapping exports in any order', async () =>
	{
		const fake = fakeExport();
		const a = requestExport(fake.exportDiagram, {xml: 'a'});
		const b = requestExport(fake.exportDiagram, {xml: 'b'});

		fake.started[1].event.reply('export-success', 'PDF of b');
		assert.equal(await b, 'PDF of b');
		await tick();
		assert.equal(fake.started[1].finalized, 1);
		assert.equal(fake.started[0].finalized, 0, 'the other export goes on');

		fake.started[0].event.reply('export-success', 'PDF of a');
		assert.equal(await a, 'PDF of a');
		await tick();
		assert.equal(fake.started[0].finalized, 1);
	});

	test('an export that fails does not end or answer another one', async () =>
	{
		const fake = fakeExport();
		const a = requestExport(fake.exportDiagram, {xml: 'a'});
		const b = requestExport(fake.exportDiagram, {xml: 'b'});

		fake.started[0].event.reply('export-error', 'Renderer process gone (crashed)');
		await assert.rejects(a, {message: 'Renderer process gone (crashed)'});
		await tick();
		assert.equal(fake.started[0].finalized, 1);
		assert.equal(fake.started[1].finalized, 0);

		fake.started[1].event.reply('export-success', 'PDF of b');
		assert.equal(await b, 'PDF of b');
	});

	test('rejects with an error in each case', async () =>
	{
		for (const [data, message] of [[undefined, ''], [null, ''], ['text', 'text'], [new Error('e'), 'e']])
		{
			const fake = fakeExport();
			const a = requestExport(fake.exportDiagram, {});
			fake.started[0].event.reply('export-error', data);
			await assert.rejects(a, (e) => e instanceof Error && e.message === message);
		}
	});

	test('an export with no window', async () =>
	{
		await assert.rejects(requestExport((event) => event.reply('export-error', 'no window'), {}),
			{message: 'no window'});
		await tick();
		await assert.rejects(requestExport(() => { throw new Error('thrown'); }, {}), {message: 'thrown'});
	});
});

describe('exportDiagram', () =>
{
	// ipcMain gets the messages of all export windows
	test('handles the messages of its own window only', () =>
	{
		const source = fs.readFileSync(new URL('../main/electron.js', import.meta.url), 'utf8');

		for (const channel of ['render-finished', 'export-error', 'svg-data', 'xml-data', 'xml-data-error'])
		{
			assert.ok(source.includes(`contents.ipc.once('${channel}'`), channel);
			assert.ok(!new RegExp(`ipcMain\\.(on|once)\\('${channel}'`).test(source), channel);
		}
	});
});
