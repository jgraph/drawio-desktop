// Unit tests for the PNG diagram reader. Malformed files run in a child process
// with a time limit: the parser is synchronous, so a hang would otherwise block
// the test run instead of failing it
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { spawnSync } from 'child_process';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';
import { readPngXml } from '../main/png-xml.js';

const modulePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'main', 'png-xml.js');
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const xml = '<mxGraphModel><root/></mxGraphModel>';

// Writes a chunk header with any length, so the length can disagree with the data
function rawChunk(length, type, data = Buffer.alloc(0))
{
	const header = Buffer.alloc(8);
	header.writeUInt32BE(length >>> 0, 0);
	header.write(type, 4, 'ascii');

	return Buffer.concat([header, data, Buffer.alloc(4)]);
}

function chunk(type, data = Buffer.alloc(0))
{
	return rawChunk(data.length, type, data);
}

function png(...chunks)
{
	return Buffer.concat([signature, ...chunks]);
}

function readInChild(buffer)
{
	const script = `import { readPngXml } from ${JSON.stringify(pathToFileURL(modulePath).href)};
		console.log(JSON.stringify(readPngXml(Buffer.from('${buffer.toString('hex')}', 'hex'))));`;
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', script],
		{encoding: 'utf8', timeout: 5000});

	assert.equal(result.error, undefined, 'parser did not return');
	assert.equal(result.status, 0, result.stderr);

	return JSON.parse(result.stdout);
}

