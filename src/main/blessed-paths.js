// Paths blessed by 31.5.2 and older were canonicalised with Node's JS walker
// (fs.realpathSync), which keeps a mapped or subst drive letter and the case
// as given, where the checks now use the native realpath (\\server\share, the
// substituted folder, the case on disk), so their files were refused until
// opened again [jgraph/drawio-desktop#2559]. Returns [old, native] for each
// path to replace. A path is only converted if the JS walker finds no link in
// it just before and just after a second native call that gives the same form
// as the first: then the two forms name the same file and only the spelling
// changes. One walker call after the native call was not enough: a link put in
// a folder of the path for the native call and replaced by a real folder
// before the walker call got the link's target authorised. A path through a
// link (the lexical name of a link the user opened, or a file replaced by a
// link since) is left alone, so a link planted later is not authorised by the
// conversion. Missing and unreachable paths stay as they are and are counted
// in failed, so they can be tried again later. Runs one path at a time so an
// unreachable network drive holds one thread of the pool, not all of them.
export async function getNativeForms(paths, realpathNative, realpathWalker)
{
	const forms = [];
	let failed = 0;

	for (const p of paths)
	{
		if (typeof p !== 'string' || !p)
		{
			continue;
		}

		try
		{
			const native = await realpathNative(p);

			if (native !== p && await realpathWalker(p) === p &&
				await realpathNative(p) === native && await realpathWalker(p) === p)
			{
				forms.push([p, native]);
			}
		}
		catch (e)
		{
			// Gone, offline or no realpath on this file system
			failed++;
		}
	}

	return {forms, failed};
}

// Returns a function that calls convert at most once for each path and gives
// later calls for that path the same promise, whatever its result. A check of
// a remembered path converts that path on its own, and a failed path (a file
// deleted since, a drive that is offline) kept the start-up conversion from
// finishing at every start, so the renderer could have one path checked again
// and again for as long as the app ran
export function onceForEachPath(convert)
{
	const conversions = new Map();

	return (p) =>
	{
		let conversion = conversions.get(p);

		if (conversion == null)
		{
			conversion = convert(p);
			conversions.set(p, conversion);
		}

		return conversion;
	};
}

// The remembered paths are a Set in the order they were blessed, and only the
// newest max are stored (getNewestPaths). A path that a check finds is in use,
// so it moves to the newest end (moveToNewest): a library restored at every
// start was otherwise dropped once 500 other files had been opened, and then
// refused with no message. It only moves when it is older than the newest
// keep, so the store is not written at every read. Only paths that are in the
// Set already are moved, so no path becomes allowed by this.
export function moveToNewest(paths, p, keep)
{
	let index = 0;

	for (const q of paths)
	{
		if (q === p)
		{
			if (paths.size - index <= keep)
			{
				return false;
			}

			paths.delete(p);
			paths.add(p);

			return true;
		}

		index++;
	}

	return false;
}

// The newest max of paths, the ones that are stored
export function getNewestPaths(paths, max)
{
	const arr = Array.from(paths);

	return (arr.length > max) ? arr.slice(arr.length - max) : arr;
}
