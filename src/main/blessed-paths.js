// Paths blessed by 31.5.2 and older were canonicalised with Node's JS walker
// (fs.realpathSync), which keeps a mapped or subst drive letter and the case
// as given, where the checks now use the native realpath (\\server\share, the
// substituted folder, the case on disk), so their files were refused until
// opened again [jgraph/drawio-desktop#2559]. Returns [old, native] for each
// path to replace. A path is only converted if the JS walker finds no link in
// it: then the two forms name the same file and only the spelling changes. A
// path through a link (the lexical name of a link the user opened, or a file
// replaced by a link since) is left alone, so a link planted later is not
// authorised by the conversion. Missing and unreachable paths stay as they
// are and are counted in failed, so they can be tried again later. Runs one
// path at a time so an unreachable network drive holds one thread of the pool,
// not all of them.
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

			if (native !== p && await realpathWalker(p) === p)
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
