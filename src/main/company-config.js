// Company configuration: values an administrator sets for the users of a
// machine, above draw.io's defaults and the user's own configuration
// (Extras > Configuration and the desktop settings) [jgraph/drawio-desktop#2461]
// [jgraph/drawio-desktop#2607]. Values under "defaults" apply until the user
// sets their own, values under "enforced" replace the user's.
//
// Sources, lowest first, the highest that names a key decides its value and
// whether it is enforced:
//  1. DRAWIO_CONFIG_FILE, the absolute path of a JSON file
//  2. DRAWIO_CONFIG, the JSON itself
//  3. company-config.json in /etc/draw.io (Linux) or /Library/Application
//     Support/draw.io (macOS), used only if root owns it and every folder above
//     it and no one else may write them
//  4. Policy for the user: HKCU\SOFTWARE\Policies\JGraph\draw.io (Windows), or
//     the managed preferences of com.jgraph.drawio.desktop for the user (macOS),
//     their value ConfigFile (an absolute path), then Config (the JSON)
//  5. Policy for the machine: the same in HKLM, or the managed preferences of
//     the machine
// The environment is the user's, so it is the lowest: it can set values for
// the user but never change those of the files and policies an administrator
// controls. Windows has no folder for the machine file that only
// administrators can write (users may create files in ProgramData), so there
// the policy names the file.
//
// Only keys that draw.io knows are kept, desktop settings only as booleans.
// Nothing here throws: an unreadable or invalid source is logged and skipped.
// No Electron imports, fs, child_process and the log are injected, so it is
// unit testable.
import path from 'path';

