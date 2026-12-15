import path from 'path';

// File paths named on the command line, made absolute against the working
// directory of the process that got them. A relative name that reached the
// editor was stored in Open Recent as given and later resolved against the
// directory of another start, which gave "path not authorised"
// [jgraph/drawio-desktop#2623]. Nothing is authorised here: the caller checks
// and blesses the absolute path as before.
export function resolveArgPaths(args, cwd = process.cwd(), pathLib = path)
{
	if (!Array.isArray(args)) return args;

	return args.filter(a => typeof a === 'string' && a).map(a => pathLib.resolve(cwd, a));
}

// The file a second instance was started with, as an absolute path, or null.
// files is what that instance resolved in its own working directory and passed
// with the single instance lock. Without it the last token of its command line
// counts, resolved against its working directory and never against the
// directory of this process: Chromium may reorder that command line and add
// switches to it, so this is the fallback only.
export function getSecondInstanceFile(commandLine, workingDirectory, additionalData, pathLib = path)
{
	if (additionalData != null && Array.isArray(additionalData.files))
	{
		const files = additionalData.files.filter(f => typeof f === 'string' && pathLib.isAbsolute(f));

		return (files.length > 0) ? pathLib.resolve(files[files.length - 1]) : null;
	}

	const last = Array.isArray(commandLine) ? commandLine[commandLine.length - 1] : null;

	if (typeof last !== 'string' || !last || last.startsWith('-')) return null;

	if (pathLib.isAbsolute(last)) return pathLib.resolve(last);

	if (typeof workingDirectory !== 'string' || !pathLib.isAbsolute(workingDirectory)) return null;

	return pathLib.resolve(workingDirectory, last);
}
