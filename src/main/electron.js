import fs from 'fs';
import { promises as fsProm } from 'fs';
import os from 'os';
import path from 'path';
import url from 'url';
import {Menu as menu, shell, dialog, session, screen, webContents, ClipboardItem, 
		clipboard, nativeImage, nativeTheme, ipcMain, app, BrowserWindow} from 'electron';
import crc from 'crc';
import zlib from 'zlib';
import log from'electron-log';
import { parseDrawioArgs, formatHelp, getSvgExportArgs, validFormatRegExp as validFormatRegExpImport } from './args.js';
import { parseLastWinSize, placeWindowOnDisplays } from './window-bounds.js';
import { getUpdateChannel } from './update-channel.js';
import { getUpdateMode, getReleaseUrl } from './update-mode.js';
import { listExportFiles, lexists, openExportFile } from './export-files.js';
import { getExportTitle } from './export-title.js';
import { getSystem32Path } from './system-path.js';
import { writeBackupFile } from './backup-file.js';
import { getPrintOptions } from './print-options.js';
import { readPngXml } from './png-xml.js';
import { readPdfXml } from './pdf-xml.js';
import { buildHtmlExport } from './html-export.js';
import { requestExport } from './export-request.js';
import FileWatcher from './file-watcher.js';
import { ConfigPathGrants, collectConfigPaths } from './config-paths.js';
import { loadCompanyConfig, getDesktopSetting, isEnforced, isUpdateDisabled,
	getEditorLayer, getTrustedUrls, keepDesktopSettings } from './company-config.js';
import { getCompanyReply } from './company-storage.js';
import { isInsideFolders, appFolderError, getAppBaseDir } from './folder-guard.js';
import { getNativeForms, onceForEachPath, moveToNewest, getNewestPaths } from './blessed-paths.js';
import { createMissingArgPaths } from './missing-arg-paths.js';
import { resolveArgPaths, getSecondInstanceFile } from './arg-paths.js';
import { getUrlParams, getUrlParamsFiles } from './url-params.js';
import AppMenu from './app-menu.js';
import elecUpPkg from 'electron-updater';
const {autoUpdater} = elecUpPkg;
import {PDFDocument, PDFHexString, PDFName} from '@cantoo/pdf-lib';
import Store from 'electron-store';
import ProgressBar from './progress-bar.js';
import contextMenu from 'electron-context-menu';
import {spawn, execFile, execFileSync} from 'child_process';
import {disableUpdate as disUpPkg} from './disableUpdate.js';

// electron-store's when-exit hooks SIGTRAP. A V8 fatal error ends in a trap
// instruction, and on arm64 the handler returns to that same instruction, so
// the process spins forever instead of crashing
process.removeAllListeners('SIGTRAP');

let store;

try
{
	store = new Store();
}
catch (e)
{
	console.error('Failed to initialize electron-store:', e);
	store = null;
}

function getUserName()
{
	try
	{
		return os.userInfo().username;
	}
	catch (e)
	{
		return null;
	}
}

// Values an administrator sets above the user's, defaults or enforced, from
// files, policies and DRAWIO_CONFIG(_FILE). Read once, before anything that
// depends on the settings. Problems go to the log, see company-config.js.
// A start that cannot read every source keeps the desktop settings of the
// last one that could [jgraph/drawio-desktop#2461] [jgraph/drawio-desktop#2607]
const companyConfig = keepDesktopSettings(loadCompanyConfig({
	platform: process.platform,
	env: process.env,
	username: (process.platform === 'darwin') ? getUserName() : null,
	fs: fs,
	execFileSync: execFileSync,
	regExe: getSystem32Path('reg.exe'),
	log: (msg) => log.error(msg)
}), store);
const companyEditorConfig = getEditorLayer(companyConfig);

// One-shot migration: detect whether this is a fresh install or an update,
// so we can seed the drawio Configuration's defaultAdaptiveColors accordingly.
// 'auto' for fresh installs (matches drawio.com behaviour), 'simple' for
// updates (preserves what desktop users have been seeing historically).
// Returns 'auto' / 'simple' / 'none' on the first launch with this code,
// null on every subsequent launch. Safe to call before app.whenReady().
function detectInitialAdaptiveColorsDefault()
{
	if (store == null) return null;

	const MIGRATION_KEY = 'adaptiveColorsDefaultMigrated';

	if (store.get(MIGRATION_KEY)) return null;

	let hadPriorState = store.size > 0;

	if (!hadPriorState)
	{
		try
		{
			const lsPath = path.join(app.getPath('userData'), 'Local Storage', 'leveldb');
			hadPriorState = fs.existsSync(lsPath) && fs.readdirSync(lsPath).length > 0;
		}
		catch (e)
		{
			// If we can't read userData for any reason, fall through and treat
			// as a fresh install. The preload guard won't overwrite an existing
			// explicit user choice, so this is safe.
		}
	}

	const mode = hadPriorState ? 'simple' : 'auto';
	store.set(MIGRATION_KEY, app.getVersion());
	return mode;
}

const disableUpdate = disUpPkg() ||
						process.env.DRAWIO_DISABLE_UPDATE === 'true' ||
						process.argv.indexOf('--disable-update') !== -1 ||
						isUpdateDisabled(companyConfig);
const updateMode = disableUpdate ? 'off' : getUpdateMode({
	platform: process.platform,
	env: process.env,
	execPath: process.execPath,
	resourcesPath: process.resourcesPath,
	productName: app.name,
	windowsStore: process.windowsStore === true,
	exists: fs.existsSync
});
// Asks before downloading instead of downloading in the background
const silentUpdate = updateMode == 'auto' && process.env.DRAWIO_NO_SILENT_UPDATE !== 'true' &&
	process.argv.indexOf('--no-silent-update') === -1;
let manualUpdateCheck = false; // Set when the user clicks "Check for updates" so the manual flow stays interactive even when silentUpdate is on
// status is null, 'available' (notify mode), 'downloading' or 'downloaded'
let updateState = {status: null, version: null};
let restartForUpdate = false;
autoUpdater.logger = log
autoUpdater.logger.transports.file.level = 'error'
autoUpdater.logger.transports.console.level = 'error'
// autoDownload is always false: we trigger downloadUpdate() explicitly so silent vs. interactive paths can branch on manualUpdateCheck
autoUpdater.autoDownload = false
// A downloaded update is installed when the app quits, unless Restart to Update installed it first
autoUpdater.autoInstallOnAppQuit = updateMode == 'auto'

const UPDATE_DOWNLOAD_URL = 'https://get.draw.io';
let updateFailureDialogShown = false;

// Shows a user-facing fallback message when the in-app updater fails for any reason.
// Deduped within a short window so a single underlying failure (which can fan out into
// both a sync throw and an 'error' event) doesn't produce stacked dialogs.
// Background checks and downloads fail quietly (offline, GitHub down) and are
// retried at the next check
function notifyUpdateFailure(err, context)
{
	const userStarted = manualUpdateCheck || updateProgressBar != null;
	manualUpdateCheck = false;

	if (updateState.status == 'downloading')
	{
		setUpdateState(null, null);
	}

	try { log.error('Update failure (' + (context || 'unknown') + '):', err); }
	catch (e) { /* swallow logger errors */ }

	if (!userStarted || updateFailureDialogShown) return;
	updateFailureDialogShown = true;
	setTimeout(() => { updateFailureDialogShown = false; }, 5000);

	try
	{
		dialog.showMessageBox(
		{
			type: 'error',
			title: 'Update Error',
			message: 'There was a problem updating draw.io.',
			detail: 'Please manually download and update from ' + UPDATE_DOWNLOAD_URL
		});
	}
	catch (dialogErr)
	{
		try { log.error('Failed to show update error dialog:', dialogErr); }
		catch (e) { /* swallow */ }
	}
}

// Invokes an autoUpdater method, catching synchronous throws (e.g. NPEs deep inside
// electron-updater) and unhandled promise rejections, routing both to the fallback dialog.
function safeUpdaterCall(label, fn)
{
	try
	{
		const result = fn();

		if (result != null && typeof result.catch === 'function')
		{
			result.catch(err => notifyUpdateFailure(err, label));
		}

		return result;
	}
	catch (err)
	{
		notifyUpdateFailure(err, label);
		return null;
	}
}

// Wraps an event listener so an exception in the handler can't escape and tear down
// the updater (or, worse, crash the process via an unhandled exception in a callback).
function safeUpdaterListener(label, fn)
{
	return function(...args)
	{
		try
		{
			return fn.apply(this, args);
		}
		catch (err)
		{
			notifyUpdateFailure(err, label);
		}
	};
}

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

//Command option to disable hardware acceleration
if (process.argv.indexOf('--disable-acceleration') !== -1)
{
	app.disableHardwareAcceleration();
}

// Configure context menu for text fields
contextMenu({
	showCopyImage: true,
	showSaveImage: true,
	showSaveImageAs: true,
	showLookUpSelection: false,
	showSearchWithGoogle: false,
	showCopyLink: false,
	showSelectAll: true,
	showPasteAndMatchStyle: true
});

const __DEV__ = process.env.DRAWIO_ENV === 'dev'
		
let windowsRegistry = []
let cmdQPressed = false
let firstWinLoaded = false
let firstWinFilePath = null
const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'

// Dependencies still start programs by bare name (electron-updater's signature
// check runs chcp and powershell.exe through cmd.exe). If this variable exists,
// cmd.exe and libuv skip the working directory when they look for a program
// [GHSA-qg46-52fx-h7p8]
if (isWin)
{
	process.env.NoDefaultCurrentDirectoryInExePath = '1';
}

// Enforced company value, else the user's, else the company default, else
// the built-in one. Without a store the user's is false, as before.
let enableSpellCheck = getDesktopSetting(companyConfig, 'enableSpellCheck',
	store != null ? store.get('enableSpellCheck') : false, isMac);
let enableStoreBkp = getDesktopSetting(companyConfig, 'enableStoreBkp',
	store != null ? store.get('enableStoreBkp') : false, true);
let dialogOpen = false;
// One-shot value used to seed the drawio Configuration's defaultAdaptiveColors
// for users running this version for the first time. 'auto' for new installs,
// 'simple' for updates from a previous desktop version. Null after migration.
let initialAdaptiveColorsDefault = null;
const codeDir = path.join(__dirname, '/../../drawio/src/main/webapp');
// Ends with a slash, so a sibling folder such as webapp-backup passes neither
// validateSender nor the file:// request filter
const codeUrl = url.pathToFileURL(codeDir + path.sep).href.replace(/\/.\:\//, str => str.toUpperCase()); // Fix for windows drive letter
// The folder that canonicalisePath refuses, the .app bundle on macOS
const appBaseDir = getAppBaseDir(__dirname, process.platform);
// Paths the user has authorised through trusted UI (file picker, file association,
// command line). The renderer is not allowed to write to anything else, even via
// IPC handlers that pass validateSender. Symlinks are resolved before insertion so
// the realpath of a blessed path is what's actually authorised.
//
// Persisted across sessions via electron-store so drawio's "Open Recent" (which
// fakes an args-obj entirely in the renderer) still works — recent files are
// only added to the menu after a successful open via trusted UI, so a path in
// the persisted set is one we previously authorised.
const BLESSED_PATHS_KEY = 'blessedPaths';
// Entries, at most two per file: blessPath also keeps the path as given where
// it differs from the native realpath (a mapped drive, a link, another case),
// since drafts and backups are named after it. So at least 500 files
const BLESSED_PATHS_MAX = 1000;
// A path that is used moves to the newest end once it is older than this many
// entries, so more than 400 other files must be opened between two uses to
// drop it, 800 where each takes one entry
const BLESSED_PATHS_KEEP = 200;
const blessedPaths = new Set();

if (store != null)
{
	try
	{
		const persisted = store.get(BLESSED_PATHS_KEY);

		if (Array.isArray(persisted))
		{
			for (const p of persisted)
			{
				if (typeof p === 'string' && p) blessedPaths.add(p);
			}
		}
	}
	catch (e) {} // Bad store contents — start with an empty set.
}

function persistBlessedPaths()
{
	if (store == null) return;

	try
	{
		// Cap to keep the store bounded. The paths blessed or used longest
		// ago are dropped, see isBlessedPath
		store.set(BLESSED_PATHS_KEY, getNewestPaths(blessedPaths, BLESSED_PATHS_MAX));
	}
	catch (e) {}
}

function blessPath(p)
{
	if (typeof p !== 'string' || !p) return;

	try
	{
		const resolved = path.resolve(p);
		let realpath = null;

		// Must be the native realpath that canonicalisePath checks against.
		// Node's JS walker (fs.realpathSync) keeps mapped and subst drive
		// letters and the case as given, where the native call returns
		// \\server\share, the substituted folder and the case on disk, so files
		// on network drives were refused [jgraph/drawio-desktop#2559].
		try
		{
			realpath = fs.realpathSync.native(resolved);
		}
		catch (e)
		{
			// Save As can select a new file in a symlinked directory. Authorise
			// its canonical destination before the file exists too.
			try
			{
				realpath = path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved));
			}
			catch (e2) {} // Some filesystems do not support realpath.
		}

		// canonicalisePath refuses every use of a path in the program folder,
		// so remembering one (a file in the .app given on the command line)
		// would only take the place of a path in use
		if (isInsideFolders(realpath ?? resolved, getFolderForms(appBaseDir), isWin))
		{
			return;
		}

		blessedPaths.add(resolved);

		if (realpath != null)
		{
			blessedPaths.add(realpath);
		}

		persistBlessedPaths();
	}
	catch (e) {} // Defensive: blessPath must never throw into a caller's flow.
}

// True if realpath, the canonical path from canonicalisePath, is blessed. A
// path that passes is in use and moves to the newest end, so a library
// restored at every start or a diagram saved now and then is not dropped by
// the cap, see moveToNewest. The path as given (resolved) moves with it if
// blessPath kept it too, so the drafts and backups named after it stay allowed
function isBlessedPath(realpath, resolved)
{
	if (!blessedPaths.has(realpath))
	{
		return false;
	}

	const movedAsGiven = resolved !== realpath && blessedPaths.has(resolved) &&
		moveToNewest(blessedPaths, resolved, BLESSED_PATHS_KEEP);

	if (moveToNewest(blessedPaths, realpath, BLESSED_PATHS_KEEP) || movedAsGiven)
	{
		persistBlessedPaths();
	}

	return true;
}

// Read only and for this session, see missing-arg-paths.js [jgraph/drawio#5867]
const missingArgPaths = createMissingArgPaths();

// Replaces the remembered paths that 31.5.2 and older blessed in the form of
// Node's JS walker by their native realpath, so Open Recent and autosave work
// again for files on mapped and subst drives without opening them once more,
// see blessed-paths.js [jgraph/drawio-desktop#2559]. False if a path could not
// be checked, because it is missing or its drive is offline
async function convertBlessedPaths(paths = Array.from(blessedPaths))
{
	const {forms, failed} = await getNativeForms(paths, (p) => fsProm.realpath(p),
		(p) => new Promise((resolve, reject) => fs.realpath(p, (e, r) => (e != null) ? reject(e) : resolve(r))));

	for (const [old, native] of forms)
	{
		blessedPaths.delete(old);
		blessedPaths.add(native);
	}

	if (forms.length > 0)
	{
		persistBlessedPaths();
	}

	return failed == 0;
}

// In the background at start-up, until no remembered path is left that could
// not be checked, so a mapped drive that is offline at the first start is
// converted at a later one. Checks that miss wait for it, see
// isBlessedAfterConversion
const BLESSED_PATHS_NATIVE_KEY = 'blessedPathsNativeMigrated';

function startBlessedPathsConversion()
{
	if (store == null || store.get(BLESSED_PATHS_NATIVE_KEY))
	{
		return null;
	}

	return convertBlessedPaths().then((done) =>
	{
		if (done)
		{
			try { store.set(BLESSED_PATHS_NATIVE_KEY, true); } catch (e) {}

			// Every path has been checked, so checks no longer convert their
			// path on their own
			blessedPathsConversion = null;
		}
	}).catch(() => {});
}