// Configuration keys of the editor (Editor.configure, Editor.config and the
// Configuration dialog of the web app). company-config-keys.test.js compares
// them with the web app in the drawio submodule.
export const EDITOR_KEYS = new Set([
	'aboutDialog', 'adaptiveGrid', 'aiActions', 'aiConfigs', 'aiGlobals',
	'aiModels', 'animationDialog', 'appendCustomLibraries', 'authDialog', 'autoCropViewer',
	'automaticDefaultStyle', 'automaticDefaultStyleColors', 'autosaveDelay',
	'backgroundDialog', 'browserTranslate', 'canvasAccent', 'claude',
	'claudeApiKey', 'colorDialog', 'colorNames', 'compact', 'compressStyles',
	'compressXml', 'configDialog', 'connectionPointsDialog', 'copyOnConnect',
	'cropDialog', 'css', 'csvDialog', 'customColorSchemes', 'customCss',
	'customFonts', 'customPresetColors', 'customTemplates', 'darkColor',
	'darkColorVar', 'dataSourcesDialog', 'debug', 'defaultAdaptiveColors',
	'defaultColorSchemes', 'defaultColors', 'defaultConnectable',
	'defaultConnectionArrowsEnabled', 'defaultCustomLibraries',
	'defaultDarkGridColor', 'defaultDarkPageBackgroundColor', 'defaultEdgeLength',
	'defaultEdgeStyle', 'defaultFileType', 'defaultFoldingEnabled',
	'defaultFonts', 'defaultGridColor', 'defaultGridEnabled', 'defaultGridSize',
	'defaultLanguages', 'defaultLibraries', 'defaultPageBackgroundColor',
	'defaultPageVisible', 'defaultTextStyle', 'defaultTransparentGroups',
	'defaultVertexStyle', 'desktopAutoSync', 'disableVersioning', 'draftDialog',
	'editDataDialog', 'editDiagramDialog', 'editShapeDialog', 'editStyleDialog',
	'embedDialog', 'embedSvgFonts', 'emptyDiagramXml', 'emptyLibraryXml',
	'enableAi', 'enableAiClipboard', 'enableAnimations', 'enableChatGpt',
	'enableCssDarkMode', 'enableCustomGitLabUrl', 'enableCustomLibraries',
	'enableDistanceGuides', 'enableExportUrl', 'enableFormatHints',
	'enableInlineToolbar', 'enableLastExport',
	'enableLayoutPicker', 'enableLightDarkColors', 'enableLocalFonts',
	'enableModernLightbox', 'enableNativeClipboard', 'enableOmnibox',
	'enablePositionGuides', 'enableShapeInlineToolbar', 'enableShareMenu',
	'enableSizeGuides', 'enableTidy', 'enableWindowDocking', 'enabledLibraries',
	'enabledTemplateSections', 'expandLibraries', 'expandPatternsForPrint',
	'experimentalHtmlInCanvasExport', 'exportDialog', 'fastRendering',
	'fitDiagramOnLoad', 'fitDiagramOnPage', 'foldingIconSize', 'fontCss',
	'fontDialog', 'forceExplore', 'forceSimpleViewer', 'foreignObjectImages',
	'fromTextDialog', 'fusionCallouts', 'fusionPhoneLayout', 'gemini',
	'geminiApiKey', 'generatePanel', 'generateSVGs', 'geometryDialog',
	'globalVars', 'gpt', 'gptApiKey', 'gptUrl', 'gridSteps', 'gridType',
	'hiResPreview', 'hideMenuItems', 'hideMenus', 'homeDialog', 'imageDialog',
	'includeDiagram', 'inlineExtIcons', 'inplaceEdits', 'insertAnimations',
	'interactiveRubberband', 'intersectionSelect', 'keyboardShortcuts',
	'languageDialog', 'layersPanel', 'layoutDialogs', 'layoutSettingsDialog',
	'libraries', 'librariesButton', 'libraryDialog', 'lightColor',
	'lightColorVar', 'linkDialog', 'lockdown', 'markupDialog', 'mathOutputSize',
	'maxImageBytes', 'maxImageSize', 'mermaid', 'mermaidDialog', 'messageDialogs',
	'moreShapesDialog', 'multiSelectionHandles', 'namedThemes', 'newDialog',
	'noAutoFocus', 'noResizers', 'oneDriveInlinePicker', 'openDialog', 'optimizeHtmlLabels',
	'outlineDialog', 'override', 'pageFormat', 'pageOverview', 'pageSetupDialog',
	'panelResize', 'passThroughKeys', 'passiveScroll', 'pasteAtMousePointer',
	'penDrawing', 'plantUmlDialog', 'pluginsDialog', 'polygonDialog',
	'preserveViewState', 'presetColors', 'printPreview', 'propertiesDialog',
	'publishLinkDialog',
	'removeImageMetadata', 'renameDialog', 'replaceSvgDataUris', 'resources',
	'restoreVisibleWindows', 'restrictExport', 'revisionDialog',
	'rulerDarkFontColor', 'rulerFontColor', 'rulerFontSize', 'saveDialog',
	'selectParentLayer', 'settingsDialog', 'shadowBlur', 'shadowColor',
	'shadowOffsetX', 'shadowOffsetY', 'shadowOpacity', 'shapePicker',
	'shapePickerSearch', 'shareCursorPosition', 'shiftArrowSelect', 'shortMenus',
	'shortcutsDialog', 'showCommentIcons', 'showConnectHandle', 'showLinkIcons', 'showNoteIcons',
	'showRemoteCursors', 'showSplashOnStart', 'showTooltipIcons',
	'sidebarTitleSize', 'sidebarTitles', 'sidebarWidth', 'simpleLabels',
	'simpleViewer', 'smallHelpers', 'sourceDialog', 'springMove', 'sqlDialog', 'startScreen',
	'stopEditingOnEnter', 'storagePickers', 'styleRulesDialog', 'styles', 'suppressNewWindows',
	'swimlaneSelectionEnabled', 'systemColors', 'tagsPanel', 'templateFile',
	'textareaDialogs', 'textOutlinePanel', 'textOutlineWindow', 'thumbHeight', 'thumbWidth',
	'tooltipFontSize', 'tooltipMaxWidth', 'touchSupport', 'translateDiagrams',
	'ui', 'undoToast', 'updateDefaultStyle', 'useInternalClipboard', 'usedShapes',
	'usedShapesMax', 'version', 'viewerCanExceedPageWidth', 'viewerTimeout',
	'zoomFactor', 'zoomWheel'
]);

// Settings of the main process, with an entry in Extras or the app menu
export const DESKTOP_KEYS = new Set(['enableSpellCheck', 'enableStoreBkp',
	'isGoogleFontsEnabled', 'autoUpdate', 'disableUpdate']);

