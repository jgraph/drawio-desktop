import path from 'path';

// Returns true if p is the folder or a path inside it. Windows compares
// without case, as its file systems do, and lowercases like path.win32 does
// in relative(): a path in other capitals than the folder (a drive letter
// typed in lower case, a shortcut with other capitals) is still inside
export function isInsideFolder(p, folder, ignoreCase, pathImpl = path)
{
	if (typeof p !== 'string' || !p || typeof folder !== 'string' || !folder)
	{
		return false;
	}

	let file = pathImpl.resolve(p);
	let dir = pathImpl.resolve(folder);

	if (ignoreCase)
	{
		file = file.toLowerCase();
		dir = dir.toLowerCase();
	}

	if (file === dir)
	{
		return true;
	}

	return file.startsWith(dir.endsWith(pathImpl.sep) ? dir : dir + pathImpl.sep);
}

export function isInsideFolders(p, folders, ignoreCase, pathImpl = path)
{
	return folders.some(folder => isInsideFolder(p, folder, ignoreCase, pathImpl));
}

// The error for a file in the folder the app runs from. The renderer shows the
// message after its own "Error saving file" or "Error loading file", so it
// says what to do instead of only "path not authorised"
// [jgraph/drawio#5631]
export function appFolderError(folder, pathImpl = path)
{
	return new Error('draw.io can\'t open or save files inside its own program folder (' +
		pathImpl.resolve(folder) + '). Please choose another folder.');
}