// Paths declared in the user's configuration become readable for the window
// that loaded it once the user has allowed them, see config-paths.js
// [jgraph/drawio-desktop#1278]
const configPathGrants = new ConfigPathGrants(fs, store, confirmConfigPaths);

// The company configuration names its files itself, and no window may change it
configPathGrants.trust(getTrustedUrls(collectConfigPaths(Object.assign({},
	companyEditorConfig.defaults, companyEditorConfig.enforced)), companyConfig, store));

// Editor windows, the only ones that get the company configuration
const companyConfigWindows = new WeakSet();

let blessedPathsConversion = startBlessedPathsConversion();

// The menus of the editor in the macOS menu bar
const appMenu = isMac ? new AppMenu({
	menu: menu,
	getFocused: () => webContents.getFocusedWebContents(),
	runItem: (owner, id, command) =>
	{
		if (!owner.isDestroyed())
		{
			owner.send('appMenuItem', {id: id, command: command});
		}
	}
}) : null;

if (appMenu != null)
{
	app.on('browser-window-focus', (event, focusedWindow) => appMenu.focus(focusedWindow.webContents));

	ipcMain.on('appMenu', (e, data) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		appMenu.update(e.sender, data);
	});

	ipcMain.on('appMenuEdit', (e, command) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		appMenu.runEditCommand(e.sender, command);
	});
}

// The trusted half of ConfigPathGrants: a dialog of the main process, which no
// script in the renderer can answer. Asked when a window loads a configuration
// that names files not allowed before, which is after the restart that a
// configuration change asks for.
async function confirmConfigPaths(webContents, entries)
{
	const win = BrowserWindow.fromWebContents(webContents);

	if (win == null || win.isDestroyed())
	{
		return false;
	}

	const names = entries.map((entry) => (entry.path == entry.realpath) ?
		entry.path : entry.path + ' (' + entry.realpath + ')');

	const result = await dialog.showMessageBox(win,
	{
		type: 'warning',
		title: 'Configuration',
		message: 'Allow draw.io to read the files named in its configuration?',
		detail: 'Extras > Configuration names local files that draw.io has not been allowed to read:\n\n' +
			names.join('\n') + '\n\nOnly allow this if you added them to the configuration yourself.',
		buttons: ['Allow', 'Don\'t Allow'],
		defaultId: 1,
		cancelId: 1,
		noLink: true
	});

	return result.response === 0;
}

// fs.statSync that never throws (returns null for missing, deleted-in-between
// or inaccessible paths) so callers can't crash the main process on a race
function statSafe(p)
{
	try
	{
		return (typeof p === 'string' && p) ? fs.statSync(p) : null;
	}
	catch (e)
	{
		return null;
	}
}

// One-shot migration: on first launch with the blessedPaths fix, the renderer's
// drawio "Open Recent" list (in localStorage at key '.recent') contains paths
// that were opened in prior versions and so were never blessed. Without this
// migration, autosave would break for every legacy recent file until the user
// re-opened it via the file picker. Trust-on-first-use is acceptable here: any
// attacker who could have poisoned localStorage in a prior version already had
// the broader (pre-fix) attack surface, so this migration does not widen it.
const BLESSED_PATHS_MIGRATION_KEY = 'blessedPathsLegacyMigrated';

async function migrateLegacyRecentsOnce(webContents)
{
	if (store == null) return;
	if (store.get(BLESSED_PATHS_MIGRATION_KEY)) return;

	try
	{
		const recentsJson = await webContents.executeJavaScript(
			'try { localStorage.getItem(".recent") } catch (e) { null }');

		if (typeof recentsJson === 'string')
		{
			const recents = JSON.parse(recentsJson);

			if (Array.isArray(recents))
			{
				for (const entry of recents)
				{
					if (entry != null && typeof entry.id === 'string' &&
						entry.id && fs.existsSync(entry.id))
					{
						blessPath(entry.id);
					}
				}
			}
		}
	}
	catch (e) {} // Migration is best-effort; never block app startup.

	try { store.set(BLESSED_PATHS_MIGRATION_KEY, true); } catch (e) {}
}

// One-shot migration for the read-side path gate: custom libraries added
// through File > Open Library in versions before blessPath existed are still
// in the renderer's settings but were never authorised, so assertReadablePath
// would now refuse to load them into the sidebar. Same trust-on-first-use
// reasoning as migrateLegacyRecentsOnce, and its own key so it also runs for
// installs that already completed that migration.
const BLESSED_LIBRARIES_MIGRATION_KEY = 'blessedLibrariesLegacyMigrated';

// Held so assertReadablePath can wait for the migration instead of refusing a
// legacy library that the sidebar requests while it is still running
let legacyLibrariesMigration = null;

async function migrateLegacyLibrariesOnce(webContents)
{
	if (store == null) return;
	if (store.get(BLESSED_LIBRARIES_MIGRATION_KEY)) return;

	try
	{
		const settingsJson = await webContents.executeJavaScript(
			'try { localStorage.getItem(".drawio-config") } catch (e) { null }');

		if (typeof settingsJson === 'string')
		{
			const settings = JSON.parse(settingsJson);

			if (settings != null && Array.isArray(settings.customLibraries))
			{
				for (const id of settings.customLibraries)
				{
					// 'S' is the desktop (local file) library service, the
					// only one whose id is a filesystem path
					if (typeof id !== 'string' || id.charAt(0) !== 'S') continue;

					let libPath = id.substring(1);

					try
					{
						libPath = decodeURIComponent(libPath);
					}
					catch (e) {} // Not encoded, use as-is

					// Company libraries, which the preload adds to the
					// settings, stay read-only (ConfigPathGrants.trust)
					if (libPath && fs.existsSync(libPath) &&
						!(await configPathGrants.isTrustedFile(libPath)))
					{
						blessPath(libPath);
					}
				}
			}
		}
	}
	catch (e) {} // Migration is best-effort; never block app startup.

	try { store.set(BLESSED_LIBRARIES_MIGRATION_KEY, true); } catch (e) {}
}
let appZoom = 1;
// Disabled by default
let isGoogleFontsEnabled = getDesktopSetting(companyConfig, 'isGoogleFontsEnabled',
	store != null ? store.get('isGoogleFontsEnabled') : false, false);

// dev=1 makes bootstrap.js load the unminified editor sources, which the
// packaged app.asar leaves out (see files in electron-builder-*.json), and
// the desktop scripts from js/desktop, which public drawio releases move to
// js/diagramly. A packaged build or the public submodule started with
// DRAWIO_ENV=dev therefore keeps the minified bundles
const devSources = __DEV__ && fs.existsSync(path.join(codeDir, 'js', 'diagramly', 'Devel.js')) &&
	fs.existsSync(path.join(codeDir, 'js', 'desktop', 'ElectronApp.js'));

//Read config file
var queryObj = getUrlParams({
	defaults: {
		'dev': devSources ? 1 : 0,
		'test': __DEV__ ? 1 : 0,
		'gapi': 0,
		'db': 0,
		'od': 0,
		'gh': 0,
		'gl': 0,
		'tr': 0,
		'browser': 0,
		'picker': 0,
		'mode': 'device',
		'export': 'https://convert.diagrams.net/node/export',
		// Makes the editor send its menus for the menu bar (appMenu=0 in
		// urlParams.json keeps them in the window only)
		...(isMac ? {'appMenu': 1} : {})
	},
	state: {
		'disableUpdate': updateMode == 'off'? 1 : 0,
		'enableSpellCheck': enableSpellCheck? 1 : 0,
		'enableStoreBkp': enableStoreBkp? 1 : 0,
		'isGoogleFontsEnabled': isGoogleFontsEnabled? 1 : 0
	},
	files: getUrlParamsFiles({
		exeDir: path.dirname(process.execPath),
		userDataDir: app.getPath('userData'),
		cwd: process.cwd(),
		dev: __DEV__
	}),
	readFile: (file) => fs.readFileSync(file, 'utf8'),
	log: console.log
});

// Trying sandboxing the renderer for more protection
//app.enableSandbox(); // This maybe the reason snap stopped working