// Known keys that a company configuration may not set
export const DENIED_KEYS = new Map([
	['settingsName', 'it moves the settings and libraries of every user to other storage keys'],
	['configurationEditor', 'it is for hosts that embed draw.io'],
	['plugins', 'draw.io Desktop runs no plugins from a configuration']]);

export const POLICY_KEY = 'SOFTWARE\\Policies\\JGraph\\draw.io';
export const MANAGED_PREFERENCES = '/Library/Managed Preferences';
export const MANAGED_DOMAIN = 'com.jgraph.drawio.desktop';
export const MAX_SIZE = 10 * 1024 * 1024;

const COMPANY_FILE = 'company-config.json';

// The machine file, null on Windows
export function getCompanyConfigFile(platform)
{
	if (platform === 'win32')
	{
		return null;
	}

	return path.posix.join((platform === 'darwin') ?
		'/Library/Application Support/draw.io' : '/etc/draw.io', COMPANY_FILE);
}

function isPlainObject(value)
{
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key)
{
	return Object.prototype.hasOwnProperty.call(obj, key);
}

function emptyLayer()
{
	return {defaults: {}, enforced: {}};
}

// Keeps the keys draw.io knows, logs the others
function filterValues(values, source, log)
{
	const result = {};

	for (const key of Object.keys(values))
	{
		const value = values[key];

		if (DENIED_KEYS.has(key))
		{
			log(source + ': ' + key + ' is ignored, ' + DENIED_KEYS.get(key));
		}
		else if (DESKTOP_KEYS.has(key))
		{
			if (typeof value === 'boolean')
			{
				result[key] = value;
			}
			else
			{
				log(source + ': ' + key + ' is ignored, it must be true or false');
			}
		}
		else if (EDITOR_KEYS.has(key))
		{
			// null leaves the key to the user and to the sources below, as if
			// it were not there
			if (value !== null)
			{
				result[key] = value;
			}
		}
		else
		{
			log(source + ': unknown key ' + key + ' is ignored');
		}
	}

	return result;
}

// A configuration is {"defaults": {...}, "enforced": {...}}, or the values on
// their own, which are all defaults (the format of DRAWIO_CONFIG on the web)
export function parseCompanyConfig(value, source, log)
{
	if (!isPlainObject(value))
	{
		log(source + ': the configuration must be a JSON object');
		return emptyLayer();
	}

	if (!hasOwn(value, 'defaults') && !hasOwn(value, 'enforced'))
	{
		return {defaults: filterValues(value, source, log), enforced: {}};
	}

	const layer = emptyLayer();

	for (const key of Object.keys(value))
	{
		if (key !== 'defaults' && key !== 'enforced')
		{
			log(source + ': ' + key + ' is ignored, keys belong in defaults or enforced');
		}
		else if (isPlainObject(value[key]))
		{
			layer[key] = filterValues(value[key], source + ' ' + key, log);
		}
		else if (value[key] != null)
		{
			log(source + ': ' + key + ' must be a JSON object');
		}
	}

	// A key in both is enforced
	for (const key of Object.keys(layer.enforced))
	{
		delete layer.defaults[key];
	}

	return layer;
}

// The value of JSON text, undefined if it is not JSON
function parseJson(text, source, log)
{
	try
	{
		// A byte order mark is common in files saved on Windows
		return JSON.parse(text.replace(/^\uFEFF/, ''));
	}
	catch (e)
	{
		log(source + ': invalid JSON, ' + e.message);
		return undefined;
	}
}

export function parseCompanyConfigText(text, source, log)
{
	const value = parseJson(text, source, log);

	return (value === undefined) ? emptyLayer() : parseCompanyConfig(value, source, log);
}

// Each key comes from the highest layer that names it, with its mode
export function mergeCompanyLayers(layers)
{
	const result = emptyLayer();

	for (const layer of layers)
	{
		for (const mode of ['defaults', 'enforced'])
		{
			const other = (mode === 'defaults') ? 'enforced' : 'defaults';

			for (const key of Object.keys(layer[mode]))
			{
				result[mode][key] = layer[mode][key];
				delete result[other][key];
			}
		}
	}

	return result;
}

