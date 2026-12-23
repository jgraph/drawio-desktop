import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';

// The app's settings in config.json in userData, kept as electron-store 11 kept
// them so that older and newer releases share the file: JSON with tab indents,
// read again at every access, as another draw.io process (a CLI export) may have
// changed it, and written to a new file next to it that then replaces it

// Antivirus and search indexers hold files open for a moment on Windows, which
// fails an open, read or rename with EBUSY or EPERM. electron-store (through
// atomically) tried again for one second
const RETRY_CODES = new Set(['EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY', 'EACCES', 'EPERM']);
const RETRY_TIMEOUT = 1000;
const RETRY_WAIT = 20;
const waitArray = new Int32Array(new SharedArrayBuffer(4));

function retry(fn)
{
	const end = Date.now() + RETRY_TIMEOUT;

	for (;;)
	{
		try
		{
			return fn();
		}
		catch (e)
		{
			if (!RETRY_CODES.has(e.code) || Date.now() >= end)
			{
				throw e;
			}

			Atomics.wait(waitArray, 0, 0, RETRY_WAIT);
		}
	}
}

// Keys are names: electron-store read a dot as a path into nested objects, so a
// release before this one would not find a value set under a key with a dot
function checkKey(key)
{
	if (typeof key !== 'string' || key.length == 0 || key.includes('.'))
	{
		throw new TypeError('Invalid settings key: ' + key);
	}
}

// Writes a new file next to the settings (or next to the file a link names, which
// keeps the link) and renames it over them, so a crash never leaves half a file
function writeReplacing(filePath, text)
{
	let target = filePath;
	let stat = null;

	try
	{
		target = fs.realpathSync(filePath);
		stat = fs.statSync(target);
	}
	catch (e)
	{
		// No file yet, or a link to none: written as named
	}

	const tempPath = target + '.tmp-' + Date.now() + randomBytes(3).toString('hex');
	const fd = retry(() => fs.openSync(tempPath, 'wx', 0o666));
	let renamed = false;

	try
	{
		try
		{
			fs.writeFileSync(fd, text, 'utf8');
			fs.fsyncSync(fd);

			// Settings of another user stay theirs when root writes them, as
			// sudo does on systems that keep HOME
			if (stat != null && process.geteuid != null && process.geteuid() === 0 &&
				(stat.uid !== 0 || stat.gid !== 0))
			{
				try
				{
					fs.fchownSync(fd, stat.uid, stat.gid);
				}
				catch (e)
				{
					// Kept as root's
				}
			}
		}
		finally
		{
			fs.closeSync(fd);
		}

		retry(() => fs.renameSync(tempPath, target));
		renamed = true;
	}
	finally
	{
		if (!renamed)
		{
			try
			{
				fs.unlinkSync(tempPath);
			}
			catch (e)
			{
				// Already gone
			}
		}
	}
}

export default class SettingsStore
{
	// Throws if the file cannot be read or is not JSON, and leaves it as it is
	constructor(filePath)
	{
		this.path = filePath;
		this.#read();
	}

	#read()
	{
		let text;

		try
		{
			text = retry(() => fs.readFileSync(this.path, 'utf8'));
		}
		catch (e)
		{
			if (e.code === 'ENOENT')
			{
				return Object.create(null);
			}

			throw e;
		}

		const data = JSON.parse(text);

		return Object.assign(Object.create(null),
			(data != null && typeof data === 'object' && !Array.isArray(data)) ? data : null);
	}

	#write(data)
	{
		const text = JSON.stringify(data, undefined, '\t');
		fs.mkdirSync(path.dirname(this.path), {recursive: true});

		// electron-store wrote snaps in place (sindresorhus/conf#82), and in place
		// when Windows refused a rename with EXDEV (sindresorhus/electron-store#106)
		if (process.env.SNAP)
		{
			fs.writeFileSync(this.path, text, {mode: 0o666});
			return;
		}

		try
		{
			writeReplacing(this.path, text);
		}
		catch (e)
		{
			if (e.code !== 'EXDEV')
			{
				throw e;
			}

			fs.writeFileSync(this.path, text, {mode: 0o666});
		}
	}

	get size()
	{
		return Object.keys(this.#read()).length;
	}

	get(key)
	{
		checkKey(key);
		const data = this.#read();

		return Object.hasOwn(data, key) ? data[key] : undefined;
	}

	set(key, value)
	{
		checkKey(key);

		if (value === undefined || typeof value === 'function' || typeof value === 'symbol')
		{
			throw new TypeError('Settings value of ' + key + ' is not JSON: ' + typeof value);
		}

		const data = this.#read();
		data[key] = value;
		this.#write(data);
	}

	delete(key)
	{
		checkKey(key);
		const data = this.#read();
		delete data[key];
		this.#write(data);
	}
}
