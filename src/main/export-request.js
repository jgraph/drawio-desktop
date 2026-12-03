// Runs an export of an editor window as a request of its own, so that its
// answer goes to the caller that asked for it and ends its own export window,
// also if exports overlap.
// No Electron imports, exportDiagram is injected, so it is unit testable.

// Returns a promise of the data of the export. It rejects with an error, which
// has an empty message if the export gives none.
export function requestExport(exportDiagram, params)
{
	return new Promise((resolve, reject) =>
	{
		const event = {
			reply: (channel, data) =>
			{
				if (channel == 'export-success')
				{
					resolve(data);
				}
				else
				{
					reject((data instanceof Error) ? data :
						new Error((data != null) ? String(data) : ''));
				}

				// Not in a callback of the window that it destroys, eg. of print()
				setImmediate(() =>
				{
					// Not set if the export has no window
					if (event.finalize != null)
					{
						event.finalize();
					}
				});
			}
		};

		exportDiagram(event, params, true);
	});
};
