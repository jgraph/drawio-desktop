import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { isInsideFolder, isInsideFolders, appFolderError } from '../main/folder-guard.js';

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
