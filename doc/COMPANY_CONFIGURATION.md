# Company Configuration

Administrators can give every user of a machine the same draw.io Desktop
configuration: shape libraries, templates, fonts, colours, page format, AI
settings and the desktop settings (spell check, backups, Google Fonts, updates).

Each value is either a **default**, which applies until the user changes it, or
**enforced**, which replaces the user's value at every start.

Nothing changes for users until you create a company configuration. See
[Compatibility](#compatibility).

## Tiers

From lowest to highest:

1. draw.io's built-in defaults
2. The user's own values: Extras > Configuration and the desktop settings in
   the menus
3. Company defaults, which apply where the user has set no value of their own
4. Company enforced values, which the user cannot change

draw.io reads the company configuration once, when it starts. Changes apply at
the next start, after the user has closed every draw.io window.

## Sources and precedence

draw.io reads these sources at start-up, lowest first. If more than one source
names a key, the highest one decides the key's value and whether it is enforced.
Keys that only a lower source names still apply.

| # | Source | Platform |
|---|--------|----------|
| 1 | `DRAWIO_CONFIG_FILE`: environment variable holding the absolute path of a JSON file | all |
| 2 | `DRAWIO_CONFIG`: environment variable holding the JSON | all |
| 3 | Machine file `/etc/draw.io/company-config.json` | Linux |
|   | Machine file `/Library/Application Support/draw.io/company-config.json` | macOS |
| 4 | User policy: `HKEY_CURRENT_USER\SOFTWARE\Policies\JGraph\draw.io` | Windows |
|   | User managed preferences: `/Library/Managed Preferences/<user>/com.jgraph.drawio.desktop.plist` | macOS |
| 5 | Machine policy: `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\JGraph\draw.io` | Windows |
|   | Machine managed preferences: `/Library/Managed Preferences/com.jgraph.drawio.desktop.plist` | macOS |

Within a policy (4 or 5), `Config` ranks above `ConfigFile`.

So `DRAWIO_CONFIG` wins over `DRAWIO_CONFIG_FILE`, and the machine file and the
policies win over both. Users can set the environment variables themselves,
which is why they rank lowest: they can add values for that user, but never
change a value that the files and policies controlled by administrators set. Use
them for scripted rollouts, containers and tests, not for values you need to
enforce.

For example, with `DRAWIO_CONFIG_FILE` naming a file with
`{"defaults": {"defaultGridSize": 20, "sidebarWidth": 300}}` and a machine file
with `{"enforced": {"defaultGridSize": 10}}`, the grid size is enforced at 10 and
the sidebar width defaults to 300.

## Format

A JSON object with the sections `defaults` and `enforced`. Each holds keys of the
[draw.io configuration](https://www.drawio.com/doc/faq/configure-diagram-editor)
(the JSON of Extras > Configuration) and the [desktop settings](#desktop-settings).
[All keys](#keys) are listed at the end.

A full example:

```json
{
  "defaults": {
    "pageFormat": {"width": 1169, "height": 827},
    "defaultGridSize": 10,
    "defaultLibraries": "general;uml;er;bpmn",
    "customPresetColors": ["004B87", "E87722", "6D6E71"],
    "customFonts": ["Arial", "Verdana"],
    "defaultCustomLibraries": [
      "S%2Fopt%2Fcompany%2Fdrawio%2Flibraries%2F2.0%2Fnetwork.xml",
      "Uhttps%3A%2F%2Fintranet.example.com%2Fdrawio%2Fbrand.xml"
    ],
    "enableSpellCheck": true
  },
  "enforced": {
    "isGoogleFontsEnabled": false,
    "enableStoreBkp": true,
    "autoUpdate": false
  }
}
```

A plain configuration object with neither section counts as `defaults` in full,
so the JSON of Extras > Configuration can be used as it is. If a key appears in
both sections, it is enforced. `null` values are ignored.

The file must be UTF-8 and at most 10 MB. A byte order mark is allowed.

### Defaults and enforced values

- **Defaults** are written into the user's configuration where they have no
  value. If you later change a default the user has not touched, the new value
  replaces the old one. A default the user has changed stays as they set it.
- **Enforced** values replace the user's value at every start. If you stop
  enforcing a key, the user's own value from before comes back.
- If you remove the company configuration, the values it wrote are removed too,
  and the user's own values stay.
- **Libraries** (`defaultCustomLibraries`) are opened for existing users as
  well, not only in new settings. A default library opens once, and stays
  closed if the user closes it. An enforced library opens again at every start.
  If you remove a library from the list, it is closed again; libraries the user
  opened themselves are left alone. So to roll out a new release of your
  libraries, replace the paths (for example `/libraries/1.0/` with
  `/libraries/2.0/`).
- Library ids are a letter followed by the URL-encoded location: `S` and a path
  for a file, `U` and a URL for a web address. In a browser console,
  `"S" + encodeURIComponent("/opt/company/drawio/libraries/2.0/network.xml")`
  gives the id of a file, and `"S" + encodeURIComponent("C:\\drawio\\network.xml")`
  gives `SC%3A%5Cdrawio%5Cnetwork.xml` on Windows.
- Local files the company configuration names (libraries, templates, fonts) can
  be read without the prompt that a user's own configuration gets.
- The values are written into each user's storage, so users can read them in
  Extras > Configuration. Keep in mind that this includes API keys such as
  `gptApiKey`.

### How managed values show in the app

- **Configuration keys** show in Extras > Configuration like the user's own
  values. In this version they are not marked as managed. A user can edit an
  enforced value there, but draw.io writes the enforced value back at the next
  start.
- **Desktop settings**: if the user clicks an enforced setting in the menus,
  draw.io shows "This setting is managed by your organization and cannot be
  changed." and keeps the value. The checkmark may show the wrong state until
  the next start. On macOS, the menu item for automatic updates is disabled when
  `autoUpdate` is enforced, and the update prompt has no "Don't Ask Again"
  button.

### Desktop settings

Values must be `true` or `false`:

| Key | Setting |
|-----|---------|
| `enableSpellCheck` | Spell check |
| `enableStoreBkp` | Backups (`.bkp` files) on save |
| `isGoogleFontsEnabled` | Google Fonts |
| `autoUpdate` | Check for updates automatically |
| `disableUpdate` | `true` turns off update checks completely, as a default or enforced; `false` does nothing |

## Rollout

### Windows: Group Policy, Intune, scripts

Windows has no machine file, because every user can create files in
`ProgramData`. Use the policy key, with one or both of these string values
(`REG_SZ`, or `REG_EXPAND_SZ` to use `%VARIABLES%`):

- `Config`: the JSON itself, on one line. Recommended: it needs no file, and
  only administrators can change the policy key.
- `ConfigFile`: the absolute path of a JSON file, with a drive letter
  (`C:\...`) or a network path (`\\server\share\...`). Put the file where
  only administrators can change it, such as a folder under `C:\Program Files`.
  A `%VARIABLE%` that is not set for the user is not expanded, nor is any in a
  `REG_SZ` value: draw.io then ignores the path (see
  [Errors and bad input](#errors-and-bad-input)).

Write any character outside ASCII in the JSON as a `\u` escape (`\u00e9` for
`é`). A value with other characters is ignored and logged, because `reg.exe`
cannot pass them on unchanged.

Use `HKEY_LOCAL_MACHINE` for every user of the machine. Use
`HKEY_CURRENT_USER` (User Configuration in Group Policy) for values per user.
A key in the machine policy wins over the same key in the user policy.

**Group Policy Preferences**: Computer Configuration > Preferences > Windows
Settings > Registry > New > Registry Item, with Action *Update*, Hive
*HKEY_LOCAL_MACHINE*, Key Path `SOFTWARE\Policies\JGraph\draw.io`, Value name
`Config`, Value type *REG_SZ* and the JSON as Value data. Tick *Remove this item
when it is no longer applied* on the Common tab, so the value goes away with
the GPO.

**Intune**: a PowerShell script (Devices > Scripts), run in the 64-bit
PowerShell host:

```powershell
$key = 'HKLM:\SOFTWARE\Policies\JGraph\draw.io'
$json = '{"defaults":{"pageFormat":{"width":1169,"height":827}},"enforced":{"isGoogleFontsEnabled":false,"autoUpdate":false}}'
if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
Set-ItemProperty -Path $key -Name Config -Value $json -Type String
```

The script writes the company configuration into the machine policy. Other
values in the key, such as `ConfigFile`, stay. Do not run `New-Item -Force` on
the key when it already exists: it deletes the key with all its values.

**Command line**, as administrator:

```bat
reg add "HKLM\SOFTWARE\Policies\JGraph\draw.io" /v ConfigFile /t REG_SZ /d "C:\Program Files\Company\drawio\company-config.json" /f
```

A `ConfigFile` on a network share works, but draw.io reads it at every start
before its window opens. A server that does not answer delays the start, and a
start that cannot read the file keeps what earlier starts wrote (see
[Errors and bad input](#errors-and-bad-input)), so changes reach a laptop only
at a start on the network. For laptops, use `Config` or a local file.

### macOS: MDM configuration profile

Use the preference domain `com.jgraph.drawio.desktop` with:

- `Config`, either a dictionary in the format above or a string holding the JSON
- `ConfigFile` (string), the absolute path of a JSON file

A device profile applies to every user of the Mac, a user profile to one user.
draw.io reads the plist with `/usr/bin/plutil`, and only if `root` owns it, as
MDM-installed profiles are. Use only strings, numbers, booleans, arrays and
dictionaries; dates and data cannot be converted to JSON.

An example profile (replace the two UUIDs with the output of `uuidgen`). In
Jamf Pro, Kandji, Mosyle and other MDMs, upload the inner dictionary as the
custom settings of the domain `com.jgraph.drawio.desktop` instead:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadDisplayName</key><string>draw.io company configuration</string>
  <key>PayloadIdentifier</key><string>com.example.drawio</string>
  <key>PayloadScope</key><string>System</string>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>00000000-0000-0000-0000-000000000001</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.jgraph.drawio.desktop</string>
      <key>PayloadIdentifier</key><string>com.example.drawio.settings</string>
      <key>PayloadUUID</key><string>00000000-0000-0000-0000-000000000002</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>Config</key>
      <dict>
        <key>defaults</key>
        <dict>
          <key>pageFormat</key>
          <dict>
            <key>width</key><integer>1169</integer>
            <key>height</key><integer>827</integer>
          </dict>
          <key>enableSpellCheck</key><true/>
        </dict>
        <key>enforced</key>
        <dict>
          <key>isGoogleFontsEnabled</key><false/>
          <key>autoUpdate</key><false/>
        </dict>
      </dict>
    </dict>
  </array>
</dict>
</plist>
```

Without MDM, install the machine file instead (see Linux, with the macOS path
and `root:wheel`).

### Linux, and macOS without MDM: machine file

draw.io uses the file only if `root` owns it and every folder above it, and no
other user can write them. Group write is allowed only for group 0 (`root` or
`wheel`). Otherwise draw.io ignores the file and writes the reason to the log.

```sh
sudo mkdir -p /etc/draw.io
sudo cp company-config.json /etc/draw.io/
sudo chown root:root /etc/draw.io /etc/draw.io/company-config.json
sudo chmod 755 /etc/draw.io
sudo chmod 644 /etc/draw.io/company-config.json
```

Configuration management tools (Ansible, Puppet, Salt) can deploy the same file
with the same owner and modes. Snap and Flatpak builds may not be able to read
`/etc/draw.io`. Use the environment variables there, with a path the sandbox can
read.

### Scripts, containers and tests: environment variables

```sh
DRAWIO_CONFIG='{"enforced":{"isGoogleFontsEnabled":false}}' drawio
DRAWIO_CONFIG_FILE=/opt/company/drawio/company-config.json drawio
```

An empty variable counts as not set. `DRAWIO_CONFIG_FILE` must be an absolute
path.

## Checking a rollout

1. Start draw.io and open Extras > Configuration: the company values are
   written into the JSON there.
2. Look for lines starting with `Company configuration:` in the log:
   - Windows: `%APPDATA%\draw.io\logs\main.log`
   - macOS: `~/Library/Logs/draw.io/main.log`
   - Linux: `~/.config/draw.io/logs/main.log`
3. On Windows, `reg query "HKLM\SOFTWARE\Policies\JGraph\draw.io"` shows what
   draw.io reads. On macOS,
   `plutil -p "/Library/Managed Preferences/com.jgraph.drawio.desktop.plist"`.

## Errors and bad input

A missing, unreadable or invalid source never stops draw.io. The source, or the
key, is skipped, the other sources still apply, and a line starting with
`Company configuration:` is written to the log:

- **A source that cannot be read**: a file that is missing or cannot be read
  (a share that does not answer), is not a file, is larger than 10 MB or is
  not valid JSON, a machine file or managed preferences ignored as below, or a
  policy that `reg.exe` cannot read. That start cannot tell a value you
  removed from one of that source, so it keeps what earlier starts wrote:
  values stay, enforced values stay enforced, no library is opened again or
  closed, and local files the company named stay readable without asking.
  Desktop settings keep the value of the last start that read every source,
  enforced or as a default: an `autoUpdate` of `false` enforced from a share
  stays enforced on a laptop away from the network. Enforced values and
  defaults of the sources above it are still written, also where you changed
  them. A source below it cannot change what earlier starts wrote: a key that
  the source that cannot be read enforced stays enforced, even if the user's
  `DRAWIO_CONFIG` names it as a default. Values you removed or stopped
  enforcing are taken out at the next start that reads every source.
- **Invalid JSON** in `DRAWIO_CONFIG` or a policy's `Config`: the source is
  skipped. It is read at every start, so the values it wrote are taken out as
  if you had removed them.
- **Unknown keys**, desktop settings that are not `true` or `false`, and a
  `defaults` or `enforced` section that is not an object: the key or section
  is skipped, the rest of the source applies. The values of configuration keys
  are passed to the editor as they are, which treats them like the user's own
  configuration.
- **Keys that cannot be set** (`settingsName`, `configurationEditor`,
  `plugins`): skipped. A company configuration contains no code: draw.io
  Desktop does not load plugins or scripts from a configuration.
- **A machine file or managed preferences not owned by `root`**, or in a folder
  others can write: ignored.
- **A missing machine file** is not logged: it means there is no company
  configuration. A missing file that `ConfigFile` or `DRAWIO_CONFIG_FILE`
  names is logged, and counts as a source that cannot be read.
- **A `ConfigFile` or `DRAWIO_CONFIG_FILE` that is not an absolute path**
  (`drawio.json`, `..\drawio.json`, and on Windows also `\Corp\drawio.json`
  or `C:drawio.json`, which depend on the current drive), or on Windows one
  that still has a `%VARIABLE%` after expansion: ignored, and counts as a
  source that cannot be read. Such a path would name a file in the folder
  draw.io was started in, which is the folder of a diagram opened by
  double-clicking it, so a file shipped next to a diagram could set the
  company configuration.
- **Registry values** that are not `REG_SZ` or `REG_EXPAND_SZ`, or have
  characters outside ASCII: ignored.
- If the user's Extras > Configuration is not valid JSON, draw.io leaves it
  alone and logs that the company values were not applied.

No window can write the company configuration files, not even the file of
`DRAWIO_CONFIG_FILE`, nor create one that is named but missing. A path that
names a folder is no configuration file: saving in that folder still works.

## Compatibility

Without a company configuration (no machine file, no policy, no managed
preferences, neither environment variable set or both empty), draw.io behaves as
before. This covers the user's settings and configuration, the command-line
options and environment variables it already read, portable installs, the
first start and upgrades from earlier releases. Nothing is written to the
user's storage.

What is new even without a company configuration:

- On Windows, draw.io runs `reg.exe query` twice at each start (the user and
  machine policy keys), hidden and read-only. This takes a few tens of
  milliseconds. If `reg.exe` cannot run (for example it is blocked by
  AppLocker), draw.io writes one line to the log and starts without the policy.
  If users may not use registry editing tools (the user policy *Prevent access
  to registry editing tools*), `reg.exe` may be unable to read the policy and
  draw.io starts without it.
- If `DRAWIO_CONFIG` or `DRAWIO_CONFIG_FILE` is already set in a user's
  environment for another program, draw.io now reads it as the user's company
  defaults.

## Limitations

- The web interface does not yet mark managed values (see
  [How managed values show in the app](#how-managed-values-show-in-the-app)).
- Values are written into the user's own storage (`.configuration` in the app's
  local storage, with a record in `.configuration-company`).
- `urlParams.json` (install folder or user data) is separate from this
  configuration: it sets editor URL parameters, not configuration keys.

## Keys

Desktop settings: `enableSpellCheck`, `enableStoreBkp`, `isGoogleFontsEnabled`,
`autoUpdate`, `disableUpdate` (see [Desktop settings](#desktop-settings)).

Configuration keys, described in the
[draw.io configuration documentation](https://www.drawio.com/doc/faq/configure-diagram-editor):

<!-- keys:begin -->
- **A**: `aboutDialog`, `adaptiveGrid`, `aiActions`, `aiConfigs`, `aiGlobals`, `aiModels`, `animationDialog`, `appendCustomLibraries`, `authDialog`, `autoCropViewer`, `automaticDefaultStyle`, `automaticDefaultStyleColors`, `autosaveDelay`
- **B**: `backgroundDialog`, `browserTranslate`
- **C**: `canvasAccent`, `claude`, `claudeApiKey`, `colorDialog`, `colorNames`, `compact`, `compressStyles`, `compressXml`, `configDialog`, `connectionPointsDialog`, `copyOnConnect`, `cropDialog`, `css`, `csvDialog`, `customColorSchemes`, `customCss`, `customFonts`, `customPresetColors`, `customTemplates`
- **D**: `darkColor`, `darkColorVar`, `dataSourcesDialog`, `debug`, `defaultAdaptiveColors`, `defaultColors`, `defaultColorSchemes`, `defaultConnectable`, `defaultConnectionArrowsEnabled`, `defaultCustomLibraries`, `defaultDarkGridColor`, `defaultDarkPageBackgroundColor`, `defaultEdgeLength`, `defaultEdgeStyle`, `defaultFileType`, `defaultFoldingEnabled`, `defaultFonts`, `defaultGridColor`, `defaultGridEnabled`, `defaultGridSize`, `defaultLanguages`, `defaultLibraries`, `defaultPageBackgroundColor`, `defaultPageVisible`, `defaultTextStyle`, `defaultTransparentGroups`, `defaultVertexStyle`, `desktopAutoSync`, `disableVersioning`, `draftDialog`
- **E**: `editDataDialog`, `editDiagramDialog`, `editShapeDialog`, `editStyleDialog`, `embedDialog`, `embedSvgFonts`, `emptyDiagramXml`, `emptyLibraryXml`, `enableAi`, `enableAiClipboard`, `enableAnimations`, `enableChatGpt`, `enableCssDarkMode`, `enableCustomGitLabUrl`, `enableCustomLibraries`, `enableDistanceGuides`, `enabledLibraries`, `enabledTemplateSections`, `enableExportUrl`, `enableFormatHints`, `enableInlineToolbar`, `enableLastExport`, `enableLayoutPicker`, `enableLightDarkColors`, `enableLocalFonts`, `enableModernLightbox`, `enableNativeClipboard`, `enableOmnibox`, `enablePositionGuides`, `enableShapeInlineToolbar`, `enableShareMenu`, `enableSizeGuides`, `enableTidy`, `enableWindowDocking`, `expandLibraries`, `expandPatternsForPrint`, `experimentalHtmlInCanvasExport`, `exportDialog`
- **F**: `fastRendering`, `fitDiagramOnLoad`, `fitDiagramOnPage`, `foldingIconSize`, `fontCss`, `fontDialog`, `forceExplore`, `forceSimpleViewer`, `foreignObjectImages`, `fromTextDialog`, `fusionCallouts`, `fusionPhoneLayout`
- **G**: `gemini`, `geminiApiKey`, `generatePanel`, `generateSVGs`, `geometryDialog`, `globalVars`, `gpt`, `gptApiKey`, `gptUrl`, `gridSteps`, `gridType`
- **H**: `hideMenuItems`, `hideMenus`, `hiResPreview`, `homeDialog`
- **I**: `imageDialog`, `includeDiagram`, `inlineExtIcons`, `inplaceEdits`, `insertAnimations`, `interactiveRubberband`, `intersectionSelect`
- **K**: `keyboardShortcuts`
- **L**: `languageDialog`, `layersPanel`, `layoutDialogs`, `layoutSettingsDialog`, `libraries`, `librariesButton`, `libraryDialog`, `lightColor`, `lightColorVar`, `linkDialog`, `lockdown`
- **M**: `markupDialog`, `mathOutputSize`, `maxImageBytes`, `maxImageSize`, `mermaid`, `mermaidDialog`, `messageDialogs`, `moreShapesDialog`, `multiSelectionHandles`
- **N**: `namedThemes`, `newDialog`, `noAutoFocus`, `noResizers`
- **O**: `oneDriveInlinePicker`, `openDialog`, `optimizeHtmlLabels`, `outlineDialog`, `override`
- **P**: `pageFormat`, `pageOverview`, `pageSetupDialog`, `panelResize`, `passiveScroll`, `passThroughKeys`, `pasteAtMousePointer`, `penDrawing`, `plantUmlDialog`, `pluginsDialog`, `polygonDialog`, `preserveViewState`, `presetColors`, `printPreview`, `propertiesDialog`, `publishLinkDialog`
- **R**: `removeImageMetadata`, `renameDialog`, `replaceSvgDataUris`, `resources`, `restoreVisibleWindows`, `restrictExport`, `revisionDialog`, `rulerDarkFontColor`, `rulerFontColor`, `rulerFontSize`
- **S**: `saveDialog`, `selectParentLayer`, `settingsDialog`, `shadowBlur`, `shadowColor`, `shadowOffsetX`, `shadowOffsetY`, `shadowOpacity`, `shapePicker`, `shapePickerSearch`, `shareCursorPosition`, `shiftArrowSelect`, `shortcutsDialog`, `shortMenus`, `showCommentIcons`, `showConnectHandle`, `showLinkIcons`, `showNoteIcons`, `showRemoteCursors`, `showSplashOnStart`, `showTooltipIcons`, `sidebarTitles`, `sidebarTitleSize`, `sidebarWidth`, `simpleLabels`, `simpleViewer`, `smallHelpers`, `sourceDialog`, `springMove`, `sqlDialog`, `startScreen`, `stopEditingOnEnter`, `storagePickers`, `styleRulesDialog`, `styles`, `suppressNewWindows`, `swimlaneSelectionEnabled`, `systemColors`
- **T**: `tagsPanel`, `templateFile`, `textareaDialogs`, `textOutlinePanel`, `textOutlineWindow`, `thumbHeight`, `thumbWidth`, `tooltipFontSize`, `tooltipMaxWidth`, `touchSupport`, `translateDiagrams`
- **U**: `ui`, `undoToast`, `updateDefaultStyle`, `usedShapes`, `usedShapesMax`, `useInternalClipboard`
- **V**: `version`, `viewerCanExceedPageWidth`, `viewerTimeout`
- **Z**: `zoomFactor`, `zoomWheel`
<!-- keys:end -->
