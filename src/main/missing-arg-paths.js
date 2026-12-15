import fs from 'fs';
import path from 'path';

// Paths named on the command line that did not exist at start-up. Reading one
// gives the file's own error instead of "path not authorised", so a mistyped
// option such as x for -x says that there is no such file [jgraph/drawio#5867].
// Unlike blessed paths they grant no write and are not stored: a typo must not
// become a lasting grant to create that file. A file that appears at one of
// these paths later is readable for the rest of the session, a link there is
// not: canonicalisePath gives the realpath of its target.
export function createMissingArgPaths(realpathNative = fs.realpathSync.native)
{
	const paths = new Set();

	return {
		// Adds both forms that canonicalisePath gives a missing file: the
		// native realpath of its folder with its name, or the resolved path
		// where that folder has no realpath
		add(p)
		{
			if (typeof p !== 'string' || !p || p.includes('\0')) return;

			const resolved = path.resolve(p);
			paths.add(resolved);

			try
			{
				paths.add(path.join(realpathNative(path.dirname(resolved)), path.basename(resolved)));
			}
			catch (e) {} // Missing folder or no realpath on this file system
		},

		// realpath is the canonical path from canonicalisePath
		has(realpath)
		{
			return paths.has(realpath);
		}
	};
}