describe('readPngXml', () =>
{
	const ihdr = chunk('IHDR', Buffer.alloc(13));
	const iend = chunk('IEND');
	const text = Buffer.concat([Buffer.from('mxGraphModel\0'), Buffer.from(xml)]);
	const key = Buffer.from('mxGraphModel\0\0');

	test('reads a tEXt chunk', () =>
	{
		assert.equal(readPngXml(png(ihdr, chunk('tEXt', text), iend)), xml);
	});

	test('reads a zTXt chunk', () =>
	{
		const data = Buffer.concat([key, zlib.deflateSync(encodeURIComponent(xml))]);

		assert.equal(readPngXml(png(ihdr, chunk('zTXt', data), iend)), xml);
	});

	test('reads the raw deflate zTXt of older CLI exports', () =>
	{
		const data = Buffer.concat([key, zlib.deflateRawSync(encodeURIComponent(xml))]);

		assert.equal(readPngXml(png(ihdr, chunk('zTXt', data), iend)), xml);
	});

	test('reads a chunk at the very end of a file with no IEND', () =>
	{
		assert.equal(readPngXml(png(ihdr, chunk('tEXt', text))), xml);
	});

	test('skips text chunks under other keywords', () =>
	{
		const other = Buffer.from('Software\0draw.io');

		assert.equal(readPngXml(png(ihdr, chunk('tEXt', other), chunk('tEXt', text), iend)), xml);
	});

	test('returns null without a diagram', () =>
	{
		assert.equal(readPngXml(png(ihdr, iend)), null);
	});

	test('stops at a length that points back at its own chunk', () =>
	{
		assert.equal(readInChild(png(rawChunk(-12, 'IHDR'))), null);
	});

	test('stops at a length that points back at an earlier chunk', () =>
	{
		assert.equal(readInChild(png(chunk('IHDR'), rawChunk(-24, 'IDAT'))), null);
	});

	test('stops at a negative length in a text chunk', () =>
	{
		assert.equal(readInChild(png(rawChunk(-12, 'tEXt'))), null);
	});

	test('stops at a text chunk that runs past the end of the file', () =>
	{
		// Cut before the CRC: a NUL anywhere in the file would end the keyword scan
		const cut = (length) => png(rawChunk(length, 'tEXt', Buffer.from('AAAA')).subarray(0, 12));

		assert.equal(readInChild(cut(0x7fffffff)), null);
		assert.equal(readInChild(cut(0xffffffff)), null);
	});

	test('returns null for a chunk header cut at any byte', () =>
	{
		const header = rawChunk(4, 'tEXt').subarray(0, 8);

		// Straight after the signature, after a chunk and after IEND
		for (const before of [png(), png(ihdr), png(ihdr, iend)])
		{
			for (let length = 0; length <= header.length; length++)
			{
				assert.equal(readPngXml(Buffer.concat([before, header.subarray(0, length)])), null,
					length + ' header bytes after ' + before.length);
			}
		}
	});

	test('reads a file cut at any byte once the diagram is complete', () =>
	{
		const data = Buffer.concat([key, zlib.deflateSync(encodeURIComponent(xml))]);

		for (const diagram of [chunk('tEXt', text), chunk('zTXt', data)])
		{
			const file = png(ihdr, diagram, iend);
			const complete = png(ihdr, diagram).length - 4; // The CRC is not read

			for (let length = 0; length <= file.length; length++)
			{
				assert.equal(readPngXml(file.subarray(0, length)), (length < complete) ? null : xml,
					length + ' of ' + file.length + ' bytes');
			}
		}
	});

	test('returns null for a length past the end of the file', () =>
	{
		// Only the CRC of rawChunk follows the header, so 5 is one byte too long
		for (const length of [5, 6, 0x7fffffff, 0x80000000, 0xfffffff4, 0xffffffff])
		{
			for (const type of ['IDAT', 'tEXt', 'zTXt'])
			{
				assert.equal(readInChild(png(ihdr, rawChunk(length, type))), null, length + ' ' + type);
			}
		}
	});

	test('returns null for an empty file and for data that is not a PNG', () =>
	{
		const files = [Buffer.alloc(0), Buffer.from('a'), Buffer.from('not a PNG file'), Buffer.from(xml),
			Buffer.from('%PDF-1.7\n%%EOF\n'), Buffer.from('ffd8ffe000104a46494600', 'hex')];

		for (let length = 0; length <= 64; length++)
		{
			files.push(Buffer.alloc(length), Buffer.alloc(length, 0xff));
		}

		for (const file of files)
		{
			assert.equal(readPngXml(file), null, file.toString('hex'));
		}
	});

	describe('inflate limit', () =>
	{
		// Spans several zlib output chunks. The default limit is only checked
		// through its options: reaching it takes over 2 GB
		const limit = 100000;

		function ztxt(deflate, length)
		{
			const data = Buffer.concat([key, deflate(Buffer.alloc(length, 'A'))]);

			return png(ihdr, chunk('zTXt', data), iend);
		}

		test('stops a zlib chunk over the limit without trying raw deflate', (t) =>
		{
			const inflateRaw = t.mock.method(zlib, 'inflateRawSync');

			assert.throws(() => readPngXml(ztxt(zlib.deflateSync, limit + 1), limit),
				{code: 'ERR_BUFFER_TOO_LARGE'});
			assert.equal(inflateRaw.mock.callCount(), 0);
		});

		test('stops a raw deflate chunk over the limit', () =>
		{
			assert.throws(() => readPngXml(ztxt(zlib.deflateRawSync, limit + 1), limit),
				{code: 'ERR_BUFFER_TOO_LARGE'});
		});

		test('reads chunks up to the limit', () =>
		{
			for (const deflate of [zlib.deflateSync, zlib.deflateRawSync])
			{
				assert.equal(readPngXml(ztxt(deflate, limit - 1), limit).length, limit - 1);
				assert.equal(readPngXml(ztxt(deflate, limit), limit).length, limit);
			}
		});

		test('still fails on data that is not deflate', () =>
		{
			const data = Buffer.concat([key, Buffer.from('not deflate data')]);

			assert.throws(() => readPngXml(png(ihdr, chunk('zTXt', data), iend), limit),
				{code: 'Z_DATA_ERROR'});
		});

		test('defaults to the longest string for both inflates', (t) =>
		{
			const inflate = t.mock.method(zlib, 'inflateSync');
			const inflateRaw = t.mock.method(zlib, 'inflateRawSync');

			assert.equal(readPngXml(ztxt(zlib.deflateRawSync, 10)), 'A'.repeat(10));

			for (const call of [inflate, inflateRaw])
			{
				assert.equal(call.mock.calls[0].arguments[1].maxOutputLength, constants.MAX_STRING_LENGTH);
			}
		});
	});
});