// Only allow request from the app code itself
function validateSender (frame)
{
	// senderFrame may be null if the frame has navigated or been destroyed
	// before the IPC handler runs (documented behaviour on IpcMainEvent).
	if (frame == null) return false;
	return frame.url.replace(/\/.\:\//, str => str.toUpperCase()).startsWith(codeUrl);
}

function createWindow (opt = {})
{
	let lastWinSizeStr = (store && store.get('lastWinSize')) || '1200,800,0,0,false,false';
	let lastWinSize = parseLastWinSize(lastWinSizeStr);

	const additionalArguments = [];

	if (initialAdaptiveColorsDefault != null)
	{
		additionalArguments.push('--initial-adaptive-colors=' + initialAdaptiveColorsDefault);
	}

	let options = Object.assign(
	{
		// Matches the background of the loading splash to avoid a white flash in dark mode
		backgroundColor: nativeTheme.shouldUseDarkColors ? '#1B1D1E' : '#F1F3F4',
		width: lastWinSize.width,
		height: lastWinSize.height,
		icon: `${codeDir}/images/drawlogo256.png`,
		webPreferences: {
			preload: `${__dirname}/electron-preload.js`,
			spellcheck: enableSpellCheck,
			contextIsolation: true,
			nodeIntegration: false,
			// webviewTag and webSecurity belong here, not on the top-level
			// BrowserWindow options, where they are silently ignored
			webviewTag: false,
			webSecurity: true,
			disableBlinkFeatures: 'Auxclick', // Is this needed?
			additionalArguments: additionalArguments
		}
	}, opt)
	
	// Displays may have been removed or changed resolution since the window
	// size was saved, leaving the saved position off-screen or the saved size
	// too large for the remaining displays [jgraph/drawio-desktop#2282]
	const bounds = placeWindowOnDisplays(
		{x: lastWinSize.x, y: lastWinSize.y, width: options.width, height: options.height},
		screen.getAllDisplays().map(display => display.workArea),
		screen.getPrimaryDisplay().workArea);

	options.x = bounds.x;
	options.y = bounds.y;
	options.width = bounds.width;
	options.height = bounds.height;

	let mainWindow = new BrowserWindow(options)
	windowsRegistry.push(mainWindow)

	if (lastWinSize.maximized)
	{
		mainWindow.maximize()
	}

	if (lastWinSize.fullScreen)
	{
		mainWindow.setFullScreen(true);
	}

	if (__DEV__) 
	{
		console.log('createWindow', opt)
	}

	//Cannot be read before app is ready
	queryObj['appLang'] = app.getLocale();
	queryObj['autoUpdate'] = isAutoUpdateEnabled()? 1 : 0;

	let ourl = url.format(
	{
		pathname: `${codeDir}/index.html`,
		protocol: 'file:',
		query: queryObj,
		slashes: true
	})
	
	// The local paths named in this window's configuration are read once, at its
	// app-load-finished message (see the handler next to rendererReq), and only
	// this window may read them
	const configOwner = mainWindow.webContents;
	// Saves wait for the company files, queued ahead of this window's files
	getCompanyConfigFiles();
	configPathGrants.register(configOwner);
	companyConfigWindows.add(configOwner);

	configOwner.on('destroyed', () =>
	{
		configPathGrants.unregister(configOwner);
	});

	mainWindow.loadURL(ourl)

	mainWindow.webContents.on('did-finish-load', function()
	{
		legacyLibrariesMigration = migrateLegacyLibrariesOnce(mainWindow.webContents);
	});

	if (appMenu != null)
	{
		appMenu.register(configOwner);

		mainWindow.on('minimize', () => appMenu.blur(configOwner));
		mainWindow.on('sheet-begin', () => appMenu.setSheet(configOwner, true));
		mainWindow.on('sheet-end', () => appMenu.setSheet(configOwner, false));
		configOwner.on('before-input-event', (event, input) => appMenu.keyPressed(input));
		configOwner.on('did-navigate', () => appMenu.update(configOwner, null));
		configOwner.on('render-process-gone', () => appMenu.update(configOwner, null));
		configOwner.on('destroyed', () => appMenu.unregister(configOwner));
	}

	// File watches are keyed by webContents, so drop this window's watches when
	// it goes away or navigates: the renderer that armed them is gone and its
	// fs listeners would keep polling forever [jgraph/drawio-desktop#2541]
	const watchOwner = mainWindow.webContents;

	watchOwner.on('destroyed', () =>
	{
		fileWatcher.unwatchAll(watchOwner);
	});

	// Only fires once a main frame navigation has committed, so the page that
	// armed these watches is already gone and an aborted navigation cannot
	// clear a watch that is still live
	watchOwner.on('did-navigate', () =>
	{
		fileWatcher.unwatchAll(watchOwner);
	});

	// Intercept Ctrl/Cmd+Shift+V before it reaches the renderer
	// so paste-without-formatting works even when the web app captures the shortcut
	mainWindow.webContents.on('before-input-event', (event, input) =>
	{
		if (input.type === 'keyDown' && input.key === 'v' &&
			input.shift && (isMac ? input.meta : input.control) && !input.alt)
		{
			event.preventDefault();
			mainWindow.webContents.pasteAndMatchStyle();
		}
	});

	// Open the DevTools.
	if (__DEV__)
	{
		mainWindow.webContents.openDevTools()
	}

	function rememberWinSize(win)
	{
		if (store != null)
		{
			const size = win.getSize();
			const pos = win.getPosition();
			store.set('lastWinSize', size[0] + ',' + size[1] + ',' + pos[0] + ',' + pos[1] + ',' + win.isMaximized() + ',' + win.isFullScreen());
		}
	}

	mainWindow.on('maximize', function()
	{
		mainWindow.webContents.send('maximize')
	});

	mainWindow.on('unmaximize', function()
	{
		mainWindow.webContents.send('unmaximize')
	});

	mainWindow.on('resize', function()
	{
		mainWindow.webContents.send('resize')
	});

	let uniqueIsModifiedId, modifiedModalOpen = false;

	ipcMain.on('isModified-result', async (e, data) =>
	{
		if (!validateSender(e.senderFrame) || uniqueIsModifiedId != data.uniqueId || modifiedModalOpen) return null;

		if (data.isModified)
		{
			modifiedModalOpen = true;
			// Button order follows platform conventions, indices are mapped below.
			// Enter triggers Save, Esc triggers Cancel, Alt+S/Alt+D work on Windows and Linux
			let saveBtn = 0, cancelBtn, discardBtn, buttons;

			if (isMac)
			{
				buttons = ['Save', 'Cancel', 'Discard Changes'];
				cancelBtn = 1;
				discardBtn = 2;
			}
			else
			{
				buttons = ['&Save', '&Discard Changes', 'Cancel'];
				discardBtn = 1;
				cancelBtn = 2;
			}

			// Can't use async function here because it crashes on Linux when win.destroy is called
			let response = dialog.showMessageBoxSync(
				mainWindow,
				{
					type: 'question',
					buttons: buttons,
					defaultId: saveBtn,
					cancelId: cancelBtn,
					noLink: true,
					normalizeAccessKeys: true,
					title: 'Confirm',
					message: 'The document has unsaved changes. Do you want to save them?'
				});

			if (response === saveBtn)
			{
				//Save in the renderer (opens Save As dialog for new files), then
				//close the window unless saving failed or was cancelled
				const saveUniqueId = uniqueIsModifiedId;
				mainWindow.webContents.send('saveAndClose', saveUniqueId);

				const saveAndCloseResult = (e, result) =>
				{
					if (!validateSender(e.senderFrame) || saveUniqueId != result.uniqueId) return null;

					ipcMain.removeListener('saveAndClose-result', saveAndCloseResult);

					if (result.success && !mainWindow.isDestroyed())
					{
						mainWindow.destroy();
					}
					else
					{
						cmdQPressed = false;
						restartForUpdate = false;
						modifiedModalOpen = false;
					}
				};

				ipcMain.on('saveAndClose-result', saveAndCloseResult);
			}
			else if (response === discardBtn)
			{
				//If user chose not to save, remove the draft
				if (data.draftPath != null)
				{
					try
					{
						await deleteFile(data.draftPath);
					}
					catch (e)
					{
						// Closes the window even if the draft cannot be deleted, eg. if
						// a save deleted it and the next draft was not written yet
					}

					mainWindow.destroy();
				}
				else
				{
					mainWindow.webContents.send('removeDraft');

					ipcMain.once('draftRemoved', (e) =>
					{
						if (!validateSender(e.senderFrame)) return null;

						mainWindow.destroy();
					});
				}
			}
			else
			{
				cmdQPressed = false;
				restartForUpdate = false;
				modifiedModalOpen = false;
			}
		}
		else
		{
			mainWindow.destroy();
		}
	});
	
	mainWindow.on('close', (event) =>
	{
		uniqueIsModifiedId = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);

		if (__DEV__)
		{
			const index = windowsRegistry.indexOf(mainWindow)
			console.log('Window on close', index, uniqueIsModifiedId)
		}
		
		const contents = mainWindow.webContents

		if (contents != null)
		{
			contents.send('isModified', uniqueIsModifiedId);
			event.preventDefault();
		}

		rememberWinSize(mainWindow);
	})

	// Emitted when the window is closed.
	mainWindow.on('closed', () =>
	{
		const index = windowsRegistry.indexOf(mainWindow)
		
		if (__DEV__) 
		{
			console.log('Window closed idx:%d', index)
		}
		
		windowsRegistry.splice(index, 1)
	})
	
	return mainWindow
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() =>
{
	// Determine initial defaultAdaptiveColors for the drawio Configuration
	// before any window is created so the value is passed to the preload.
	initialAdaptiveColorsDefault = detectInitialAdaptiveColorsDefault();

	// Enforce our CSP on all contents
	session.defaultSession.webRequest.onHeadersReceived((details, callback) =>
	{
		callback({
			responseHeaders: {
				...details.responseHeaders,
				// 'wasm-unsafe-eval' is required to compile the inlined libavoid WASM edge
				// router; without it this header CSP overrides the more permissive meta CSP
				// set in ElectronApp.js (the strictest of multiple policies wins)
				'Content-Security-Policy': ['default-src \'self\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'self\'' +
				(isGoogleFontsEnabled? ' https://fonts.googleapis.com https://fonts.gstatic.com' : '') + '; img-src * data:; media-src *; font-src * data:; frame-src \'self\'; style-src \'self\' \'unsafe-inline\'' +
				(isGoogleFontsEnabled? ' https://fonts.googleapis.com' : '') + '; base-uri \'none\';child-src \'self\';object-src \'none\';']
			}
		})
	});

	// Enforce loading file only from our app directory
	session.defaultSession.webRequest.onBeforeRequest({urls: ['file://*']}, (details, callback) =>
	{
		const url = details.url.replace(/\/.\:\//, str => str.toUpperCase());

		if (!url.startsWith(codeUrl))
		{
			console.log('Blocked loading file from ' + details.url, url, codeUrl);
			callback({cancel: true});
		}
		else
		{
			callback({});
		}
	});

	// Registered once, not per window: per-window handlers leaked on window
	// close and crashed the main process on the next openDevTools message
	ipcMain.on('openDevTools', (e) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		e.sender.openDevTools();
	})

	ipcMain.on('newfile', (e, arg) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		let opts = {};

		if (arg)
		{
			if (arg.width)
			{
				opts.width = arg.width;
			}

			if (arg.height)
			{
				opts.height = arg.height;
			}
		}

		createWindow(opts);
	})
	
    let argv = process.argv

    // https://github.com/electron/electron/issues/4690#issuecomment-217435222
    if (process.defaultApp != true)
    {
        argv.unshift(null)
    }

	var validFormatRegExp = validFormatRegExpImport;
	var { opts: options, args: parsedArgs } = parseDrawioArgs(argv);

	if (options.zoom != null)
	{
		appZoom = options.zoom;
	}

    //Start export mode?
    if (options.export)
	{
		// Electron shows an uncaught error in a modal dialog, which stalls a CI
		// run. Nothing can be trusted after one, so fail the whole export. Also
		// stops Electron's dialog, which only shows without other listeners
		process.on('uncaughtException', function(e)
		{
			console.error('Error: uncaught exception: ' + ((e != null && e.stack) || e));
			app.exit(1);
		});

    	var dummyWin = new BrowserWindow({
			show : false,
			webPreferences: {
				preload: `${__dirname}/electron-preload.js`,
				contextIsolation: true,
				nodeIntegration: false,
				webviewTag: false,
				webSecurity: true,
				disableBlinkFeatures: 'Auxclick' // Is this needed?
			}
		});
    	
    	windowsRegistry.push(dummyWin);
    	
		/*ipcMain.on('log', function(event, msg)
		{
			console.log(msg);
		});*/
	
    	try
    	{
	    	//Prepare arguments and confirm it's valid
	    	var format = null;
	    	var outType = null;
	    	
	    	//Format & Output
	    	if (options.output)
			{
	    		try
	    		{
	    			var outStat = fs.statSync(options.output);
	    			
	    			if (outStat.isDirectory())
					{
	    				outType = {isDir: true};
					}
	    			else //If we can get file stat, then it exists
					{
	    				throw 'Error: Output file already exists';
					}
	    		}
	    		catch(e) //on error, file doesn't exist and it is not a dir
	    		{
	    			outType = {isFile: true};
	    			
	    			format = path.extname(options.output).substr(1);
					
					if (!validFormatRegExp.test(format))
					{
						format = null;
					}
	    		}
			}
	    	
	    	if (format == null)
			{
	    		format = options.format;
			}

			// An unknown -f value was replaced by pdf, so that -f json wrote a
			// PDF and exited with 0 [jgraph/drawio-desktop#2591]
			if (!validFormatRegExp.test(format))
			{
				console.error('Error: Unknown export format: ' + format +
					' (possible export formats are pdf, png, jpg, svg, xml, html and json)');
				process.exit(1);
			}
	    	
	    	let from = null, to = null;

	    	if (options.pageIndex != null)
			{
				// The 1-based CLI value arrives shifted to 0-based, so 0, negative and
				// non-numeric input all land below 0. Page indexes were 0-based before
				// v27.0.2 and old scripts pass 0 — fail loudly instead of silently
				// exporting the first page [jgraph/drawio-desktop#2319]
				if (!(options.pageIndex >= 0))
				{
					console.error('Invalid page index: pages are numbered from 1 (0-based before v27.0.2)');
					process.exit(1);
				}

	    		from = options.pageIndex;
				to = options.pageIndex;
				options.allPages = false;
			}
	    	else if (options.pageRange)
			{
				const [rangeFrom, rangeTo] = options.pageRange;

				if (options.pageRange.length == 2 && rangeFrom >= 0 && rangeTo >= 0 && rangeFrom <= rangeTo)
				{
					from = rangeFrom;
					to = rangeTo;
					options.allPages = false;
				}
				else
				{
					console.error('Invalid page range: expected <from>..<to> with pages numbered from 1 and from ≤ to (0-based before v27.0.2)');
					process.exit(1);
				}
			}

			var expArgs = {
				format: format,
				w: options.width > 0 ? options.width : null,
				h: options.height > 0 ? options.height : null,
				bg: options.transparent ? 'none' : '#ffffff',
				from: from,
				to: to,
				// SVG output of all pages has a view for each page
				allPages: (format == 'pdf' || format == 'html' || format == 'svg' ||
					format == 'json') && options.allPages,
				scale: (options.scale || 1),
				embedXml: options.embedDiagram? '1' : '0',
				embedImages: options.embedSvgImages? '1' : '0',
				embedFonts: (options.embedSvgFonts === true || options.embedSvgFonts === 'true')? '1' : '0',
				embedCellMetadata: options.embedSvgMetadata? '1' : '0',
				jpegQuality: options.quality,
				uncompressed: options.uncompressed,
				// --theme applies to all formats and wins over the deprecated --svg-theme
				theme: options.theme != null ? options.theme : options.svgTheme,
				linkTarget: options.svgLinksTarget,
				crop: (options.crop && format == 'pdf') ? '1' : '0',
				// --size page exports images at the full page size instead of
				// cropping to the diagram content (the render ignores this for
				// other formats) [jgraph/drawio-desktop#2481]
				exportType: options.size
			};

			// Options of the SVG export alone, such as --optimize-svg, reach the
			// export page for SVG only. Other formats ignore them with one warning,
			// as the format is the same for all files of the run
			var svgExportArgs = getSvgExportArgs(options, format);
			Object.assign(expArgs, svgExportArgs.args);

			if (svgExportArgs.warning != null)
			{
				console.warn(svgExportArgs.warning);
			}

			options.border = options.border > 0 ? options.border : 0;

			if (format === 'pdf') 
			{
				expArgs.pageMargin = options.border;
			}
			else
			{
				expArgs.border = options.border;
			}

			if (options.layers || options.allLayersBounds)
			{
				var extras = {};

				if (options.layers)
				{
					extras.layers = options.layers.split(',');
				}

				// A bundled webapp from before the option ignores it
				if (options.allLayersBounds)
				{
					extras.allLayersBounds = true;
				}

				expArgs.extras = JSON.stringify(extras);
			}

			if (options.layout)
			{
				expArgs.layout = options.layout;
			}

			if (options.normalize)
			{
				expArgs.normalize = true;
			}

			var paths = parsedArgs;
			
			// Remove --no-sandbox arg from the paths
			if (Array.isArray(paths))
			{
				paths = paths.filter(function(path) { return path != null && path != '--no-sandbox'; });
			}

			// If input files/folders are passed
			if (paths !== undefined && paths[0] != null)
			{
				var files = [];

				// Tracks files found by directory scans (vs listed explicitly)
				// for the lenient no-diagram-data handling below
				var scannedFiles = new Set();

				// Directory scans only pick up file types the export can ingest,
				// so unrelated files don't fail the batch [jgraph/drawio-desktop#2248]
				var exportableExts = ['.drawio', '.dio', '.xml', '.csv', '.vsdx',
					'.mmd', '.mermaid', '.png', '.svg', '.pdf'];

				// Symbolic links found by the scan are not followed, they
				// could point outside the folder [GHSA-2w35-fgjm-2vvh]
				function addDirectoryFiles(dir, isRecursive)
				{
					listExportFiles(dir, isRecursive, exportableExts, function(link)
					{
						console.log('Skipping ' + link + ' (symbolic link)');
					}).forEach(function(filePath)
					{
						files.push(filePath);
						scannedFiles.add(filePath);
					});
				}
				
				// Each positional argument is an input file or folder to
				// export [jgraph/drawio-desktop#2433]
				for (const inPath of paths)
				{
					var inStat = null;

					try
					{
						inStat = fs.statSync(inPath);
					}
					catch(e)
					{
						throw 'Error: input file/directory not found: ' + inPath;
					}

					if (inStat.isFile())
					{
						files.push(inPath);
					}
					else if (inStat.isDirectory())
					{
						addDirectoryFiles(inPath, options.recursive);
					}
				}

				// Exporting several files into one output file would just
				// overwrite it on each export (--check keeps its
				// counter-suffixed copies instead)
				if (files.length > 1 && outType != null && outType.isFile && !options.check)
				{
					throw 'Error: output must be a folder when exporting multiple files';
				}

				if (files.length > 0)
				{
					var fileIndex = 0;
					var exportFailed = false;
					
					function processOneFile()
					{
						var curFile = files[fileIndex];
						
						// Ends the vsdx import or the export in progress on timeout
						var abort = null;
						var timer = null;

						// Outside the try block so the catch below can call it
						// (ES modules scope function declarations to their block)
						function next()
						{
							clearTimeout(timer);
							fileIndex++;

							if (fileIndex < files.length)
							{
								processOneFile();
							}
							else if (exportFailed)
							{
								app.exit(1);
							}
							else
							{
								cmdQPressed = true;
								dummyWin.destroy();
							}
						};

						// A renderer that never replies must not stall the batch.
						// One limit for the whole file, vsdx import included
						if (options.timeout > 0)
						{
							// setTimeout fires at once for delays over 2^31 - 1 ms
							timer = setTimeout(function()
							{
								abort('Export timed out after ' + options.timeout + ' seconds');
							}, Math.min(options.timeout * 1000, 0x7fffffff));
						}

						try
						{
							var ext = path.extname(curFile).toLowerCase();

							let fileContent = fs.readFileSync(curFile, ext === '.png' || ext === '.pdf' || ext === '.vsdx' ? null : 'utf-8');

							// PNG/PDF/SVG files picked up by a directory scan are only
							// exportable if they contain an embedded diagram; skip the
							// rest (eg. previous export outputs) instead of failing
							// the batch. Explicitly listed files still fail loudly
							// [jgraph/drawio-desktop#2248]
							if (scannedFiles.has(curFile) &&
								(ext === '.png' || ext === '.pdf' || ext === '.svg'))
							{
								var embXml = null;

								try
								{
									if (ext === '.png')
									{
										embXml = readPngXml(fileContent);
									}
									else if (ext === '.pdf')
									{
										embXml = readPdfXml(fileContent);
									}
									else
									{
										embXml = readSvgXml(fileContent);
									}
								}
								catch (e)
								{
									// Malformed file, treated as no diagram data
								}

								if (embXml == null)
								{
									console.log('Skipping ' + curFile + ' (no diagram data)');
									next();
									return;
								}
							}

							// expArgs is shared across the batch, so content and decode
							// flags from the previous file must not leak into this one
							// (eg. a stale csv would hijack the render of the next file)
							delete expArgs.xml;
							delete expArgs.csv;
							delete expArgs.mermaid;
							delete expArgs.xmlEncoded;
							delete expArgs.pdfEncoded;

							if (ext === '.vsdx')
							{
								// A window per file, so a crashed or stuck importer goes
								// with it instead of answering for the next file
								var importWin = new BrowserWindow({
									show : false,
									webPreferences: {
										preload: `${__dirname}/electron-preload.js`,
										contextIsolation: true,
										nodeIntegration: false,
										webviewTag: false,
										webSecurity: true,
										disableBlinkFeatures: 'Auxclick'
									}
								});

								const contents = importWin.webContents;

								// Ends the import once, on the importer's reply, a renderer
								// crash or the timeout, whichever comes first
								function endImport(xml, error)
								{
									if (importWin.isDestroyed()) return;

									ipcMain.removeListener('import-success', onImportSuccess);
									ipcMain.removeListener('import-error', onImportError);
									importWin.destroy();

									if (xml != null)
									{
										expArgs.xml = xml;
										startExport();
									}
									else
									{
										console.error('Error: ' + (error || 'cannot import VSDX file') + ': ' + curFile);
										exportFailed = true;
										next();
									}
								};

								function onImportSuccess(e, xml)
								{
									if (!validateSender(e.senderFrame)) return null;

									endImport(xml);
								};

								function onImportError(e)
								{
									if (!validateSender(e.senderFrame)) return null;

									endImport(null);
								};

								ipcMain.once('import-success', onImportSuccess);
								ipcMain.once('import-error', onImportError);

								contents.on('render-process-gone', function(e, details)
								{
									endImport(null, 'Renderer process gone (' + details.reason + ')');
								});

								contents.once('did-finish-load', function()
								{
									contents.send('import', fileContent);
								});

								abort = function(msg)
								{
									endImport(null, msg);
								};

								importWin.loadURL(`file://${codeDir}/vsdxImporter.html`);
							}
							else
							{
								if (ext === '.csv')
								{
									expArgs.csv = fileContent;
								}
								else if (ext === '.png')
								{
									expArgs.xmlEncoded = true;
									expArgs.xml = Buffer.from(fileContent).toString('base64');
								}
								else if (ext === '.pdf')
								{
									expArgs.pdfEncoded = true;
									expArgs.xml = Buffer.from(fileContent).toString('base64');
								}
								else if (ext === '.mmd' || ext === '.mermaid')
								{
									// Mermaid is converted to a diagram in the renderer
									// (export3.html loads the Mermaid bundle); export.js
									// handles the data.mermaid input.
									expArgs.mermaid = fileContent;
								}
								else
								{
									expArgs.xml = fileContent;
								}

								startExport();
							}
							
							function startExport()
							{
								var replied = false;
								var mockEvent = {
									reply: function(msg, data)
									{
										if (replied) return;
										replied = true;

										try
										{
											if (msg == 'export-success')
											{
												if (data == null || data.length == 0)
												{
													console.error('Error: Empty export data: ' + curFile);
													exportFailed = true;
												}
												else
												{
													var outFileName = null;

													if (outType != null)
													{
														if (outType.isDir)
														{
															outFileName = path.join(options.output, path.basename(curFile,
																path.extname(curFile))) + '.' + format;
														}
														else
														{
															outFileName = options.output;
														}
													}
													else
													{
														// Output goes next to the input file, whether
														// passed explicitly or found by a folder scan
														outFileName = path.join(path.dirname(curFile), path.basename(curFile,
															path.extname(curFile))) + '.' + format;
													}

													try
													{
														var counter = 0;
														var realFileName = outFileName;

														if (options.check)
														{
															while (lexists(realFileName))
															{
																counter++;
																realFileName = path.join(path.dirname(outFileName), path.basename(outFileName,
																	path.extname(outFileName))) + '-' + counter + path.extname(outFileName);
															}
														}

														// A typed -o file name is used as given, but names made up
														// from the input name are never written through a symbolic
														// link planted there [GHSA-2w35-fgjm-2vvh]
														let fh = openExportFile(realFileName, realFileName == options.output);

														try
														{
															// An HTML page comes as an iterator of parts
															for (const part of typeof data.next === 'function' ? data : [data])
															{
																fs.writeFileSync(fh, part);
															}

															fs.fsyncSync(fh);
														}
														finally
														{
															fs.closeSync(fh);
														}

														console.log(curFile + ' -> ' + realFileName);
													}
													catch(e)
													{
														console.error(e.code == 'ELOOP' ? 'Error: output file is a symbolic link: ' + realFileName :
															'Error writing to file: ' + outFileName);
														exportFailed = true;
													}
												}
											}
											else
											{
												console.error('Error: ' + (data || 'Export failed') + ': ' + curFile);
												exportFailed = true;
											}

											next();
										}
										finally
										{
											mockEvent.finalize();
										}
							    	}
								};

								// Replaced by exportDiagram once it has a window to close
								mockEvent.finalize = function() {};

								abort = function(msg)
								{
									mockEvent.reply('export-error', msg);
								};

								if (format === 'html')
								{
									var xml = expArgs.xml;

									if (expArgs.xmlEncoded)
									{
										var pngBuf = Buffer.from(xml, 'base64');
										xml = readPngXml(pngBuf);

										if (xml == null)
										{
											mockEvent.reply('export-error', 'No diagram data found in PNG file');
											return;
										}
									}
									else if (expArgs.pdfEncoded)
									{
										xml = readPdfXml(Buffer.from(xml, 'base64'));

										if (xml == null)
										{
											mockEvent.reply('export-error', 'No diagram data found in PDF file');
											return;
										}
									}
									else if (ext === '.svg')
									{
										xml = readSvgXml(xml);

										if (xml == null)
										{
											mockEvent.reply('export-error', 'No diagram data found in SVG file');
											return;
										}
									}
									// Not truthiness: an empty file would slip through as an
									// HTML page without a diagram
									else if (expArgs.csv != null)
									{
										mockEvent.reply('export-error', 'CSV to HTML export is not supported');
										return;
									}
									else if (expArgs.mermaid != null)
									{
										mockEvent.reply('export-error', 'Mermaid to HTML export is not supported');
										return;
									}
									else if (expArgs.layout)
									{
										mockEvent.reply('export-error', 'Layout is not supported for HTML export');
										return;
									}
									else if (expArgs.normalize)
									{
										mockEvent.reply('export-error', 'Normalize is not supported for HTML export');
										return;
									}

									var title = path.basename(curFile, path.extname(curFile));
									mockEvent.reply('export-success', buildHtmlExport(xml, title, options));
								}
								else
								{
									exportDiagram(mockEvent, expArgs, true);
								}
							};
						}
						catch(e)
						{
							console.error('Error reading file: ' + curFile);
							exportFailed = true;
							next();
						}
					}
					
					processOneFile();
				}
				else
				{
					throw 'Error: no exportable files found in the input file/directory';
				}
			}
			else
			{
				throw 'Error: An input file must be specified';
			}
    	}
    	catch(e)
    	{
    		console.error(e);
    		app.exit(1);
    	}
    	
    	return;
	}
    else if (argv.some(a => a === '-V' || a === '--version')) //To prevent execution when version arg is used
	{
		console.log(app.getVersion());
		app.quit();
    	return;
	}
    else if (argv.some(a => a === '-h' || a === '--help')) //To prevent execution when help arg is used
	{
		console.log(formatHelp(app.getVersion()));
		app.quit();
    	return;
	}
    
    //Prevent multiple instances of the application (casuses issues with configuration)
    //The paths go to the first instance as absolute paths: its working directory is not ours
	parsedArgs = resolveArgPaths(parsedArgs);
    const gotTheLock = app.requestSingleInstanceLock({files: parsedArgs})

    if (!gotTheLock) 
    {
		app.quit()
    } 
    else 
    {
    	app.on('second-instance', (event, commandLine, workingDirectory, additionalData) => {
			// Creating a new window while a save/open dialog is open crashes the app
			if (dialogOpen) return;

    		//Create another window
    		let win = createWindow()

			let loadEvtCount = 0;
			
			function loadFinished(e)
			{
				if (e != null && !validateSender(e.senderFrame)) return null;

				loadEvtCount++;
				
				if (loadEvtCount == 2)
				{
	    	    	//Open the file if new app request is from opening a file.
	    	    	//Must be a regular file: the trailing token of a dev-mode
	    	    	//launch is the app directory ".", and reading a directory
	    	    	//shows an EISDIR error dialog.
	    	    	//Absolute, from the other instance's working directory
	    	    	//[jgraph/drawio-desktop#2623]
	    	    	var potFile = getSecondInstanceFile(commandLine, workingDirectory, additionalData);
	    	    	var potStat = (potFile != null) ? statSafe(potFile) : null;

	    	    	if (potStat != null && potStat.isFile())
	    	    	{
	    	    		// User intent: launched the app from CLI / file association
	    	    		// while another instance was already running.
	    	    		blessPath(potFile);
	    	    		win.webContents.send('args-obj', {args: [potFile]});
	    	    	}
				}
			}
			
			//Order of these two events is not guaranteed, so wait for them async.
			//TOOD There is still a chance we catch another window 'app-load-finished' if user created multiple windows quickly 
	    	ipcMain.once('app-load-finished', loadFinished);
    	    
    	    win.webContents.on('did-finish-load', function()
    	    {    			
    	        win.webContents.zoomFactor = appZoom;
    	        win.webContents.setVisualZoomLevelLimits(1, appZoom);
				loadFinished();
    	    });
    	})
    }

    let win = createWindow()
    
	let loadEvtCount = 0;
			
	function loadFinished(e)
	{
		if (e != null && !validateSender(e.senderFrame)) return null;

		loadEvtCount++;
		
		if (loadEvtCount == 2)
		{
			// User intent: paths passed on the command line / file association.
			if (Array.isArray(parsedArgs))
			{
				// Directories cannot be opened as diagrams (reading one shows
				// an EISDIR error dialog), so drop them here. Nonexistent
				// paths are kept: they reach the renderer as before, which
				// may read them to show their error, see missingArgPaths.
				parsedArgs = parsedArgs.filter(a =>
				{
					if (typeof a !== 'string' || !a) return false;

					const st = statSafe(a);
					return st == null || !st.isDirectory();
				});

				for (const a of parsedArgs)
				{
					if (fs.existsSync(a))
					{
						blessPath(a);
					}
					else
					{
						missingArgPaths.add(a);
					}
				}
			}

			//Sending entire program is not allowed in Electron 9 as it is not native JS object
			win.webContents.send('args-obj', {args: parsedArgs, create: options.create, layout: options.layout, normalize: options.normalize, mermaidImage: options.mermaidImage});
		}
	}
	
	//Order of these two events is not guaranteed, so wait for them async.
	//TOOD There is still a chance we catch another window 'app-load-finished' if user created multiple windows quickly 
	ipcMain.once('app-load-finished', loadFinished);

    win.webContents.on('did-finish-load', function()
    {
    	if (firstWinFilePath != null)
		{
    		if (parsedArgs != null)
    		{
    			parsedArgs.push(firstWinFilePath);
    		}
    		else
			{
    			parsedArgs = [firstWinFilePath];
			}
		}

    	firstWinLoaded = true;

    	migrateLegacyRecentsOnce(win.webContents);

        win.webContents.zoomFactor = appZoom;
        win.webContents.setVisualZoomLevelLimits(1, appZoom);
		loadFinished();
    });
	
	function toggleSpellCheck(e)
	{
		if (e != null && !validateSender(e.senderFrame)) return null;

		if (refuseManagedSetting(e, 'enableSpellCheck')) return null;

		if (store != null)
		{
			enableSpellCheck = !enableSpellCheck;
			store.set('enableSpellCheck', enableSpellCheck);
		}
	};

	ipcMain.on('toggleSpellCheck', toggleSpellCheck);

	function toggleStoreBkp(e)
	{
		if (e != null && !validateSender(e.senderFrame)) return null;

		if (refuseManagedSetting(e, 'enableStoreBkp')) return null;

		if (store != null)
		{
			enableStoreBkp = !enableStoreBkp;
			store.set('enableStoreBkp', enableStoreBkp);
		}
	};

	ipcMain.on('toggleStoreBkp', toggleStoreBkp);

	function toggleGoogleFonts(e)
	{
		if (e != null && !validateSender(e.senderFrame)) return null;

		if (refuseManagedSetting(e, 'isGoogleFontsEnabled')) return null;

		if (store != null)
		{
			isGoogleFontsEnabled = !isGoogleFontsEnabled;
			store.set('isGoogleFontsEnabled', isGoogleFontsEnabled);
		}
	}

	ipcMain.on('toggleGoogleFonts', toggleGoogleFonts);

	function toggleFullscreen(e)
	{
		if (e != null && !validateSender(e.senderFrame)) return null;

		let win = BrowserWindow.getFocusedWindow();

		if (win != null)
		{
			win.setFullScreen(!win.isFullScreen());
		}
	};

	ipcMain.on('toggleFullscreen', toggleFullscreen);

	var zoomSteps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1,
		1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

	// Zooms to the next zoom step
	function zoomInFn()
	{
		var zoomFactor = win.webContents.zoomFactor;
		var newZoomFactor = zoomSteps[zoomSteps.length - 1];

		for (var i = 0; i < zoomSteps.length; i++)
		{
			if (zoomSteps[i] - zoomFactor > 0.01)
			{
				newZoomFactor = zoomSteps[i];
				break;
			}
		}

		win.webContents.zoomFactor = newZoomFactor;
	};

	// Zooms to the previous zoom step
	function zoomOutFn()
	{
		var zoomFactor = win.webContents.zoomFactor;
		var newZoomFactor = zoomSteps[0];

		for (var i = zoomSteps.length - 1; i >= 0; i--)
		{
			if (zoomSteps[i] - zoomFactor < -0.01)
			{
				newZoomFactor = zoomSteps[i];
				break;
			}
		}

		win.webContents.zoomFactor = newZoomFactor;
	};

	// Resets the zoom factor
	function resetZoomFn()
	{
		win.webContents.zoomFactor = 1;
	};

	// The menu bar is built again when the editor's menus change, so the states
	// of its items are read each time
	function getUpdateItems()
	{
		return [{
			id: 'checkForUpdates',
			label: 'Check for Updates…',
			visible: updateState.status != 'downloaded',
			click: () => checkForUpdatesFn()
		}, {
			id: 'restartToUpdate',
			label: 'Restart to Update',
			visible: updateState.status == 'downloaded',
			click: () => restartToUpdate()
		}, {
			id: 'autoCheckForUpdates',
			label: 'Check for Updates Automatically',
			type: 'checkbox',
			checked: isAutoUpdateEnabled(),
			enabled: !isEnforced(companyConfig, 'autoUpdate'),
			click: (menuItem) => setAutoUpdateEnabled(menuItem.checked)
		}, {
			label: 'Set Update Check Interval…',
			click: setUpdateIntervalFn
		}];
	}

	function setUpdateIntervalFn()
	{
		const hours = [24, 48, 72, 168];
		const currentHours = store?.get('updateCheckIntervalHours') ?? DEFAULT_UPDATE_CHECK_HOURS;
		const buttons = hours.map(h => h === 168 ? '1 week' : `${h} hours`);
		buttons.push('Cancel');

		dialog.showMessageBox(win,
		{
			type: 'question',
			title: 'Update Check Interval',
			message: 'How often should draw.io check for updates?',
			detail: `Current interval: ${currentHours === 168 ? '1 week' : currentHours + ' hours'}`,
			buttons: buttons,
			defaultId: hours.indexOf(currentHours) >= 0 ? hours.indexOf(currentHours) : hours.indexOf(DEFAULT_UPDATE_CHECK_HOURS),
			cancelId: buttons.length - 1
		}).then(result =>
		{
			if (result.response < hours.length && store != null)
			{
				store.set('updateCheckIntervalHours', hours[result.response]);
			}
		});
	}

	ipcMain.on('checkForUpdates', checkForUpdatesFn);

	ipcMain.on('installUpdate', (e) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		if (updateState.status == 'downloaded')
		{
			restartToUpdate();
		}
		else if (updateState.status == 'available')
		{
			openUpdateDownload(updateState.version);
		}
	});

	ipcMain.on('toggleAutoUpdate', (e) =>
	{
		if (!validateSender(e.senderFrame)) return null;

		if (refuseManagedSetting(e, 'autoUpdate')) return null;

		setAutoUpdateEnabled(!isAutoUpdateEnabled());
	});

	ipcMain.on('zoomIn', zoomInFn);
	ipcMain.on('zoomOut', zoomOutFn);
	ipcMain.on('resetZoom', resetZoomFn);

	if (appMenu != null)
	{
		// The standard About panel, the version without the build number
		app.setAboutPanelOptions({
			applicationName: app.name,
			applicationVersion: app.getVersion(),
			version: ''
		});

		appMenu.start((settings) => ({
			label: app.name,
			submenu: [
				{ role: 'about' },
				...(updateMode != 'off' ? [{ type: 'separator' }].concat(getUpdateItems()) : []),
				{ type: 'separator' },
				settings,
				{ type: 'separator' },
				{ role: 'services' },
				{ type: 'separator' },
				{ role: 'hide' },
				{ role: 'hideothers' },
				{ role: 'unhide' },
				{ type: 'separator' },
				{ role: 'quit' }
			]
		}), [{
			id: 'file',
			label: 'File',
			submenu: [
				{ role: 'close' }
			]
		}, {
			id: 'edit',
			label: 'Edit',
			submenu: [
				{ role: 'undo' },
				{ role: 'redo' },
				{ type: 'separator' },
				{ role: 'cut' },
				{ role: 'copy' },
				{ role: 'paste' },
				{ role: 'pasteAndMatchStyle' },
				{ role: 'selectAll' }
			]
		}], {
			label: 'Window',
			role: 'window',
			submenu: [
				// Without Command+M, which is Edit Data in the editor
				{
					label: 'Minimize',
					click: (menuItem, focused) => focused?.minimize()
				},
				{ role: 'zoom' },
				{ type: 'separator' },
				{ role: 'front' }
			]
		});
	}
	else //hide  menubar in win/linux
	{
		menu.setApplicationMenu(null)
	}
	
	if (updateMode != 'off')
	{
		const updateChannel = getUpdateChannel(process.platform, process.arch);

		safeUpdaterCall('setFeedURL', () => autoUpdater.setFeedURL({
			provider: 'github',
			repo: 'drawio-desktop',
			owner: 'jgraph',
			...(updateChannel != null ? {channel: updateChannel} : {})
		}))

		checkForUpdatesIfDue();
		// Also checks while the app stays open, a window left open for days still finds new versions
		setInterval(checkForUpdatesIfDue, 60 * 60 * 1000);
	}
})

