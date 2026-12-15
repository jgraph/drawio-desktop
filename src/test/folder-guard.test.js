import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { isInsideFolder, isInsideFolders, appFolderError, getAppBaseDir } from '../main/folder-guard.js';

describe('isInsideFolder', () =>
{
	const win = path.win32;

	test('Windows paths in other capitals are inside the folder', () =>
	{
		const folder = 'C:\\temp\\gamesy\\DrawIo\\';
		assert.equal(isInsideFolder('C:\\temp\\gamesy\\DrawIo\\x.drawio', folder, true, win), true);
		assert.equal(isInsideFolder('c:\\TEMP\\gamesy\\drawio\\resources\\app.asar', folder, true, win), true);
		assert.equal(isInsideFolder('c:\\temp\\gamesy\\drawio', folder, true, win), true);
		// What the check did before: other capitals slipped past
		assert.equal(isInsideFolder('c:\\temp\\gamesy\\drawio\\x.drawio', folder, false, win), false);
	});

	test('a folder whose name starts with the same letters is not inside', () =>
	{
		assert.equal(isInsideFolder('C:\\temp\\gamesy\\DrawIo2\\x.drawio', 'C:\\temp\\gamesy\\DrawIo\\', true, win), false);
		assert.equal(isInsideFolder('C:\\temp\\gamesy\\DrawIoPortable\\x.drawio', 'C:\\temp\\gamesy\\DrawIo', true, win), false);
		assert.equal(isInsideFolder('/opt/drawio2/x.drawio', '/opt/drawio/', false, path.posix), false);
	});

	test('UNC paths, drive roots and forward slashes', () =>
	{
		assert.equal(isInsideFolder('\\\\server\\share\\DrawIo\\version.dll', '\\\\SERVER\\Share\\drawio\\', true, win), true);
		assert.equal(isInsideFolder('d:\\x.drawio', 'D:\\', true, win), true);
		assert.equal(isInsideFolder('C:/temp/gamesy/DrawIo/x.drawio', 'C:\\temp\\gamesy\\DrawIo\\', true, win), true);
	});

	test('other platforms compare with case', () =>
	{
		assert.equal(isInsideFolder('/opt/drawio/resources/app.asar', '/opt/drawio/', false, path.posix), true);
		assert.equal(isInsideFolder('/opt/DRAWIO/x.drawio', '/opt/drawio/', false, path.posix), false);
	});

	test('anything but two paths is not inside', () =>
	{
		assert.equal(isInsideFolder(null, '/opt/drawio', false, path.posix), false);
		assert.equal(isInsideFolder('/opt/drawio/x', '', false, path.posix), false);
		assert.equal(isInsideFolder('/opt/drawio/x', null, false, path.posix), false);
	});

	test('isInsideFolders checks each form of the folder', () =>
	{
		const forms = ['Z:\\DrawIo\\', '\\\\server\\share\\DrawIo'];
		assert.equal(isInsideFolders('\\\\server\\share\\drawio\\x.drawio', forms, true, win), true);
		assert.equal(isInsideFolders('z:\\drawio\\x.drawio', forms, true, win), true);
		assert.equal(isInsideFolders('C:\\Users\\x.drawio', forms, true, win), false);
		assert.equal(isInsideFolders('C:\\Users\\x.drawio', [], true, win), false);
	});
});

describe('appFolderError', () =>
{
	test('names the folder without its trailing separator and says what to do', () =>
	{
		assert.equal(appFolderError('C:\\temp\\gamesy\\DrawIo\\', path.win32).message,
			'draw.io can\'t open or save files inside its own program folder (C:\\temp\\gamesy\\DrawIo). Please choose another folder.');
		assert.equal(appFolderError('/opt/drawio/', path.posix).message,
			'draw.io can\'t open or save files inside its own program folder (/opt/drawio). Please choose another folder.');
	});
});

describe('getAppBaseDir', () =>
{
	test('macOS refuses the whole .app bundle, not only app.asar', () =>
	{
		const dir = getAppBaseDir('/Applications/draw.io.app/Contents/Resources/app.asar/src/main', 'darwin', path.posix);
		assert.equal(dir, '/Applications/draw.io.app');

		for (const file of ['Contents/MacOS/urlParams.json', 'Contents/MacOS/draw.io', 'Contents/Info.plist',
			'Contents/Frameworks/Electron Framework.framework/Electron Framework', 'Contents/Resources/app-update.yml',
			'Contents/Resources/app.asar'])
		{
			assert.equal(isInsideFolder('/Applications/draw.io.app/' + file, dir, false, path.posix), true, file);
		}

		assert.equal(isInsideFolder('/Applications/x.drawio', dir, false, path.posix), false);
		assert.equal(isInsideFolder('/Applications/draw.io.app2/x.drawio', dir, false, path.posix), false);
	});

	test('the folder of urlParams.json next to the exe is inside on every platform', () =>
	{
		const cases = [
			['darwin', path.posix, '/Applications/draw.io.app/Contents/Resources/app.asar/src/main',
				'/Applications/draw.io.app/Contents/MacOS/draw.io'],
			['win32', path.win32, 'C:\\Program Files\\draw.io\\resources\\app.asar\\src\\main',
				'C:\\Program Files\\draw.io\\draw.io.exe'],
			['linux', path.posix, '/opt/drawio/resources/app.asar/src/main', '/opt/drawio/drawio']];

		for (const [platform, pathImpl, dirname, execPath] of cases)
		{
			const urlParams = pathImpl.join(pathImpl.dirname(execPath), 'urlParams.json');
			assert.equal(isInsideFolder(urlParams, getAppBaseDir(dirname, platform, pathImpl),
				platform == 'win32', pathImpl), true, platform);
		}
	});

	test('Windows and Linux keep the folder of the exe', () =>
	{
		assert.equal(getAppBaseDir('C:\\Program Files\\draw.io\\resources\\app.asar\\src\\main', 'win32', path.win32),
			'C:\\Program Files\\draw.io');
		assert.equal(getAppBaseDir('D:\\Portable\\DrawIo\\resources\\app.asar\\src\\main', 'win32', path.win32),
			'D:\\Portable\\DrawIo');
		assert.equal(getAppBaseDir('/opt/drawio/resources/app.asar/src/main', 'linux', path.posix), '/opt/drawio');
		assert.equal(getAppBaseDir('/tmp/.mount_drawioXyZ/resources/app.asar/src/main', 'linux', path.posix),
			'/tmp/.mount_drawioXyZ');
	});

	test('a resources folder in other capitals is only the bundle on macOS', () =>
	{
		// What macOS got before: Contents/Resources missed the test for
		// resources and went up two folders, to app.asar
		assert.equal(getAppBaseDir('/opt/x/Contents/Resources/app.asar/src/main', 'linux', path.posix),
			'/opt/x/Contents/Resources/app.asar');
		assert.equal(getAppBaseDir('/opt/drawio/resources/app.asar/src/main', 'darwin', path.posix), '/opt/drawio');
	});

	test('not packaged, the project folder', () =>
	{
		assert.equal(getAppBaseDir('/Users/me/drawio-desktop/src/main', 'darwin', path.posix), '/Users/me/drawio-desktop');
		assert.equal(getAppBaseDir('/home/me/drawio-desktop/src/main', 'linux', path.posix), '/home/me/drawio-desktop');
		assert.equal(getAppBaseDir('C:\\dev\\drawio-desktop\\src\\main', 'win32', path.win32), 'C:\\dev\\drawio-desktop');
	});
});
