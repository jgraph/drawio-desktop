// Unit tests for the PNG text and resolution writer. Chunk CRCs are checked
// against a bitwise CRC-32 of the test's own, not the zlib one the writer uses,
// and embedded diagrams are read back with readPngXml
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import { writePngWithText } from '../main/png-text.js';
import { readPngXml } from '../main/png-xml.js';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" value="Größe &amp; 100% 🎉"/></root></mxGraphModel>';

// CRC-32 of ISO 3309 with the reflected polynomial, as in the PNG specification
function crc32(buffer)
{
	let crc = 0xffffffff;

	for (const byte of buffer)
	{
		crc ^= byte;

		for (let k = 0; k < 8; k++)
		{
			crc = (crc & 1) ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
		}
	}

	return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data = Buffer.alloc(0))
{
	const result = Buffer.alloc(12 + data.length);
	result.writeUInt32BE(data.length, 0);
	result.write(type, 4, 'ascii');
	data.copy(result, 8);
	result.writeUInt32BE(crc32(result.subarray(4, 8 + data.length)), 8 + data.length);

	return result;
}

// A 2x2 RGBA image, as Electron's toPNG writes one: IHDR, IDAT, IEND
function png()
{
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(2, 0);
	ihdr.writeUInt32BE(2, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	// Each row is a filter byte and two RGBA pixels
	const pixels = Buffer.from('00' + 'ff0000ff' + '00ff00ff' + '00' + '0000ffff' + 'ffffffff', 'hex');

	return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(pixels)),
		chunk('IEND')]);
}

// Returns the chunks after checking the signature, the lengths and every CRC
function readChunks(buffer)
{
	assert.deepEqual(buffer.subarray(0, 8), signature);
	const chunks = [];
	let offset = 8;

	while (offset < buffer.length)
	{
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		const crc = buffer.readUInt32BE(offset + 8 + length);

		assert.equal(crc, crc32(buffer.subarray(offset + 4, offset + 8 + length)), 'CRC of ' + type);
		chunks.push({type, data});
		offset += 12 + length;
	}

	assert.equal(offset, buffer.length);

	return chunks;
}

describe('writePngWithText', () =>
{
	test('reference CRC-32 gives the check value of the specification', () =>
	{
		assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
	});

	test('fixture has valid CRCs', () =>
	{
		assert.deepEqual(readChunks(png()).map(c => c.type), ['IHDR', 'IDAT', 'IEND']);
	});

	test('inserts a zTXt chunk before IDAT that readPngXml reads back', () =>
	{
		const result = writePngWithText(png(), 'mxGraphModel', xml, true);
		const chunks = readChunks(result);

		assert.deepEqual(chunks.map(c => c.type), ['IHDR', 'zTXt', 'IDAT', 'IEND']);
		assert.deepEqual(chunks[1].data.subarray(0, 14), Buffer.from('mxGraphModel\0\0'));
		assert.equal(zlib.inflateSync(chunks[1].data.subarray(14)).toString(), encodeURIComponent(xml));
		assert.equal(readPngXml(result), xml);
	});

	test('keeps the other chunks as they were', () =>
	{
		const original = readChunks(png());
		const chunks = readChunks(writePngWithText(png(), 'mxGraphModel', xml, true));

		assert.deepEqual(chunks.filter(c => c.type != 'zTXt'), original);
	});

	test('returns base64 of the same bytes if asked', () =>
	{
		const result = writePngWithText(png(), 'mxGraphModel', xml, true, true);

		assert.equal(typeof result, 'string');
		assert.deepEqual(Buffer.from(result, 'base64'), writePngWithText(png(), 'mxGraphModel', xml, true));
	});

	test('writes an uncompressed tEXt chunk', () =>
	{
		const text = '<mxGraphModel/>';
		const result = writePngWithText(png(), 'mxGraphModel', text, false);
		const chunks = readChunks(result);

		assert.deepEqual(chunks.map(c => c.type), ['IHDR', 'tEXt', 'IDAT', 'IEND']);
		assert.equal(readPngXml(result), text);
	});

	test('writes the resolution in a pHYs chunk', () =>
	{
		const chunks = readChunks(writePngWithText(png(), 'dpi', '300'));
		const phys = chunks[1];

		assert.deepEqual(chunks.map(c => c.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
		assert.equal(phys.data.length, 9);
		assert.equal(phys.data.readUInt32BE(0), 11811);
		assert.equal(phys.data.readUInt32BE(4), 11811);
		assert.equal(phys.data[8], 1);
	});

	test('writes 100 dpi for a resolution that is not a number', () =>
	{
		const phys = readChunks(writePngWithText(png(), 'dpi', 'abc'))[1];

		assert.equal(phys.data.readUInt32BE(0), 3937);
	});

	test('takes a resolution and then a diagram, as the CLI export does', () =>
	{
		const result = writePngWithText(writePngWithText(png(), 'dpi', '200'), 'mxGraphModel', xml, true, true);
		const buffer = Buffer.from(result, 'base64');

		assert.deepEqual(readChunks(buffer).map(c => c.type), ['IHDR', 'pHYs', 'zTXt', 'IDAT', 'IEND']);
		assert.equal(readPngXml(buffer), xml);
	});

	test('refuses a file that is not a PNG', () =>
	{
		assert.throws(() => writePngWithText(Buffer.from('not a png file'), 'dpi', '100'),
			{message: 'PNGImageDecoder1'});
		assert.throws(() => writePngWithText(Buffer.from('short'), 'dpi', '100'),
			{message: 'PNGImageDecoder1'});
	});
});