//Quit from the dock context menu should quit the application directly
if (isMac) 
{
	app.on('before-quit', function() {
		cmdQPressed = true;
	});	
}

// Quit when all windows are closed.
app.on('window-all-closed', function ()
{
	if (__DEV__) 
	{
		console.log('window-all-closed', windowsRegistry.length)
	}
	
	if (restartForUpdate)
	{
		restartForUpdate = false;
		installUpdateAndRelaunch();
	}
	// On OS X it is common for applications and their menu bar
	// to stay active until the user quits explicitly with Cmd + Q
	else if (cmdQPressed || !isMac)
	{
		app.quit()
	}
})

app.on('activate', function ()
{
	if (__DEV__) 
	{
		console.log('app on activate', windowsRegistry.length)
	}
	
	// On OS X it's common to re-create a window in the app when the
	// dock icon is clicked and there are no other windows open.
	if (windowsRegistry.length === 0)
	{
		createWindow()
	}
})

app.on('will-finish-launching', function()
{
	app.on("open-file", function(event, filePath)
	{
	    event.preventDefault();
		// Creating a new window while a save/open dialog is open crashes the app
		if (dialogOpen) return;

		// User intent: OS handed us a path via file association.
		blessPath(filePath);

	    if (firstWinLoaded)
	    {
		    let win = createWindow();
		    
			let loadEvtCount = 0;
			
			function loadFinished(e)
			{
				if (e != null && !validateSender(e.senderFrame)) return null;

				loadEvtCount++;
				
				if (loadEvtCount == 2)
				{
	    	    	win.webContents.send('args-obj', {args: [filePath]});
				}
			}
			
			//Order of these two events is not guaranteed, so wait for them async.
			//TOOD There is still a chance we catch another window 'app-load-finished' if user created multiple windows quickly 
	    	ipcMain.once('app-load-finished', loadFinished);
    	    
		    win.webContents.on('did-finish-load', function()
		    {
		        win.webContents.zoomFactor = appZoom;
		        win.webContents.setVisualZoomLevelLimits(1, appZoom);
				loadFinished();
		    });
	    }
	    else
		{
	    	firstWinFilePath = filePath
		}
	});
});
 