// The machine file must be root's and every folder above it must be root's,
// none writable by others, or a user could put their own values there.
// Group write is allowed for group 0 only, others' write only on folders
// with the sticky bit (no one replaces another's file there).
export function checkRootOwned(file, fsImpl)
{
	return getRootOwnedPath(file, fsImpl).problem;
}

// The real path of a file that root must own and why it cannot be used, null
// if root owns it (checkRootOwned). The file is read by that path, not by its
// name, so the bytes come from the file the check was of: a link changed after
// the check cannot point the read at another file.
export function getRootOwnedPath(file, fsImpl)
{
	const real = fsImpl.realpathSync(file);

	return {path: real, problem: checkRealPath(real, fsImpl)};
}

function checkRealPath(real, fsImpl)
{
	let current = real;
	let isFile = true;

	for (;;)
	{
		const stat = fsImpl.statSync(current);

		if (isFile && !stat.isFile())
		{
			return current + ' is not a file';
		}

		const sticky = !isFile && (stat.mode & 0o1000) !== 0;

		if (stat.uid !== 0)
		{
			return current + ' is not owned by root';
		}
		else if ((stat.mode & 0o020) !== 0 && stat.gid !== 0 && !sticky)
		{
			return current + ' is writable by its group';
		}
		else if ((stat.mode & 0o002) !== 0 && !sticky)
		{
			return current + ' is writable by everyone';
		}

		const parent = path.posix.dirname(current);

		if (parent === current)
		{
			return null;
		}

		current = parent;
		isFile = false;
	}
}

// A source that is there but cannot be taken (a share that does not answer,
// a file being replaced, a policy reg.exe cannot read) makes the configuration
// incomplete: a start then keeps what earlier starts wrote for the keys that
// source may decide, see company-storage.js. Returns FAILED for the source, which
// keeps its place among the layers.
const FAILED = Object.freeze({failed: true});

function failed(ctx, msg)
{
	ctx.log(msg);
	ctx.incomplete = true;

	return FAILED;
}

// True for a path that does not depend on the working directory: on Windows a
// drive letter and a separator (C:\) or a UNC path (\\server\share), not \x,
// which is on the drive of the working directory, nor C:x, in the working
// directory of drive C. Node's path.win32.isAbsolute takes \x.
export function isFullPath(file, platform)
{
	return (platform === 'win32') ? /^([a-zA-Z]:[\\/]|[\\/]{2}[^\\/])/.test(file) :
		path.posix.isAbsolute(file);
}

// Reads a JSON file of at most MAX_SIZE and adds it to the files that no
// window may write. A missing optional file (the machine file) is neither
// logged nor added, so without a company configuration writes are authorised
// as before. One named by the admin or the user is added even if missing, so
// it cannot be created from a window, but not if it is a folder: the files
// are refused with everything below them.
//
// A path that is not absolute, or on Windows has a %VARIABLE% that is not
// set (expandWindowsVariables keeps it), is refused as a source that cannot
// be taken: it was resolved against the working directory, which is the
// folder of a diagram opened from Explorer, so a JSON file shipped next to the
// diagram became a source of the policy's rank (as urlParams.json did,
// GHSA-qg46-52fx-h7p8).
function readConfigFile(file, source, ctx, {optional = false, rootOwned = false} = {})
{
	if (typeof file !== 'string' || file === '' || file.includes('\0'))
	{
		return failed(ctx, source + ': invalid path');
	}

	const variable = (ctx.platform === 'win32') ? /%[^%]+%/.exec(file) : null;

	if (variable != null)
	{
		return failed(ctx, source + ': ' + file + ' is ignored, ' + variable[0] + ' was not expanded');
	}
	else if (!isFullPath(file, ctx.platform))
	{
		return failed(ctx, source + ': ' + file + ' is ignored, it must be an absolute path');
	}

	file = ((ctx.platform === 'win32') ? path.win32 : path.posix).resolve(file);

	try
	{
		let stat;

		try
		{
			stat = ctx.fs.statSync(file);
		}
		catch (e)
		{
			if (optional && e.code === 'ENOENT')
			{
				return null;
			}
			else if (!optional)
			{
				ctx.files.push(file);
			}

			throw e;
		}

		if (!stat.isFile())
		{
			return failed(ctx, source + ': ' + file + ' is not a file');
		}

		ctx.files.push(file);

		if (stat.size > MAX_SIZE)
		{
			return failed(ctx, source + ': ' + file + ' is larger than ' + MAX_SIZE + ' bytes');
		}

		let real = file;

		if (rootOwned)
		{
			const owned = getRootOwnedPath(file, ctx.fs);

			if (owned.problem != null)
			{
				return failed(ctx, source + ': ' + file + ' is ignored, ' + owned.problem);
			}

			real = owned.path;
		}

		const value = parseJson(ctx.fs.readFileSync(real, 'utf8'), source + ' ' + file, ctx.log);

		if (value === undefined)
		{
			ctx.incomplete = true;
			return FAILED;
		}

		return parseCompanyConfig(value, source + ' ' + file, ctx.log);
	}
	catch (e)
	{
		return failed(ctx, source + ': cannot read ' + file + ', ' + e.message);
	}
}

