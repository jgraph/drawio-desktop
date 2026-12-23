import zlib from 'zlib';

const PNG_CHUNK_IDAT = 1229209940;

// Returns the PNG with a chunk inserted before its first IDAT: zTXt (compressed)
// or tEXt with the text under key, or pHYs with the resolution in dpi if key is
// 'dpi'. The text of a zTXt chunk is URL encoded, as readPngXml reads it. The
// chunk CRC covers the type and the data. Throws if the buffer is not a PNG
//NOTE: Key length must not be longer than 79 bytes (not checked)
export function writePngWithText(origBuff, key, text, compressed, base64encoded)
{
	var isDpi = key == 'dpi';
	var inOffset = 0;
	var outOffset = 0;
	var data = text;
	var dataLen = isDpi? 9 : key.length + data.length + 1; //we add 1 zeros with non-compressed data, for pHYs it's 2 of 4-byte-int + 1 byte

	//prepare compressed data to get its size
	if (compressed)
	{
		// PNG zTXt requires an RFC 1950 zlib datastream, not raw deflate
		// [jgraph/drawio-desktop#2425]
		data = zlib.deflateSync(encodeURIComponent(text));
		dataLen = key.length + data.length + 2; //we add 2 zeros with compressed data
	}

	// 12 = chunk framing overhead: length(4) + type(4) + CRC(4)
	var outBuff = Buffer.allocUnsafe(origBuff.length + dataLen + 12);

	try
	{
		var magic1 = origBuff.readUInt32BE(inOffset);
		inOffset += 4;
		var magic2 = origBuff.readUInt32BE(inOffset);
		inOffset += 4;

		if (magic1 != 0x89504e47 && magic2 != 0x0d0a1a0a)
		{
			throw new Error("PNGImageDecoder0");
		}

		outBuff.writeUInt32BE(magic1, outOffset);
		outOffset += 4;
		outBuff.writeUInt32BE(magic2, outOffset);
		outOffset += 4;
	}
	catch (e)
	{
		throw new Error("PNGImageDecoder1", {cause: e});
	}

	while (inOffset < origBuff.length)
	{
		var length = origBuff.readInt32BE(inOffset);
		inOffset += 4;
		var type = origBuff.readInt32BE(inOffset)
		inOffset += 4;

		if (type == PNG_CHUNK_IDAT)
		{
			// Insert zTXt chunk before IDAT chunk
			outBuff.writeInt32BE(dataLen, outOffset);
			outOffset += 4;

			var typeSignature = isDpi? 'pHYs' : (compressed ? "zTXt" : "tEXt");
			outBuff.write(typeSignature, outOffset);

			// CRC covers chunk type + chunk data — start of range is the type field
			var crcStart = outOffset;
			outOffset += 4;

			if (isDpi)
			{
				var dpm = Math.round(parseInt(text) / 0.0254) || 3937; //One inch is equal to exactly 0.0254 meters. 3937 is 100dpi

				outBuff.writeInt32BE(dpm, outOffset);
				outBuff.writeInt32BE(dpm, outOffset + 4);
				outBuff.writeInt8(1, outOffset + 8);
				outOffset += 9;
			}
			else
			{
				outBuff.write(key, outOffset);
				outOffset += key.length;
				outBuff.writeInt8(0, outOffset);
				outOffset ++;

				if (compressed)
				{
					outBuff.writeInt8(0, outOffset);
					outOffset ++;
					data.copy(outBuff, outOffset);
				}
				else
				{
					outBuff.write(data, outOffset);
				}

				outOffset += data.length;
			}

			// CRC-32 of ISO 3309 as the PNG specification requires (unsigned)
			outBuff.writeUInt32BE(zlib.crc32(outBuff.subarray(crcStart, outOffset)), outOffset);
			outOffset += 4;

			// Writes the IDAT chunk after the zTXt
			outBuff.writeInt32BE(length, outOffset);
			outOffset += 4;
			outBuff.writeInt32BE(type, outOffset);
			outOffset += 4;

			origBuff.copy(outBuff, outOffset, inOffset);

			// Encodes the buffer using base64 if requested
			return base64encoded? outBuff.toString('base64') : outBuff;
		}

		outBuff.writeInt32BE(length, outOffset);
		outOffset += 4;
		outBuff.writeInt32BE(type, outOffset);
		outOffset += 4;

		origBuff.copy(outBuff, outOffset, inOffset, inOffset + length + 4);// +4 to move past the crc

		inOffset += length + 4;
		outOffset += length + 4;
	}
}