app.on('web-contents-created', (event, contents) => {
	// Disable navigation. Navigations to about: URLs never reach will-navigate
	// and cannot be stopped from here, see the navigate listener in electron-preload.js
	contents.on('will-navigate', (event, navigationUrl) => {
		event.preventDefault()
	})

	// Limit creation of new windows (we also override window.open)
	contents.setWindowOpenHandler(({ url }) => {
		// We allow external absolute URLs to be open externally (check openExternal for details) and also empty windows (url -> about:blank)
		if (url.startsWith('about:blank'))
		{
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					fullscreenable: false,
					// Child windows inherit the opener's webPreferences, so these
					// restate the guarantees rather than relying on that inheritance
					webPreferences: {
						contextIsolation: true,
						nodeIntegration: false,
						webviewTag: false,
						webSecurity: true
					}
				}
			}
		} 
		else if (!openExternal(url))
		{
			return {action: 'deny'}
		}
	})

	// Disable all webviews
	contents.on('will-attach-webview', (event, webPreferences, params) => {
		event.preventDefault()
	})
})

const DEFAULT_UPDATE_CHECK_HOURS = 24;

// The "Check for Updates Automatically" setting, Extras > Automatic Updates in the editor
function isAutoUpdateEnabled()
{
	const dontCheck = (store != null) ? store.get('dontCheckUpdates') : null;

	return getDesktopSetting(companyConfig, 'autoUpdate',
		(typeof dontCheck === 'boolean') ? !dontCheck : null, true);
}

// Settings that the company configuration enforces are not changed, the menus
// of older web apps still offer them
function refuseManagedSetting(e, key)
{
	if (!isEnforced(companyConfig, key))
	{
		return false;
	}

	const win = (e != null) ? BrowserWindow.fromWebContents(e.sender) : null;
	const options = {type: 'info', buttons: ['OK'],
		message: 'This setting is managed by your organization and cannot be changed.'};
	(win != null ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).catch(() => {});

	return true;
}

function setAutoUpdateEnabled(enabled)
{
	if (isEnforced(companyConfig, 'autoUpdate'))
	{
		enabled = isAutoUpdateEnabled();
	}
	else if (store != null)
	{
		store.set('dontCheckUpdates', !enabled);
	}

	const item = menu.getApplicationMenu()?.getMenuItemById('autoCheckForUpdates');

	if (item != null)
	{
		item.checked = enabled;
	}

	if (enabled)
	{
		checkForUpdatesIfDue();
	}
}

let lastUpdateCheck = 0;

function checkForUpdatesIfDue()
{
	if (updateMode == 'off' || !isAutoUpdateEnabled() || manualUpdateCheck ||
		updateState.status != null) return;

	const hours = store?.get('updateCheckIntervalHours') ?? DEFAULT_UPDATE_CHECK_HOURS;
	const last = store?.get('lastUpdateCheck') ?? lastUpdateCheck;

	if (Date.now() - last > hours * 60 * 60 * 1000)
	{
		lastUpdateCheck = Date.now();
		store?.set('lastUpdateCheck', lastUpdateCheck);
		safeUpdaterCall('checkForUpdates (background)', () => autoUpdater.checkForUpdates());
	}
}

function checkForUpdatesFn(e)
{
	if (updateMode == 'off') return null;

	if (e != null && e.senderFrame != null &&
		!validateSender(e.senderFrame)) return null;

	if (updateState.status == 'downloaded')
	{
		showUpdateReady(updateState.version);
	}
	else if (updateState.status == 'downloading')
	{
		// Shows the background download that is already running
		if (updateProgressBar == null)
		{
			updateFirstProg = true;
			updateProgressBar = new ProgressBar({
				title: 'draw.io Update',
				text: 'Downloading draw.io update...'
			});
		}
	}
	else
	{
		manualUpdateCheck = true;
		safeUpdaterCall('checkForUpdates (manual)', () => autoUpdater.checkForUpdates());
	}
}

// Editor windows show a notice and Restart to Update in the Help menu
// for a downloaded update, and a download link in notify mode
// [jgraph/drawio-desktop#2569]
function setUpdateState(status, version)
{
	updateState = {status: status, version: version};

	for (const win of BrowserWindow.getAllWindows())
	{
		if (!win.isDestroyed())
		{
			win.webContents.send('updateState', updateState);
		}
	}

	const menuBar = menu.getApplicationMenu();
	const restartItem = menuBar?.getMenuItemById('restartToUpdate');
	const checkItem = menuBar?.getMenuItemById('checkForUpdates');

	if (restartItem != null && checkItem != null)
	{
		restartItem.visible = status == 'downloaded';
		checkItem.visible = !restartItem.visible;
	}
}

function openUpdateDownload(version)
{
	shell.openExternal(getReleaseUrl(version));
}

// Closes the windows first, so unsaved changes are handled before anything is
// installed, then installs and starts the new version. Cancelling a close keeps
// the update for the next quit
function restartToUpdate()
{
	if (updateState.status != 'downloaded') return;

	if (BrowserWindow.getAllWindows().length == 0)
	{
		installUpdateAndRelaunch();
	}
	else
	{
		restartForUpdate = true;
		app.quit();
	}
}

function installUpdateAndRelaunch()
{
	// Silent because the assisted NSIS installer only starts the app again when silent
	safeUpdaterCall('quitAndInstall', () => autoUpdater.quitAndInstall(true, true));

	// Quits even if the installer did not start, no windows are left. Deferred like
	// electron-updater's own quit so a retry through elevate.exe can still start.
	// Squirrel.Mac quits by itself once its copy of the update is ready
	if (!isMac)
	{
		setImmediate(() => app.quit());
	}
}

function showUpdateReady(version)
{
	dialog.showMessageBox(
	{
		type: 'question',
		buttons: ['Restart Now', 'Later'],
		defaultId: 0,
		cancelId: 1,
		title: 'draw.io Update',
		message: `draw.io ${version} has been downloaded`,
		detail: 'Restart draw.io to install it now, or it will be installed when you quit draw.io.'
	}).then(result =>
	{
		if (result.response === 0)
		{
			restartToUpdate();
		}
	})
}

// MSI, zip, portable, deb and rpm installs are not replaced by the updater
function showUpdateAvailable(version)
{
	dialog.showMessageBox(
	{
		type: 'info',
		buttons: ['Download', 'Cancel'],
		defaultId: 0,
		cancelId: 1,
		title: 'draw.io Update',
		message: `draw.io update available (${app.getVersion()} → ${version})`,
		detail: 'Download the new version from its release page and install it the same way as this one.'
	}).then(result =>
	{
		if (result.response === 0)
		{
			openUpdateDownload(version);
		}
	})
}

autoUpdater.on('error', e => notifyUpdateFailure(e, 'autoUpdater error event'))

autoUpdater.on('update-not-available', safeUpdaterListener('update-not-available', (info) =>
{
	if (!manualUpdateCheck) return; // Suppress dialog for background checks

	manualUpdateCheck = false;
	dialog.showMessageBox(
	{
		type: 'info',
		title: 'No updates found',
		message: 'Your application is up-to-date',
	})
}))

// The download listeners below are registered once here, not inside the update prompt
// callback, so repeated manual checks can't stack duplicates (a second install dialog,
// writes to closed progress bars). updateProgressBar is null unless a manual download
// is in progress; the silent background download keeps it null, so these listeners
// no-op and the editor shows the update notice instead.
var updateProgressBar = null;
var updateFirstProg = true;

function reportUpdateError(e)
{
	try
	{
		updateProgressBar.detail = 'Error occurred while fetching updates. ' + (e && e.message? e.message : e)
		updateProgressBar._window.setClosable(true);
	}
	catch (err)
	{
		notifyUpdateFailure(err, 'reportUpdateError');
	}
}

autoUpdater.on('error', safeUpdaterListener('download error', e => {
	if (updateProgressBar == null) return;

	if (updateProgressBar._window != null)
	{
		reportUpdateError(e);
	}
	else
	{
		updateProgressBar.on('ready', function() {
			reportUpdateError(e);
		});
	}
}))

autoUpdater.on('download-progress', safeUpdaterListener('download-progress', (d) => {
	if (updateProgressBar == null) return;

	//On mac, download-progress event is not called, so the indeterminate progress will continue until download is finished
	var percent = d.percent;

	if (percent)
	{
		percent = Math.round(percent * 100)/100;
	}

	if (updateFirstProg)
	{
		updateFirstProg = false;
		updateProgressBar.close();

		var progressBar = new ProgressBar({
			indeterminate: false,
			title: 'draw.io Update',
			text: 'Downloading draw.io update...',
			detail: `${percent}% ...`,
			initialValue: percent
		});

		updateProgressBar = progressBar;

		progressBar
				.on('completed', function() {
					progressBar.detail = 'Download completed.';
				})
				.on('aborted', function(value) {
					if (__DEV__)
					{
						log.error(`progress aborted... ${value}`);
					}
				})
				.on('progress', function(value) {
					progressBar.detail = `${value}% ...`;
				})
				.on('ready', function() {
					//InitialValue doesn't set the UI! so this is needed to render it correctly
					progressBar.value = percent;
				});
	}
	else
	{
		updateProgressBar.value = percent;
	}
}));

autoUpdater.on('update-downloaded', safeUpdaterListener('update-downloaded', (info) => {
	setUpdateState('downloaded', info.version);

	if (updateProgressBar == null) return;

	// The window must always be closed here: unlike electron-progressbar,
	// ProgressBar has no closeOnComplete, so a completed bar stays open
	// and would cover the install prompt [jgraph/drawio-desktop#2516]
	updateProgressBar.close()
	updateProgressBar = null;

	showUpdateReady(info.version);
}));

autoUpdater.on('update-available', safeUpdaterListener('update-available', (info) =>
{
	const manual = manualUpdateCheck;
	manualUpdateCheck = false;

	if (updateMode == 'notify')
	{
		setUpdateState('available', info.version);

		if (manual)
		{
			showUpdateAvailable(info.version);
		}

		return;
	}

	// Background path: download quietly, the editor shows a notice when it is ready
	if (silentUpdate && !manual)
	{
		setUpdateState('downloading', info.version);
		safeUpdaterCall('downloadUpdate (silent)', () => autoUpdater.downloadUpdate());
		return;
	}

	dialog.showMessageBox(
	{
		type: 'question',
		buttons: manual ? ['Ok', 'Cancel'] : (isEnforced(companyConfig, 'autoUpdate') ?
			['Ok', 'Later'] : ['Ok', 'Later', 'Don\'t Ask Again']),
		defaultId: 0,
		cancelId: 1,
		title: 'Confirm draw.io Update',
		message: `draw.io update available (${app.getVersion()} → ${info.version}).\n\nWould you like to download and install new version?`,
		detail: 'When the download is finished, draw.io installs it on restart or when you quit',
	}).then( result =>
	{
		if (result.response === 0)
		{
			// Reset the per-download state targeted by the module-level download listeners
			if (updateProgressBar != null)
			{
				updateProgressBar.close();
			}

			updateFirstProg = true;
			updateProgressBar = new ProgressBar({
				title: 'draw.io Update',
				text: 'Downloading draw.io update...'
			});

			setUpdateState('downloading', info.version);
			safeUpdaterCall('downloadUpdate (manual)', () => autoUpdater.downloadUpdate())
		}
		else if (result.response === 2)
		{
			setAutoUpdateEnabled(false);
		}
	})
}))

//Pdf export
const PIXELS_PER_INCH = 100.117		// Usually it is 100 pixels per inch but this give better results
const PNG_CHUNK_IDAT = 1229209940;
const LARGE_IMAGE_AREA = 30000000;

//NOTE: Key length must not be longer than 79 bytes (not checked)
function writePngWithText(origBuff, key, text, compressed, base64encoded)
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
		log.error(e.message, {stack: e.stack});
		throw new Error("PNGImageDecoder1");
	}

	try
	{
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

				var crcVal = 0xffffffff;
				crcVal = crc.crcjam(outBuff.subarray(crcStart, outOffset), crcVal);

				// CRC
				outBuff.writeInt32BE(crcVal ^ 0xffffffff, outOffset);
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
	catch (e)
	{
		log.error(e.message, {stack: e.stack});
		throw e;
	}
}

// Adds PDF annotations for cell tooltips and notes. Tooltips become
// invisible read-only button widgets whose /TU alternate field name shows
// the tooltip on hover in PDF viewers (the standard PDF tooltip mechanism,
// also read by screen readers). Notes become standard sticky note
// annotations with a click popup at the bottom left corner of the cell.
// Rects are in CSS pixels relative to the rendered page, so scaling to
// PDF points uses the actual page size of the output. Failures are
// logged and ignored as annotations must not break the export.
function addDiagramAnnotations(pdfDoc, annots)
{
	if (annots == null || !Array.isArray(annots) || annots.length == 0)
	{
		return;
	}

	try
	{
		const context = pdfDoc.context;
		const pages = pdfDoc.getPages();
		let acroForm = null;
		let emptyAp = null;

		for (let i = 0; i < annots.length; i++)
		{
			const t = annots[i];

			if (t == null || !(t.page >= 1) || t.page > pages.length ||
				!isFinite(t.x) || !isFinite(t.y) || !(t.w > 0) || !(t.h > 0) ||
				!(t.pw > 0) || !(t.ph > 0) || typeof t.tip !== 'string' || t.tip == '')
			{
				continue;
			}

			const page = pages[t.page - 1];
			const pageH = page.getHeight();
			const sx = page.getWidth() / t.pw;
			const sy = pageH / t.ph;
			const text = PDFHexString.fromText(t.tip.substring(0, 4096));

			if (t.type == 'note')
			{
				// Sticky note with the standard viewer icon centered on the
				// bottom left corner of the cell (NoZoom | NoRotate | Print)
				const ix = Math.max(8, t.x * sx);
				const iy = Math.max(8, pageH - (t.y + t.h) * sy);

				const note = context.obj({
					Type: 'Annot',
					Subtype: 'Text',
					Rect: [ix - 8, iy - 8, ix + 8, iy + 8],
					Contents: text,
					Name: 'Comment',
					F: 28,
					C: [1, 0.85, 0.3],
					P: page.ref
				});
				const noteRef = context.register(note);

				const popup = context.obj({
					Type: 'Annot',
					Subtype: 'Popup',
					Rect: [ix + 12, Math.max(0, iy - 90), ix + 192, iy + 20],
					Parent: noteRef,
					Open: false
				});
				const popupRef = context.register(popup);
				note.set(PDFName.of('Popup'), popupRef);

				page.node.addAnnot(noteRef);
				page.node.addAnnot(popupRef);
			}
			else
			{
				if (emptyAp == null)
				{
					// Shared empty appearance stream so viewers render nothing
					// for the widgets without complaining about a missing
					// appearance
					emptyAp = context.register(context.stream('', {
						Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 1, 1]
					}));
				}

				const widget = context.obj({
					Type: 'Annot',
					Subtype: 'Widget',
					FT: 'Btn',
					// Pushbutton (bit 17) + read-only (bit 1): no value, no focus
					Ff: 65537,
					T: PDFHexString.fromText('tooltip.' + i),
					TU: text,
					F: 4,
					Rect: [t.x * sx, pageH - (t.y + t.h) * sy,
						(t.x + t.w) * sx, pageH - t.y * sy],
					P: page.ref,
					AP: { N: emptyAp }
				});

				const widgetRef = context.register(widget);
				page.node.addAnnot(widgetRef);

				if (acroForm == null)
				{
					acroForm = pdfDoc.catalog.getOrCreateAcroForm();
				}

				acroForm.addField(widgetRef);
			}
		}
	}
	catch (e)
	{
		log.error('Failed to add PDF annotations:', e);
	}
}