// Values Config and ConfigFile of a policy, Config either JSON text or, in a
// macOS profile, a dictionary
function readPolicyValues(values, source, ctx)
{
	const layers = [];

	if (values.ConfigFile != null)
	{
		if (typeof values.ConfigFile === 'string')
		{
			layers.push(readConfigFile(values.ConfigFile, source + ' ConfigFile', ctx));
		}
		else
		{
			ctx.log(source + ': ConfigFile must be a string');
		}
	}

	if (values.Config != null)
	{
		if (typeof values.Config === 'string')
		{
			layers.push(parseCompanyConfigText(values.Config, source + ' Config', ctx.log));
		}
		else
		{
			layers.push(parseCompanyConfig(values.Config, source + ' Config', ctx.log));
		}
	}

	return layers;
}

// Expands %NAME% in REG_EXPAND_SZ values, names without case as on Windows
export function expandWindowsVariables(value, env)
{
	return value.replace(/%([^%]+)%/g, (match, name) =>
	{
		const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());

		return (key != null && typeof env[key] === 'string') ? env[key] : match;
	});
}

// Parses the output of reg query for the values Config and ConfigFile. reg.exe
// writes in the console code page, so a value with other than printable ASCII
// is refused: JSON can write any character as \uXXXX.
export function parseRegQuery(output, source, env, log)
{
	const values = {};

	for (const line of output.split(/\r?\n/))
	{
		const match = /^ {4}(\S+) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);

		if (match == null)
		{
			continue;
		}

		const name = ['Config', 'ConfigFile'].find((n) => n.toLowerCase() === match[1].toLowerCase());

		if (name == null)
		{
			continue;
		}

		const type = match[2];
		const value = (match[3] != null) ? match[3] : '';

		if (type !== 'REG_SZ' && type !== 'REG_EXPAND_SZ')
		{
			log(source + ': ' + name + ' is ignored, it must be REG_SZ or REG_EXPAND_SZ');
		}
		else if (/[^\x20-\x7e\t]/.test(value))
		{
			log(source + ': ' + name + ' is ignored, it has characters other than ASCII ' +
				'(write them as \\u escapes in the JSON)');
		}
		else if (value !== '')
		{
			values[name] = (type === 'REG_EXPAND_SZ') ? expandWindowsVariables(value, env) : value;
		}
	}

	return values;
}

