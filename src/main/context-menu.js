// The menu of a right click in a page: text fields, selected text and images,
// with the items electron-context-menu 5 showed for the options draw.io gave
// it, less Save Image, which saved into Downloads without asking. The diagram
// has a menu of its own: the page cancels the event there and Electron sends
// none. No Electron imports, Menu is injected, so it is unit testable.

const separator = {type: 'separator'};

// Leaves out leading, trailing and repeated separators
function dropSeparators(items)
{
	const result = [];

	for (const item of items)
	{
		if (item.type != 'separator' || (result.length > 0 && result.at(-1).type != 'separator'))
		{
			result.push(item);
		}
	}

	if (result.at(-1)?.type == 'separator')
	{
		result.pop();
	}

	return result;
}

// Returns the template for the context-menu params of Electron, whose items act
// on contents, the webContents that sent them
export function getContextMenuTemplate(params, contents, showInspect)
{
	const flags = params.editFlags;
	const hasText = params.selectionText.length > 0;
	const isMisspelled = hasText && params.isEditable && params.misspelledWord.length > 0;
	const isImage = params.mediaType == 'image';
	const items = [];

	// The window can close while its menu is open
	const run = (fn) => () =>
	{
		if (!contents.isDestroyed())
		{
			fn();
		}
	};

	if (isMisspelled)
	{
		if (params.dictionarySuggestions.length > 0)
		{
			for (const suggestion of params.dictionarySuggestions)
			{
				items.push({label: suggestion, click: run(() => contents.replaceMisspelling(suggestion))});
			}
		}
		else
		{
			items.push({label: 'No Guesses Found', enabled: false});
		}

		items.push(separator, {label: '&Learn Spelling', click: run(() =>
			contents.session.addWordToSpellCheckerDictionary(params.misspelledWord))}, separator);
	}

	if (params.isEditable)
	{
		items.push({label: 'Cu&t', enabled: flags.canCut && hasText, click: run(() => contents.cut())});
	}

	if (params.isEditable || hasText)
	{
		items.push({label: '&Copy', enabled: flags.canCopy && hasText, click: run(() => contents.copy())});
	}

	if (params.isEditable)
	{
		items.push({label: '&Paste', enabled: flags.canPaste, click: run(() => contents.paste())},
			{label: 'Paste and &Match Style', enabled: flags.canPaste, click: run(() => contents.pasteAndMatchStyle())});
	}

	items.push({label: 'Select &All', click: run(() => contents.selectAll())}, separator);

	if (isImage)
	{
		// No will-download handler sets a path, so Electron asks where to save it
		items.push({label: 'Sa&ve Image As…', click: run(() => contents.downloadURL(params.srcURL))});
	}

	// A canvas has no URL, copyImageAt copies its pixels
	if (isImage || params.mediaType == 'canvas')
	{
		items.push({label: 'Cop&y Image', click: run(() => contents.copyImageAt(params.x, params.y))});
	}

	if (showInspect)
	{
		items.push(separator, {label: 'I&nspect Element', click: run(() =>
		{
			contents.inspectElement(params.x, params.y);

			// Raises DevTools when they are open but behind
			contents.devToolsWebContents?.focus();
		})});
	}

	return dropSeparators(items);
}

// Shows the menu in every window from when it opens
export function attachContextMenus(electron, showInspect)
{
	electron.app.on('browser-window-created', (event, win) =>
	{
		const contents = win.webContents;

		contents.on('context-menu', (e, params) =>
		{
			electron.Menu.buildFromTemplate(getContextMenuTemplate(params, contents, showInspect)).popup({
				window: win,
				// Lets macOS add its own items, like Writing Tools and AutoFill
				frame: params.frame ?? undefined,
				sourceType: params.menuSourceType
			});
		});
	});
}