async function mergePdfs(pdfFiles, xml, annots)
{
	// Only ever called with a single PDF since the per-page render loop was
	// removed with [jgraph/drawio-desktop#2170]. Older releases merged the
	// parts here with the XML as a file attachment, a format readPdfXml
	// retains support for importing

	// Converts to PDF 1.7 with compression
	const pdfDoc = await PDFDocument.load(pdfFiles[0]);
	pdfDoc.setCreator('diagrams.net');

	// KNOWN: Attachments produce smaller files but break
	// internal links in pdf-lib so using Subject for now
	if (xml != null)
	{
		pdfDoc.setSubject(encodeURIComponent(xml).
			replace(/\(/g, "\\(").replace(/\)/g, "\\)"));
	}

	addDiagramAnnotations(pdfDoc, annots);

	// Forces /ObjStm so the hex-encoded Subject is reachable by the PDF
	// importer [jgraph/drawio-desktop#2394]
	const pdfBytes = await pdfDoc.save({ useObjectStreams: true });

	return Buffer.from(pdfBytes);
}

function readSvgXml(svgString)
{
	// Extracts content attribute from SVG root element
	var match = /\bcontent="([^"]*)"/.exec(svgString);

	if (match != null && match[1] != null)
	{
		var tmp = match[1];

		// Decode HTML entities
		tmp = tmp.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
			.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
			.replace(/&#x2F;/g, '/');

		if (tmp.charAt(0) != '<' && tmp.charAt(0) != '%')
		{
			tmp = Buffer.from(tmp, 'base64').toString('utf-8');
		}

		if (tmp.charAt(0) == '%')
		{
			tmp = decodeURIComponent(tmp);
		}

		if (tmp != null && tmp.length > 0)
		{
			return tmp;
		}
	}

	return null;
}

//TODO Use canvas to export images if math is not used to speedup export (no capturePage). Requires change to export3.html also
function exportDiagram(event, args, directFinalize)
{
	if (event != null && event.senderFrame != null &&
		!validateSender(event.senderFrame)) return null;

	// Only the first reply counts: a renderer that dies while printing or
	// capturing fails that step too, which replies an error of its own
	var reply = event.reply;
	var replied = false;

	event.reply = function()
	{
		if (!replied)
		{
			replied = true;
			reply.apply(event, arguments);
		}
	};

	var browser = null;
	
	try
	{
		browser = new BrowserWindow({
			webPreferences: {
				preload: `${__dirname}/electron-preload.js`,
				backgroundThrottling: false,
				contextIsolation: true,
				nodeIntegration: false,
				webviewTag: false,
				webSecurity: true,
				disableBlinkFeatures: 'Auxclick', // Is this needed?
				// Electron 42 offscreen DPR defaults to 1; force 2 so post-capture img.resize() downsamples [jgraph/drawio-desktop#2422]
				offscreen: { deviceScaleFactor: 2 },
			},
			show : false,
			frame: false,
			enableLargerThanScreen: true,
			transparent: args.format == 'png' && (args.bg == null || args.bg == 'none'),
			parent: windowsRegistry[0] //set parent to first opened window. Not very accurate, but useful when all visible windows are closed
		});

		browser.loadURL(`file://${codeDir}/export3.html`);

		// The messages of the page are handled on contents.ipc, which gets those
		// of this window only and ends with it. ipcMain gets those of all windows,
		// so that an export took the result of another one at the same time
		const contents = browser.webContents;

		// Can be before the page has loaded, eg. if a CLI export times out
		const finalize = function()
		{
			if (!browser.isDestroyed())
			{
				browser.destroy();
			}
		};

		if (directFinalize === true)
		{
			event.finalize = finalize;
		}
		else
		{
			// Destroys the window after the response was received by the caller,
			// not those of the exports of other windows
			const onFinalize = function(e)
			{
				if (e.sender === event.sender)
				{
					finalize();
				}
			};

			ipcMain.on('export-finalize', onFinalize);
			event.sender.once('destroyed', finalize);

			contents.once('destroyed', function()
			{
				ipcMain.removeListener('export-finalize', onFinalize);
				event.sender.removeListener('destroyed', finalize);
			});
		}

		// A renderer that crashed or was killed (eg. out of memory) never
		// replies. Not emitted when finalize destroys the window
		contents.on('render-process-gone', function(e, details)
		{
			event.reply('export-error', 'Renderer process gone (' + details.reason + ')');
		});

		// Resolved diagram XML reported by the renderer (render-finished). For
		// Mermaid/CSV/layout inputs the CLI never set args.xml (or it's the
		// pre-layout source), so this is preferred when embedding XML (-e).
		var resolvedXml = null;

		contents.on('did-finish-load', function()
	    {
			function renderingFinishHandler(e, renderInfo)
			{
				if (!validateSender(e.senderFrame)) return null;

				if (renderInfo == null)
				{
					event.reply('export-error');
					return;
				}

				if (renderInfo.xml != null)
				{
					resolvedXml = renderInfo.xml;
				}

				var pageCount = renderInfo.pageCount, bounds = null, diagramAnnots = null;
				//For some reason, Electron 9 doesn't send this object as is without stringifying. Usually when variable is external to function own scope
				try
				{
					bounds = JSON.parse(renderInfo.bounds);
				}
				catch(e)
				{
					bounds = null;
				}

				try
				{
					diagramAnnots = (renderInfo.annots != null) ?
						JSON.parse(renderInfo.annots) : null;
				}
				catch(e)
				{
					diagramAnnots = null;
				}
				
				var pdfOptions = {};
				var hasError = false;
				
				if (bounds == null || bounds.width < 5 || bounds.height < 5) //very small page size never return from printToPDF
				{
					//A workaround to detect errors in the input file or being empty file
					hasError = true;
				}
				else
				{
					pdfOptions = {
						preferCSSPageSize: true,
						printBackground: true
					}
				}
				
				var base64encoded = args.base64 == '1';
				
				if (hasError)
				{
					event.reply('export-error');
				}
				else if (args.format == 'png' || args.format == 'jpg' || args.format == 'jpeg')
				{
					//Adds an extra pixel to prevent scrollbars from showing
					var newBounds = {width: Math.ceil(bounds.width + bounds.x) + 1, height: Math.ceil(bounds.height + bounds.y) + 1};
					browser.setBounds(newBounds);
					
					//TODO The browser takes sometime to show the graph (also after resize it takes some time to render)
					//	 	1 sec is most probably enough (for small images, 5 for large ones) BUT not a stable solution
					setTimeout(function()
					{
						// Ended by a CLI timeout in the meantime
						if (browser.isDestroyed()) return;

						browser.capturePage().then(function(img)
						{
							//Image is double the given bounds, so resize is needed!
							var tScale = 1;

							//If user defined width and/or height, enforce it precisely here. Height override width
							if (args.h)
							{
								tScale = args.h / newBounds.height;
							}
							else if (args.w)
							{
								tScale = args.w / newBounds.width;
							}
							
							newBounds.width *= tScale;
							newBounds.height *= tScale;
							img = img.resize(newBounds);

							var data = args.format == 'png'? img.toPNG() : img.toJPEG(args.jpegQuality || 90);
							
							if (args.dpi != null && args.format == 'png')
							{
								data = writePngWithText(data, 'dpi', args.dpi);
							}
							
							var embedSource = (resolvedXml != null) ? resolvedXml : args.xml;

							if (args.embedXml == "1" && args.format == 'png' && embedSource != null)
							{
								data = writePngWithText(data, "mxGraphModel", embedSource, true,
										base64encoded);
							}
							else
							{
								if (base64encoded)
								{
									data = data.toString('base64');
								}
							}
							
							event.reply('export-success', data);
						});
					}, bounds.width * bounds.height < LARGE_IMAGE_AREA? 1000 : 5000);
				}
				else if (args.format == 'pdf')
				{
					if (args.print)
					{
						pdfOptions = getPrintOptions(args.pageWidth, args.pageHeight);

						var printFinished = (success, errorType) =>
						{
							//Consider all as success
							event.reply('export-success', {});
							// Notify the user with an error if it fails
							if (!success && errorType != 'Print job canceled')
							{
								dialog.showMessageBox(null, {
									type: 'error',
									title: 'Printing Error',
									message: 'There was an error printing. ' + errorType
								});
							}
						};

						contents.print(pdfOptions, (success, errorType) =>
						{
							// Electron 43.0 to 43.1 failed webContents.print() with any options on
							// all platforms as 'Invalid printer settings' (electron/electron#52266,
							// fixed in 43.2.0 and 44.0.0). Kept as a safety net: retry once without
							// settings so the native dialog opens and the user sets paper size and
							// scale there, as before Electron 41.
							if (!success && errorType == 'Invalid printer settings')
							{
								console.log('Print settings rejected by Electron, retrying without settings');
								contents.print({}, printFinished);
							}
							else
							{
								printFinished(success, errorType);
							}
						});
					}
					else
					{
						contents.printToPDF(pdfOptions).then(async (data) =>
						{
							// The render above already produced a single PDF for the
							// whole page range (or all pages) with cross-page links
							// intact. We merge it as-is to normalize the PDF and embed
							// the diagram XML. Previously the remaining pages of a range
							// were re-rendered one at a time and appended, which added
							// duplicate trailing pages and broke internal hyperlinks
							// [jgraph/drawio-desktop#2170]. "All Pages" was unaffected
							// because its from/to collapsed to one page, exiting the loop
							// after the first full-document render.
							data = await mergePdfs([data], args.embedXml == '1' ?
								((resolvedXml != null) ? resolvedXml : args.xml) : null,
								diagramAnnots);
							event.reply('export-success', data);
						})
						.catch((error) => 
						{
							event.reply('export-error', error);
						});
					}
				}
				else if (args.format == 'svg')
				{
					contents.send('get-svg-data');
					
					contents.ipc.once('svg-data', (e, data) =>
					{
						if (!validateSender(e.senderFrame)) return null;

						event.reply('export-success', data);
					});
				}
				else
				{
					event.reply('export-error', 'Error: Unsupported format');
				}
			};
			
			// Sent instead of render-finished for input the renderer cannot
			// convert, eg. invalid Mermaid or an unknown --layout
			function exportErrorHandler(e, msg)
			{
				if (!validateSender(e.senderFrame)) return null;

				event.reply('export-error', msg);
			};

			contents.ipc.once('render-finished', renderingFinishHandler);
			contents.ipc.once('export-error', exportErrorHandler);

			// The page sends the JSON export on xml-data as well
			if (args.format == 'xml' || args.format == 'json')
			{
				contents.ipc.once('xml-data', (e, data) =>
				{
					if (!validateSender(e.senderFrame)) return null;

					event.reply('export-success', data);
				});
				
				contents.ipc.once('xml-data-error', (e) =>
				{
					if (!validateSender(e.senderFrame)) return null;

					event.reply('export-error');
				});
			}
			
			args.border = args.border || 0;
			args.scale = args.scale || 1;
			
			var title = getExportTitle(args.filename);

			if (title != null)
			{
				args.fileTitle = title;
			}
			
			contents.send('render', args);
	    });
	}
	catch (e)
	{
		if (browser != null)
		{
			browser.destroy();
		}

		event.reply('export-error', e);
		console.log('export-error', e);
	}
};

// The export of older web apps, which cannot tell the answers of exports apart.
// Newer ones use the request with the action export (see requestExport).
ipcMain.on('export', exportDiagram);

//================================================================
// Renderer Helper functions
//================================================================

const { O_SYNC, O_CREAT, O_WRONLY, O_TRUNC, O_RDONLY } = fs.constants;
const DRAFT_PREFEX = '.$';
const OLD_DRAFT_PREFEX = '~$';
const DRAFT_EXT = '.dtmp';
const BKP_PREFEX = '.$';
const OLD_BKP_PREFEX = '~$';
const BKP_EXT = '.bkp';

/**
 * Checks the file content type
 * Confirm content is xml, json, pdf, png, jpg, svg, vsdx ...
 */