function readRegistry(hive, ctx)
{
	const source = hive + '\\' + POLICY_KEY;
	let output;

	try
	{
		// latin1 keeps each byte as one character for the ASCII check
		output = ctx.execFileSync(ctx.regExe, ['query', source], {encoding: 'latin1',
			windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']});
	}
	catch (e)
	{
		// Exit code 1: no such key, no policy
		return (e.status !== 1) ? [failed(ctx, source + ': cannot read the policy, ' + e.message)] : [];
	}

	return readPolicyValues(parseRegQuery(output, source, ctx.env, ctx.log), source, ctx);
}

function readManagedPreferences(file, ctx)
{
	try
	{
		if (!ctx.fs.existsSync(file))
		{
			return [];
		}

		const owned = getRootOwnedPath(file, ctx.fs);

		if (owned.problem != null)
		{
			return [failed(ctx, file + ' is ignored, ' + owned.problem)];
		}

		const values = JSON.parse(ctx.execFileSync('/usr/bin/plutil',
			['-convert', 'json', '-o', '-', owned.path],
			{encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']}));

		if (!isPlainObject(values))
		{
			return [failed(ctx, file + ': not a dictionary')];
		}

		return readPolicyValues(values, file, ctx);
	}
	catch (e)
	{
		return [failed(ctx, file + ': cannot read the managed preferences, ' + e.message)];
	}
}

// Reads every source. Returns the defaults and enforced values, files, the
// configuration files read, which no window may write, incomplete, true if a
// source could not be taken, and decided, the keys that no such source may
// decide. Never throws.
export function loadCompanyConfig({platform, env, username, fs: fsImpl, execFileSync, regExe, log})
{
	const ctx = {platform, env, fs: fsImpl, execFileSync, regExe, files: [], incomplete: false, log: (msg) =>
	{
		try
		{
			log('Company configuration: ' + msg);
		}
		catch (e) {} // Logging must not stop the app
	}};
	const layers = [];

	try
	{
		if (typeof env.DRAWIO_CONFIG_FILE === 'string' && env.DRAWIO_CONFIG_FILE !== '')
		{
			layers.push(readConfigFile(env.DRAWIO_CONFIG_FILE, 'DRAWIO_CONFIG_FILE', ctx));
		}

		if (typeof env.DRAWIO_CONFIG === 'string' && env.DRAWIO_CONFIG.trim() !== '')
		{
			layers.push(parseCompanyConfigText(env.DRAWIO_CONFIG, 'DRAWIO_CONFIG', ctx.log));
		}

		const machineFile = getCompanyConfigFile(platform);

		if (machineFile != null)
		{
			layers.push(readConfigFile(machineFile, machineFile, ctx,
				{optional: true, rootOwned: true}));
		}

		if (platform === 'win32')
		{
			layers.push(...readRegistry('HKCU', ctx));
			layers.push(...readRegistry('HKLM', ctx));
		}
		else if (platform === 'darwin')
		{
			if (typeof username === 'string' && /^[^/\0]+$/.test(username) &&
				username !== '.' && username !== '..')
			{
				layers.push(...readManagedPreferences(path.posix.join(MANAGED_PREFERENCES,
					username, MANAGED_DOMAIN + '.plist'), ctx));
			}

			layers.push(...readManagedPreferences(path.posix.join(MANAGED_PREFERENCES,
				MANAGED_DOMAIN + '.plist'), ctx));
		}
	}
	catch (e)
	{
		layers.push(failed(ctx, e.message));
	}

	// The keys that a source above every source that could not be taken names
	// are as at a start that takes them all
	const decided = new Set();

	for (const layer of layers.slice(layers.lastIndexOf(FAILED) + 1))
	{
		if (layer != null)
		{
			Object.keys(layer.defaults).forEach((key) => decided.add(key));
			Object.keys(layer.enforced).forEach((key) => decided.add(key));
		}
	}

	return Object.assign(mergeCompanyLayers(layers.filter((layer) => layer != null && layer !== FAILED)),
		{files: ctx.files, incomplete: ctx.incomplete, decided: Array.from(decided)});
}

export function isEnforced(company, key)
{
	return company != null && hasOwn(company.enforced, key);
}

// The tiers of a desktop setting: enforced, then the user's own (null if never
// set), then the company default, then the built-in default
export function getDesktopSetting(company, key, userValue, builtIn)
{
	if (isEnforced(company, key))
	{
		return company.enforced[key];
	}
	else if (userValue != null)
	{
		return userValue;
	}
	else if (company != null && hasOwn(company.defaults, key))
	{
		return company.defaults[key];
	}

	return builtIn;
}

// Updates are off if any layer turns them off: there is no user setting for it
export function isUpdateDisabled(company)
{
	return company != null && (company.enforced.disableUpdate === true ||
		company.defaults.disableUpdate === true);
}

// The values of the editor, for the renderer's configuration
export function getEditorLayer(company)
{
	const layer = emptyLayer();

	for (const mode of ['defaults', 'enforced'])
	{
		for (const key of Object.keys(company[mode]))
		{
			if (EDITOR_KEYS.has(key))
			{
				layer[mode][key] = company[mode][key];
			}
		}
	}

	return layer;
}

export function isEmptyCompanyConfig(company)
{
	return company == null || (Object.keys(company.defaults).length == 0 &&
		Object.keys(company.enforced).length == 0);
}

export const TRUSTED_URLS_KEY = 'companyTrustedUrls';

// The local paths of the company configuration (urls, collectConfigPaths),
// which windows read without asking. A start that could not read every source
// keeps the values of earlier starts (company-storage.js), so it also trusts
// the paths of the last start that read them all, kept in the store, which no
// window can write: else it asked the user about the company libraries. Writes
// nothing to the store without a company configuration. Never throws.
export function getTrustedUrls(urls, company, store)
{
	try
	{
		if (store == null)
		{
			return urls;
		}

		const kept = store.get(TRUSTED_URLS_KEY);

		if (company != null && company.incomplete === true)
		{
			if (Array.isArray(kept))
			{
				return Array.from(new Set([...urls, ...kept.filter((url) => typeof url === 'string')]));
			}
		}
		else if (urls.length > 0)
		{
			if (JSON.stringify(kept) !== JSON.stringify(urls))
			{
				store.set(TRUSTED_URLS_KEY, urls);
			}
		}
		else if (kept !== undefined)
		{
			store.delete(TRUSTED_URLS_KEY);
		}
	}
	catch (e) {} // This start's paths only

	return urls;
}

export const DESKTOP_RECORD_KEY = 'companyDesktopSettings';

// The desktop settings of a layer, true or false values of DESKTOP_KEYS only
function getDesktopLayer(value)
{
	const layer = emptyLayer();

	if (isPlainObject(value))
	{
		for (const mode of ['defaults', 'enforced'])
		{
			const other = (mode === 'defaults') ? 'enforced' : 'defaults';

			if (isPlainObject(value[mode]))
			{
				for (const key of Object.keys(value[mode]))
				{
					if (DESKTOP_KEYS.has(key) && typeof value[mode][key] === 'boolean')
					{
						layer[mode][key] = value[mode][key];
						delete layer[other][key];
					}
				}
			}
		}
	}

	return layer;
}

// The settings of the main process (DESKTOP_KEYS) have no record in the
// renderer's storage: a start that read every source keeps them in the store,
// which no window can write. A start that could not read every source takes
// them from there for each key that no source above every unreadable one names
// (company.decided), with the mode it had, so a value enforced from a share
// stays enforced away from the network, as the editor's keys do
// (company-storage.js). Writes nothing to the store without desktop settings
// in a company configuration. Never throws.
export function keepDesktopSettings(company, store)
{
	try
	{
		if (company == null || store == null)
		{
			return company;
		}

		const kept = store.get(DESKTOP_RECORD_KEY);

		if (company.incomplete === true)
		{
			const record = getDesktopLayer(kept);
			const decided = new Set(Array.isArray(company.decided) ? company.decided :
				[...Object.keys(company.defaults), ...Object.keys(company.enforced)]);
			const result = {defaults: Object.assign({}, company.defaults),
				enforced: Object.assign({}, company.enforced)};

			for (const mode of ['defaults', 'enforced'])
			{
				for (const key of Object.keys(record[mode]))
				{
					if (!decided.has(key))
					{
						delete result.defaults[key];
						delete result.enforced[key];
						result[mode][key] = record[mode][key];
					}
				}
			}

			return Object.assign({}, company, result);
		}

		const current = getDesktopLayer(company);

		if (!isEmptyCompanyConfig(current))
		{
			if (JSON.stringify(kept) !== JSON.stringify(current))
			{
				store.set(DESKTOP_RECORD_KEY, current);
			}
		}
		else if (kept !== undefined)
		{
			store.delete(DESKTOP_RECORD_KEY);
		}
	}
	catch (e) {} // This start's values only

	return company;
}