function checkFileContent(body, enc)
{
	if (body != null)
	{
		let head, headBinay;
		
		if (typeof body === 'string')
		{
			if (enc === 'base64')
			{
				headBinay = Buffer.from(body.substring(0, 22), 'base64');
				head = headBinay.toString();
			}
			else
			{
				head = body.substring(0, 16);
				headBinay = Buffer.from(head);
			}
		}
		else
		{
			head = new TextDecoder("utf-8").decode(body.subarray(0, 16));
			headBinay = body;
		}
		
		let c1 = head[0],
		c2 = head[1],
		c3 = head[2],
		c4 = head[3],
		c5 = head[4],
		c6 = head[5],
		c7 = head[6],
		c8 = head[7],
		c9 = head[8],
		c10 = head[9],
		c11 = head[10],
		c12 = head[11],
		c13 = head[12],
		c14 = head[13],
		c15 = head[14],
		c16 = head[15];

		let cc1 = headBinay[0],
		cc2 = headBinay[1],
		cc3 = headBinay[2],
		cc4 = headBinay[3],
		cc5 = headBinay[4],
		cc6 = headBinay[5],
		cc7 = headBinay[6],
		cc8 = headBinay[7],
		cc9 = headBinay[8],
		cc10 = headBinay[9],
		cc11 = headBinay[10],
		cc12 = headBinay[11],
		cc13 = headBinay[12],
		cc14 = headBinay[13],
		cc15 = headBinay[14],
		cc16 = headBinay[15];

		if (c1 == '<')
		{
			// text/html
			if (c2 == '!'
					|| ((c2 == 'h'
							&& (c3 == 't' && c4 == 'm' && c5 == 'l'
									|| c3 == 'e' && c4 == 'a' && c5 == 'd')
							|| (c2 == 'b' && c3 == 'o' && c4 == 'd'
									&& c5 == 'y')))
					|| ((c2 == 'H'
							&& (c3 == 'T' && c4 == 'M' && c5 == 'L'
									|| c3 == 'E' && c4 == 'A' && c5 == 'D')
							|| (c2 == 'B' && c3 == 'O' && c4 == 'D'
									&& c5 == 'Y'))))
			{
				return true;
			}

			// application/xml
			if (c2 == '?' && c3 == 'x' && c4 == 'm' && c5 == 'l'
					&& c6 == ' ')
			{
				return true;
			}
			
			// application/svg+xml
			if (c2 == 's' && c3 == 'v' && c4 == 'g' && c5 == ' ')
			{
				return true;
			}

			// Embed cases img and iframe
			if (c2 == 'i' && c3 == 'm' && c4 == 'g' && c5 == ' '
					|| (c2 == 'i' && c3 == 'f' && c4 == 'r' && c5 == 'a'
							&& c6 == 'm' && c7 == 'e' && c8 == ' '))
			{
				return true;
			}
		}

		// big and little (identical) endian UTF-8 encodings, with BOM
		// application/xml
		if (cc1 == 0xef && cc2 == 0xbb && cc3 == 0xbf)
		{
			if (c4 == '<' && c5 == '?' && c6 == 'x')
			{
				return true;
			}
		}

		// big and little endian UTF-16 encodings, with byte order mark
		// application/xml
		if (cc1 == 0xfe && cc2 == 0xff)
		{
			if (cc3 == 0 && c4 == '<' && cc5 == 0 && c6 == '?' && cc7 == 0
					&& c8 == 'x')
			{
				return true;
			}
		}

		// application/xml
		if (cc1 == 0xff && cc2 == 0xfe)
		{
			if (c3 == '<' && cc4 == 0 && c5 == '?' && cc6 == 0 && c7 == 'x'
					&& cc8 == 0)
			{
				return true;
			}
		}

		// big and little endian UTF-32 encodings, with BOM
		// application/xml
		if (cc1 == 0x00 && cc2 == 0x00 && cc3 == 0xfe && cc4 == 0xff)
		{
			if (cc5 == 0 && cc6 == 0 && cc7 == 0 && c8 == '<' && cc9 == 0
					&& cc10 == 0 && cc11 == 0 && c12 == '?' && cc13 == 0
					&& cc14 == 0 && cc15 == 0 && c16 == 'x')
			{
				return true;
			}
		}

		// application/xml
		if (cc1 == 0xff && cc2 == 0xfe && cc3 == 0x00 && cc4 == 0x00)
		{
			if (c5 == '<' && cc6 == 0 && cc7 == 0 && cc8 == 0 && c9 == '?'
					&& cc10 == 0 && cc11 == 0 && cc12 == 0 && c13 == 'x'
					&& cc14 == 0 && cc15 == 0 && cc16 == 0)
			{
				return true;
			}
		}

		// application/pdf (%PDF-)
		if (cc1 == 37 && cc2 == 80 && cc3 == 68 && cc4 == 70 && cc5 == 45)
		{
			return true;
		}

		// image/png
		if ((cc1 == 137 && cc2 == 80 && cc3 == 78 && cc4 == 71 && cc5 == 13
				&& cc6 == 10 && cc7 == 26 && cc8 == 10) ||
			(cc1 == 194 && cc2 == 137 && cc3 == 80 && cc4 == 78 && cc5 == 71 && cc6 == 13 //Our embedded PNG+XML
				&& cc7 == 10 && cc8 == 26 && cc9 == 10))
		{
			return true;
		}

		// image/jpeg
		if (cc1 == 0xFF && cc2 == 0xD8 && cc3 == 0xFF)
		{
			if (cc4 == 0xE0 || cc4 == 0xEE)
			{
				return true;
			}

			/**
			 * File format used by digital cameras to store images.
			 * Exif Format can be read by any application supporting
			 * JPEG. Exif Spec can be found at:
			 * http://www.pima.net/standards/it10/PIMA15740/Exif_2-1.PDF
			 */
			if ((cc4 == 0xE1) && (c7 == 'E' && c8 == 'x' && c9 == 'i'
					&& c10 == 'f' && cc11 == 0))
			{
				return true;
			}
		}

		// image/webp
		if (cc1 == 0x52 && cc2 == 0x49 && cc3 == 0x46 && cc4 == 0x46)	//RIFF
		{
			if (cc9 == 0x57 && cc10 == 0x45 && cc11 == 0x42 && cc12 == 0x50) //WEBP
			{
				return true;
			}
		}

		// image/gif (GIF87a, GIF89a)
		if (cc1 == 0x47 && cc2 == 0x49 && cc3 == 0x46 && cc4 == 0x38
				&& (cc5 == 0x37 || cc5 == 0x39) && cc6 == 0x61)
		{
			return true;
		}

		// video/mp4 (ftyp box, size < 64K)
		if (cc1 == 0 && cc2 == 0 && cc5 == 0x66 && cc6 == 0x74
				&& cc7 == 0x79 && cc8 == 0x70)
		{
			return true;
		}

		// vsdx, vssx (also zip, jar, odt, ods, odp, docx, xlsx, pptx, apk, aar)
		if (cc1 == 0x50 && cc2 == 0x4B && cc3 == 0x03 && cc4 == 0x04)
		{
			return true;
		}
		else if (cc1 == 0x50 && cc2 == 0x4B && cc3 == 0x03 && cc4 == 0x06)
		{
			return true;
		}

		// json
		if (c1 == '{' || c1 == '[')
		{
			return true;
		}
		
		// mxfile, mxlibrary, mxGraphModel
		if (c1 == '<' && c2 == 'm' && c3 == 'x')
		{
			return true;
		}
	}

	return false;
};

function isConflict(origStat, stat)
{
	return stat != null && origStat != null && stat.mtimeMs != origStat.mtimeMs;
};

function reqStr(v, name)
{
	if (typeof v !== 'string' || !v)
	{
		throw new Error('bad arg: ' + name);
	}

	return v;
}

// Returns true if `realpath` is a draft- or backup-naming variant of any path
// in blessedPaths (same directory, basename starts with DRAFT_PREFEX +
// origBasename or BKP_PREFEX + origBasename). Drafts and backups are
// derivative — drawio writes them as siblings of files the user opened.
function isDraftOrBkpOfBlessed(realpath)
{
	const dir = path.dirname(realpath);
	const base = path.basename(realpath);

	for (const blessed of blessedPaths)
	{
		if (path.dirname(blessed) !== dir) continue;

		const blessedBase = path.basename(blessed);

		if (base.startsWith(DRAFT_PREFEX + blessedBase) ||
			base.startsWith(OLD_DRAFT_PREFEX + blessedBase) ||
			base.startsWith(BKP_PREFEX + blessedBase) ||
			base.startsWith(OLD_BKP_PREFEX + blessedBase))
		{
			return true;
		}
	}

	return false;
}

// A remembered path is converted on its own once per session, see
// onceForEachPath
const convertBlessedPathOnce = onceForEachPath((p) => convertBlessedPaths([p]));

// True if the conversion of the remembered paths (convertBlessedPaths), which
// a check can come before, made realpath allowed. A remembered path is
// converted on its own first, so that it does not wait behind a drive that
// does not answer, and only once, so that a drive that is connected later in
// the session still gets its paths converted but the renderer cannot have a
// path checked again and again
async function isBlessedAfterConversion(resolved, realpath)
{
	if (blessedPathsConversion == null)
	{
		return false;
	}

	if (resolved !== realpath && blessedPaths.has(resolved))
	{
		await convertBlessedPathOnce(resolved);

		if (blessedPaths.has(realpath))
		{
			return true;
		}
	}

	try { await blessedPathsConversion; } catch (e) {}

	return blessedPaths.has(realpath) || isDraftOrBkpOfBlessed(realpath);
}

// The folders that no renderer request may reach, as named and as the native
// realpath gives them, since the paths checked are native realpaths (a mapped
// or subst drive, a link in the install path). Windows compares them without
// case, see isInsideFolder
let appFolders = null;
let userDataFolders = null;

function getFolderForms(folder)
{
	const forms = [folder];

	try
	{
		forms.push(fs.realpathSync.native(folder));
	}
	catch (e) {} // Missing, or no realpath on this file system

	return forms;
}

// A promise of the company configuration's files in both forms. Looked up
// asynchronously: a ConfigFile on a share that does not answer held the main
// process, and every window, for the network timeout at the first save. The
// lookups are queued with those of the configured files, so a share that does
// not answer holds no more than a few of libuv's threads.
let companyConfigFiles = null;

function getCompanyConfigFiles()
{
	if (companyConfigFiles == null)
	{
		companyConfigFiles = Promise.all(companyConfig.files.map(async (file) =>
		{
			try
			{
				return [file, await configPathGrants.realpath(file)];
			}
			catch (e)
			{
				return [file]; // Missing, or no realpath on this file system
			}
		})).then((forms) => forms.flat());
	}

	return companyConfigFiles;
}

function getAppFolders()
{
	if (appFolders == null)
	{
		appFolders = getFolderForms(appBaseDir);
	}

	return appFolders;
}

function getUserDataFolders()
{
	if (userDataFolders == null)
	{
		try
		{
			userDataFolders = getFolderForms(path.resolve(app.getPath('userData')));
		}
		catch (e)
		{
			return [];
		}
	}

	return userDataFolders;
}

// Canonicalises a renderer-supplied path for the authorisation checks below:
// returns both the lexically-resolved path and its realpath, and rejects
// anything that isn't a usable path or that points inside the folder the app
// runs from. That is the whole folder, not only resources and the exe: Windows
// loads a DLL of any name from the exe's folder first, urlParams.json there
// reconfigures every window and draw.io.exe.local redirects the DLLs, so a
// file saved there under a name the renderer suggested changes the app at its
// next start. Portable and zip users who keep diagrams next to the app get a
// message that says so [jgraph/drawio#5631].
async function canonicalisePath(p)
{
	if (typeof p !== 'string' || !p || p.includes('\0'))
	{
		throw new Error('path not authorised');
	}

	const resolved = path.resolve(p);
	let realpath;

	try
	{
		// Native realpath, the same call blessPath and ConfigPathGrants must
		// use for their paths to match
		realpath = await fsProm.realpath(resolved);
	}
	catch (e)
	{
		// A dangling or looping symlink is not a new file. Falling back to
		// its lexical name would authorise writes through that link.
		let stat;

		try
		{
			stat = await fsProm.lstat(resolved);
		}
		catch (statError)
		{
			if (statError.code !== 'ENOENT') throw statError;
		}

		if (stat?.isSymbolicLink())
		{
			throw new Error('path not authorised');
		}

		// File doesn't exist yet (e.g. Save As to a new file). Canonicalise
		// the parent directory so symlinks in the directory chain are still
		// resolved.
		try
		{
			const parentReal = await fsProm.realpath(path.dirname(resolved));
			realpath = path.join(parentReal, path.basename(resolved));
		}
		catch (e2)
		{
			// Neither the file nor its parent could be realpath-canonicalised.
			// This happens on filesystems whose driver doesn't support the
			// underlying call (e.g. WinFSP "local" / Cryptomator, some FUSE
			// mounts), not just on missing paths. realpath is a defence-in-depth
			// measure against symlink traversal; when it's simply unavailable we
			// must not deny an otherwise-authorised request, so fall back to the
			// lexically-resolved path. The path sets are still consulted by the
			// callers, so only paths the user authorised are accepted.
			realpath = resolved;
		}
	}

	if (isInsideFolders(realpath, getAppFolders(), isWin))
	{
		throw appFolderError(appBaseDir);
	}

	return {resolved: resolved, realpath: realpath};
};

// The renderer is semi-untrusted: it parses attacker-controlled diagram XML,
// .vsdx, SVG, Mermaid, etc. validateSender is necessary but not sufficient,
// because a renderer-side XSS attacker would also pass it. So write-side IPC
// handlers must additionally confirm the requested path is one the user has
// authorised through OS chrome (file picker, file association, argv) — see
// blessPath. This function realpath-canonicalises the requested path
// (defeating symlink traversal) and accepts only paths in blessedPaths or
// their draft/backup siblings.
async function assertWritablePath(p)
{
	const {resolved, realpath} = await canonicalisePath(p);

	// Block writes anywhere inside userData (settings store, Local Storage)
	if (isInsideFolders(realpath, getUserDataFolders(), isWin))
	{
		throw new Error('path not authorised');
	}

	// and to the files of the company configuration, wherever they are
	const companyFiles = await getCompanyConfigFiles();

	if (isInsideFolders(realpath, companyFiles, isWin) ||
		isInsideFolders(resolved, companyFiles, isWin))
	{
		throw new Error('path not authorised');
	}

	// The lexical name must never override an unauthorised symlink target.
	if (isBlessedPath(realpath, resolved))
	{
		return;
	}

	if (isDraftOrBkpOfBlessed(realpath))
	{
		return;
	}

	if (await isBlessedAfterConversion(resolved, realpath))
	{
		return;
	}

	throw new Error('path not authorised');
};

// The read side needs the same authorisation as the write side above: without
// it the renderer can read any file the user can, and diagram content alone is
// enough to reach it (a cell style's fontSource is fetched through readFile and
// embedded in exports), so this is not gated on a renderer XSS. Accepts the same
// paths as assertWritablePath plus the local paths named in the configuration
// of the requesting window that the user has allowed, which are loaded on every
// launch and so are never blessed through a file dialog, see config-paths.js
// [jgraph/drawio-desktop#1278].
async function assertReadablePath(webContents, p)
{
	// Nothing that is read reaches a window before its configuration has been
	// read, so no file content can have changed it by then
	await configPathGrants.waitForCollection(webContents);

	const {resolved, realpath} = await canonicalisePath(p);

	if (isBlessedPath(realpath, resolved) || isDraftOrBkpOfBlessed(realpath) ||
		missingArgPaths.has(realpath))
	{
		return;
	}

	// Waits for the user's answer if the configuration names files that were
	// not allowed before. Never reads the configuration again: by now script
	// from a diagram may be running in the page and could have rewritten it.
	if (await configPathGrants.isReadable(webContents, realpath))
	{
		return;
	}

	// The sidebar asks for legacy custom libraries while
	// migrateLegacyLibrariesOnce may still be reading them from the renderer
	if (legacyLibrariesMigration != null)
	{
		try { await legacyLibrariesMigration; } catch (e) {}

		if (isBlessedPath(realpath, resolved))
		{
			return;
		}
	}

	if (await isBlessedAfterConversion(resolved, realpath))
	{
		return;
	}

	throw new Error('path not authorised');
};

function getDraftFileName(fileObject)
{
	let filePath = fileObject.path;
	let draftFileName = '', counter = 1, uniquePart = '';

	do
	{
		draftFileName = path.join(path.dirname(filePath), DRAFT_PREFEX + path.basename(filePath) + uniquePart + DRAFT_EXT);
		uniquePart = '_' + counter++;
	} while (fs.existsSync(draftFileName));

	return draftFileName;
};

async function getFileDrafts(webContents, fileObject)
{
	let filePath = fileObject.path;

	// Drafts are siblings derived from filePath, so authorising the file the
	// drafts belong to authorises the whole set
	await assertReadablePath(webContents, filePath);

	let draftsPaths = [], drafts = [], draftFileName, counter = 1, uniquePart = '';

	do
	{
		draftsPaths.push(draftFileName);
		draftFileName = path.join(path.dirname(filePath), DRAFT_PREFEX + path.basename(filePath) + uniquePart + DRAFT_EXT);
		uniquePart = '_' + counter++;
	} while (fs.existsSync(draftFileName)); //TODO this assume continuous drafts names

	//Port old draft files to new prefex
	counter = 1;
	uniquePart = '';
	let draftExists = false;

	do
	{
		draftFileName = path.join(path.dirname(filePath), OLD_DRAFT_PREFEX + path.basename(filePath) + uniquePart + DRAFT_EXT);
		draftExists = fs.existsSync(draftFileName);
		
		if (draftExists)
		{
			const newDraftFileName = path.join(path.dirname(filePath), DRAFT_PREFEX + path.basename(filePath) + uniquePart + DRAFT_EXT);
			await fsProm.rename(draftFileName, newDraftFileName);
			draftsPaths.push(newDraftFileName);
		}

		uniquePart = '_' + counter++;
	} while (draftExists); //TODO this assume continuous drafts names

	//Skip the first null element
	for (let i = 1; i < draftsPaths.length; i++)
	{
		try
		{
			let stat = await fsProm.lstat(draftsPaths[i]);
			drafts.push({data: await fsProm.readFile(draftsPaths[i], 'utf8'), 
						created: stat.ctimeMs,
						modified: stat.mtimeMs,
						path: draftsPaths[i]});
		}
		catch (e){} // Ignore
	}

	return drafts;
};

async function saveDraft(fileObject, data)
{
	var draftFileName = fileObject.draftFileName || getDraftFileName(fileObject);

	if (!checkFileContent(data))
	{
		throw new Error('Invalid file data');
	}

	await assertWritablePath(draftFileName);

	let draftFh;

	try
	{
		draftFh = await fsProm.open(draftFileName, O_SYNC | O_CREAT | O_WRONLY | O_TRUNC);
		await fsProm.writeFile(draftFh, data, 'utf8');
		await draftFh.sync(); // Flush to disk
	}
	finally
	{
		await draftFh?.close();
	}

	if (isWin)
	{
		try
		{
			// Add Hidden attribute:
			var child = spawn(getSystem32Path('attrib.exe'), ['+h', draftFileName]);
			child.on('error', function(err)
			{
				console.log('hiding draft file error: ' + err);
			});
		} catch(e) {}
	}

	return draftFileName;
}

// Reads the .bkp backup written before the last overwrite (see saveFile),
// used for best-effort recovery when the main file fails to load. Returns
// {data, created, modified, path} or null if no readable backup exists.
async function getBkpFile(webContents, fileObject)
{
	let filePath = fileObject.path;

	// The backup is a sibling derived from filePath (see saveFile)
	await assertReadablePath(webContents, filePath);

	let bkpPaths = [
		path.join(path.dirname(filePath), BKP_PREFEX + path.basename(filePath) + BKP_EXT),
		path.join(path.dirname(filePath), OLD_BKP_PREFEX + path.basename(filePath) + BKP_EXT)
	];

	for (let i = 0; i < bkpPaths.length; i++)
	{
		try
		{
			let stat = await fsProm.lstat(bkpPaths[i]);
			return {data: await fsProm.readFile(bkpPaths[i], 'utf8'),
					created: stat.ctimeMs,
					modified: stat.mtimeMs,
					path: bkpPaths[i]};
		}
		catch (e){} // Ignore, try next prefix / no backup
	}

	return null;
};

async function saveFile(fileObject, data, origStat, overwrite, defEnc)
{
	if (!checkFileContent(data))
	{
		throw new Error('Invalid file data');
	}

	if (fileObject == null || typeof fileObject.path !== 'string')
	{
		throw new Error('bad arg: fileObject.path');
	}

	await assertWritablePath(fileObject.path);

	var retryCount = 0;
	var backupCreated = false;
	var bkpPath = path.join(path.dirname(fileObject.path), BKP_PREFEX + path.basename(fileObject.path) + BKP_EXT);
	const oldBkpPath = path.join(path.dirname(fileObject.path), OLD_BKP_PREFEX + path.basename(fileObject.path) + BKP_EXT);
	var writeEnc = defEnc || fileObject.encoding;

	var writeFile = async function()
	{
		let fh;

		try
		{
			// O_SYNC is for sync I/O and reduce risk of file corruption
			fh = await fsProm.open(fileObject.path, O_SYNC | O_CREAT | O_WRONLY | O_TRUNC);
			await fsProm.writeFile(fh, data, writeEnc);
			await fh.sync(); // Flush to disk
		}
		finally
		{
			await fh?.close();
		}

		let stat2 = await fsProm.stat(fileObject.path);
		// Workaround for possible writing errors is to check the written
		// contents of the file and retry 3 times before showing an error
		let writtenData = await fsProm.readFile(fileObject.path, writeEnc);
		
		if (data != writtenData)
		{
			retryCount++;
			
			if (retryCount < 3)
			{
				return await writeFile();
			}
			else
			{
				throw new Error('all saving trials failed');
			}
		}
		else
		{
			//We'll keep the backup file in case the original file is corrupted. TODO When should we delete the backup file?
			if (backupCreated)
			{
				//fs.unlink(bkpPath, (err) => {}); //Ignore errors!

				//Delete old backup file with old prefix
				if (fs.existsSync(oldBkpPath))
				{
					try
					{
						await assertWritablePath(oldBkpPath);
						fs.unlink(oldBkpPath, (err) => {}); //Ignore errors
					}
					catch (e) {} //Ignore — path failed authorisation, skip cleanup.
				}
			}

			return stat2;
		}
	};
	
	async function doSaveFile(isNew)
	{
		if (enableStoreBkp && !isNew)
		{
			//Copy file to backup file (after conflict and stat is checked)
			try
			{
				// An unsafe backup is skipped like other backup failures. The
				// replacement also handles links planted after this check.
				await assertWritablePath(bkpPath);
				let fileContent = await fsProm.readFile(fileObject.path, writeEnc);
				await writeBackupFile(bkpPath, fileContent, writeEnc);
				backupCreated = true;
			}
			catch (e) 
			{
				if (__DEV__)
				{
					console.log('Backup file writing failed', e); //Ignore
				}
			}
			finally 
			{
				if (isWin && backupCreated)
				{
					try
					{
						// Add Hidden attribute:
						var child = spawn(getSystem32Path('attrib.exe'), ['+h', bkpPath]);
						child.on('error', function(err) 
						{
							console.log('hiding backup file error: ' + err);
						});
					} catch(e) {}
				}
			}
		}

		return await writeFile();
	};
	
	if (overwrite)
	{
		return await doSaveFile(true);
	}
	else
	{
		let stat = fs.existsSync(fileObject.path)?
					await fsProm.stat(fileObject.path) : null;

		if (stat && isConflict(origStat, stat))
		{
			throw new Error('conflict');
		}
		else
		{
			return await doSaveFile(stat == null);
		}
	}
};

async function writeFile(filePath, data, enc)
{
	if (!checkFileContent(data, enc))
	{
		throw new Error('Invalid file data');
	}

	await assertWritablePath(filePath);

	let fh;

	try
	{
		// O_SYNC is for sync I/O and reduce risk of file corruption
		fh = await fsProm.open(filePath, O_SYNC | O_CREAT | O_WRONLY | O_TRUNC);
		await fsProm.writeFile(fh, data, enc);
		await fh.sync(); // Flush to disk
	}
	finally
	{
		await fh?.close();
	}
};

function getDocumentsFolder()
{
	//On windows, misconfigured Documents folder cause an exception
	try
	{
		return app.getPath('documents');
	}
	catch(e) {}
	
	return '.';
};

async function checkFileExists(webContents, pathParts)
{
	let filePath = path.join(...pathParts);

	await assertReadablePath(webContents, filePath);

	return {exists: fs.existsSync(filePath), path: filePath};
};

async function showOpenDialog(defaultPath, filters, properties)
{
	let win = BrowserWindow.getFocusedWindow();

	const result = await dialog.showOpenDialog(win, {
		defaultPath: defaultPath,
		filters: filters,
		properties: properties
	});

	if (!result.canceled && Array.isArray(result.filePaths))
	{
		for (const fp of result.filePaths)
		{
			blessPath(fp);
		}
	}

	return result;
};

async function showSaveDialog(defaultPath, filters)
{
	let win = BrowserWindow.getFocusedWindow();

	const result = await dialog.showSaveDialog(win, {
		defaultPath: defaultPath,
		filters: filters
	});

	if (!result.canceled)
	{
		blessPath(result.filePath);
	}

	return result;
};

function dirname(path_p)
{
	return path.dirname(path_p);
}

async function readFile(webContents, filename, encoding)
{
	await assertReadablePath(webContents, filename);

	let data = await fsProm.readFile(filename, encoding);

	// Mermaid (.mmd/.mermaid) files are plain text that checkFileContent does
	// not recognise as a known diagram format; allow them through by extension
	// (the renderer converts them to a diagram on open).
	let isMermaid = /\.(mmd|mermaid)$/i.test(filename);

	if (checkFileContent(data, encoding) || isMermaid)
	{
		return data;
	}

	throw new Error('Invalid file data');
}

async function fileStat(webContents, file)
{
	await assertReadablePath(webContents, file);

	return await fsProm.stat(file);
}

async function isFileWritable(webContents, file)
{
	await assertReadablePath(webContents, file);

	try 
	{
		await fsProm.access(file, fs.constants.W_OK);
		return true;
	}
	catch (e)
	{
		return false;
	}
}

// Electron 44 aligned the clipboard module with the W3C Clipboard API: every
// method returns a promise and write() takes ClipboardItem instances keyed by
// MIME type instead of the old {image, html} object
function clipboardAction(method, data)
{
	if (method == 'writeText')
	{
		return clipboard.writeText(data);
	}
	else if (method == 'readText')
	{
		return clipboard.readText();
	}
	else if (method == 'writeImage')
	{
		return clipboard.write([new ClipboardItem({
			'image/png': new Blob([nativeImage.createFromDataURL(data.dataUrl).toPNG()],
				{type: 'image/png'}),
			'text/html': '<img src="' + data.dataUrl + '" width="' + data.w +
				'" height="' + data.h + '">'
		})]);
	}
}

async function deleteFile(file)
{
	await assertWritablePath(file);

	// Reading the header of the file to confirm it is a file we can delete
	let fh = await fsProm.open(file, O_RDONLY);
	let buffer = Buffer.allocUnsafe(16);
	await fh.read(buffer, 0, 16);
	await fh.close();

	if (checkFileContent(buffer))
	{
		await fsProm.unlink(file);
	}
}

function windowAction(method)
{
	let win = BrowserWindow.getFocusedWindow();

	if (win)
	{
		if (method == 'minimize')
		{
			win.minimize();
		}
		else if (method == 'maximize')
		{
			win.maximize();
		}
		else if (method == 'unmaximize')
		{
			win.unmaximize();
		}
		else if (method == 'close')
		{
			win.close();
		}
		else if (method == 'isMaximized')
		{
			return win.isMaximized();
		}
		else if (method == 'removeAllListeners')
		{
			win.removeAllListeners();
		}
	}
}

const allowedUrls = /^(?:https?|mailto|tel|callto):/i;

function openExternal(url)
{
	//Only open http(s), mailto, tel, and callto links
	if (allowedUrls.test(url))
	{
		shell.openExternal(url);
		return true;
	}

	return false;
}

const fileWatcher = new FileWatcher(fs);

// The requesting webContents is watched, not the focused window: the app is
// often not frontmost when a file is opened, and with more than one window the
// focused one is not the one that asked [jgraph/drawio-desktop#2541]
async function watchFile(webContents, filePath)
{
	await assertReadablePath(webContents, filePath);

	fileWatcher.watch(webContents, filePath, (curr, prev) =>
	{
		try
		{
			if (webContents.isDestroyed())
			{
				fileWatcher.unwatchAll(webContents);
				return;
			}

			webContents.send('fileChanged', {
				path: filePath,
				curr: curr,
				prev: prev
			});
		}
		catch (e) {} // Ignore
	});
}

function unwatchFile(webContents, filePath)
{
	fileWatcher.unwatch(webContents, filePath);
}

function getLocalFonts()
{
	return new Promise((resolve) =>
	{
		let file, args;

		if (process.platform === 'win32')
		{
			file = getSystem32Path('WindowsPowerShell\\v1.0\\powershell.exe');
			args = ['-NoProfile', '-command', 'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }'];
		}
		else
		{
			file = 'fc-list';
			args = ['--format=%{family[0]}\\n'];
		}

		execFile(file, args, {encoding: 'utf8', timeout: 30000}, (err, stdout) =>
		{
			if (err)
			{
				resolve([]);
				return;
			}

			let fonts = stdout.split('\n')
				.map(f => f.trim())
				.filter(f => f.length > 0);
			fonts = [...new Set(fonts)].sort(
				(a, b) => a.localeCompare(b));
			resolve(fonts);
		});
	});
}

// The preload of every window asks for this before the scripts of its page run,
// see company-storage.js. Answers editor windows only, null if there is
// nothing to write or show. Electron sends the reply at the first assignment of
// returnValue, so it is set once, and always, or the window hangs.
function getCompanyConfigurationReply(e, current)
{
	if (!validateSender(e.senderFrame) || !companyConfigWindows.has(e.sender))
	{
		return null;
	}

	return getCompanyReply(current, companyConfig, (msg) => log.error(msg));
}

ipcMain.on('companyConfiguration', (e, current) =>
{
	let reply = null;

	try
	{
		reply = getCompanyConfigurationReply(e, current);
	}
	catch (err)
	{
		log.error('Company configuration: ' + err.message);
	}

	e.returnValue = reply;
});

// Every editor window sends this once its app has loaded. Reads wait for the
// configuration read it starts, so that read happens before any file content
// reaches the window. The ipcMain.once listeners in the ready handler wait for
// it too, to send args-obj.
ipcMain.on('app-load-finished', (e) =>
{
	if (!validateSender(e.senderFrame)) return null;

	configPathGrants.collect(e.sender);
});

ipcMain.on("rendererReq", async (event, args) =>
{
	if (!validateSender(event.senderFrame)) return null;

	try
	{
		let ret = null;

		switch(args.action)
		{
		case 'saveFile':
			if (args.fileObject == null) throw new Error('bad arg: fileObject');
			reqStr(args.fileObject.path, 'fileObject.path');
			ret = await saveFile(args.fileObject, args.data, args.origStat, args.overwrite, args.defEnc);
			break;
		case 'writeFile':
			reqStr(args.path, 'path');
			ret = await writeFile(args.path, args.data, args.enc);
			break;
		case 'saveDraft':
			if (args.fileObject == null) throw new Error('bad arg: fileObject');
			reqStr(args.fileObject.path, 'fileObject.path');
			ret = await saveDraft(args.fileObject, args.data);
			break;
		case 'getFileDrafts':
			if (args.fileObject == null) throw new Error('bad arg: fileObject');
			reqStr(args.fileObject.path, 'fileObject.path');
			ret = await getFileDrafts(event.sender, args.fileObject);
			break;
		case 'getBkpFile':
			if (args.fileObject == null) throw new Error('bad arg: fileObject');
			reqStr(args.fileObject.path, 'fileObject.path');
			ret = await getBkpFile(event.sender, args.fileObject);
			break;
		case 'getDocumentsFolder':
			ret = await getDocumentsFolder();
			break;
		case 'checkFileExists':
			ret = await checkFileExists(event.sender, args.pathParts);
			break;
		case 'showOpenDialog':
			dialogOpen = true;
			ret = await showOpenDialog(args.defaultPath, args.filters, args.properties);
			ret = ret.filePaths;
			dialogOpen = false;
			break;
		case 'showSaveDialog':
			dialogOpen = true;
			ret = await showSaveDialog(args.defaultPath, args.filters);
			ret = ret.canceled? null : ret.filePath;
			dialogOpen = false;
			break;
		case 'isPluginsEnabled':
			// External plugins were removed; only built-in plugins remain.
			// Kept so an older bundled webapp degrades to the disabled
			// message in the Plugins dialog instead of failing
			ret = false;
			break;
		case 'dirname':
			reqStr(args.path, 'path');
			ret = await dirname(args.path);
			break;
		case 'readFile':
			reqStr(args.filename, 'filename');
			ret = await readFile(event.sender, args.filename, args.encoding);
			break;
		case 'clipboardAction':
			ret = await clipboardAction(args.method, args.data);
			break;
		case 'deleteFile':
			reqStr(args.file, 'file');
			ret = await deleteFile(args.file);
			break;
		case 'fileStat':
			reqStr(args.file, 'file');
			ret = await fileStat(event.sender, args.file);
			break;
		case 'isFileWritable':
			reqStr(args.file, 'file');
			ret = await isFileWritable(event.sender, args.file);
			break;
		case 'windowAction':
			ret = await windowAction(args.method);
			break;
		case 'openExternal':
			ret = await openExternal(args.url);
			break;
		case 'watchFile':
			reqStr(args.path, 'path');
			ret = await watchFile(event.sender, args.path);
			break;
		case 'unwatchFile':
			reqStr(args.path, 'path');
			ret = await unwatchFile(event.sender, args.path);
			break;
		case 'exit':
			app.quit();
			break;
		case 'getLocalFonts':
			ret = await getLocalFonts();
			break;
		case 'isFullscreen':
			ret = BrowserWindow.getFocusedWindow()?.isFullScreen() ?? false;
			break;
		case 'getUpdateState':
			ret = updateState;
			break;
		case 'export':
			if (args.params == null || typeof args.params !== 'object') throw new Error('bad arg: params');
			ret = await requestExport(exportDiagram, args.params);
			break;
		};

		event.reply('mainResp', {success: true, data: ret, reqId: args.reqId});
	}
	catch (e)
	{
		event.reply('mainResp', {error: true, msg: e.message, e: e, reqId: args.reqId});
	}
});
