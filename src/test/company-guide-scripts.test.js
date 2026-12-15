// Runs the Intune script of doc/COMPANY_CONFIGURATION.md against a model of
// PowerShell's registry provider, so that it is checked on any computer.
//
// The model follows RegistryProvider.NewItem in PowerShell
// (src/System.Management.Automation/namespaces/RegistryProvider.cs):
// New-Item -Force on a key that already exists removes that key with all its
// values and creates it again, and -Force also creates missing parent keys.
// A statement the model does not know fails the test, so a changed script is
// never passed without being checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import url from 'url';

const guide = fs.readFileSync(path.join(path.dirname(url.fileURLToPath(import.meta.url)),
	'..', '..', 'doc', 'COMPANY_CONFIGURATION.md'), 'utf8');
const KEY = 'HKLM:\\SOFTWARE\\Policies\\JGraph\\draw.io';

function getIntuneScript()
{
	const section = guide.split(/^\*\*Intune\*\*/m)[1];
	assert.ok(section, 'the guide has an **Intune** paragraph');
	const block = section.split(/^\*\*/m)[0].match(/```powershell\n([\s\S]*?)```/);
	assert.ok(block, 'the Intune paragraph has a PowerShell block');

	return block[1];
}

class Registry
{
	constructor()
	{
		this.keys = new Map();
	}

	id(key)
	{
		return key.toLowerCase();
	}

	exists(key)
	{
		return this.keys.has(this.id(key));
	}

	parent(key)
	{
		return key.substring(0, key.lastIndexOf('\\'));
	}

	newItem(key, force)
	{
		if (this.exists(key))
		{
			if (!force)
			{
				throw new Error('New-Item: ' + key + ' already exists');
			}

			this.removeItem(key);
		}

		const missing = [];
		let parent = this.parent(key);

		while (parent.includes('\\') && !this.exists(parent))
		{
			missing.unshift(parent);
			parent = this.parent(parent);
		}

		if (missing.length > 0 && !force)
		{
			throw new Error('New-Item: ' + missing[0] + ' does not exist');
		}

		for (const name of missing)
		{
			this.keys.set(this.id(name), new Map());
		}

		this.keys.set(this.id(key), new Map());
	}

	removeItem(key)
	{
		const id = this.id(key);

		for (const name of this.keys.keys())
		{
			if (name.startsWith(id + '\\'))
			{
				throw new Error('Remove-Item: ' + key + ' has subkeys');
			}
		}

		this.keys.delete(id);
	}

	setValue(key, name, value)
	{
		const values = this.keys.get(this.id(key));

		if (values == null)
		{
			throw new Error('Set-ItemProperty: ' + key + ' does not exist');
		}

		values.set(name, value);
	}

	values(key)
	{
		return Object.fromEntries(this.keys.get(this.id(key)) ?? []);
	}
}

function run(script, registry)
{
	const vars = {};
	const value = (expr) =>
	{
		expr = expr.trim();
		let m;

		if ((m = /^\$(\w+)$/.exec(expr)) != null)
		{
			assert.ok(m[1] in vars, '$' + m[1] + ' is set before it is used');

			return vars[m[1]];
		}
		else if ((m = /^'((?:[^']|'')*)'$/.exec(expr)) != null)
		{
			return m[1].replace(/''/g, '\'');
		}

		throw new Error('unknown expression: ' + expr);
	};
	const statement = (line) =>
	{
		line = line.trim();
		let m;

		if (line === '' || line.startsWith('#'))
		{
			return;
		}
		else if ((m = /^\$(\w+)\s*=\s*(.+)$/.exec(line)) != null)
		{
			vars[m[1]] = value(m[2]);
		}
		else if ((m = /^if \(-not \(Test-Path (\S+)\)\) \{(.*)\}$/.exec(line)) != null)
		{
			if (!registry.exists(value(m[1])))
			{
				statement(m[2]);
			}
		}
		else if ((m = /^New-Item -Path (\S+)( -Force)?( \| Out-Null)?$/.exec(line)) != null)
		{
			registry.newItem(value(m[1]), m[2] != null);
		}
		else if ((m = /^Set-ItemProperty -Path (\S+) -Name (\w+) -Value (\S+) -Type String$/.exec(line)) != null)
		{
			registry.setValue(value(m[1]), m[2], value(m[3]));
		}
		else
		{
			throw new Error('unknown statement: ' + line);
		}
	};

	for (const line of script.split('\n'))
	{
		statement(line);
	}
}

function newRegistry()
{
	const registry = new Registry();
	registry.keys.set(registry.id('HKLM:\\SOFTWARE\\Policies'), new Map());

	return registry;
}

test('the Intune script creates the policy key and writes Config on a new computer', () =>
{
	const registry = newRegistry();
	run(getIntuneScript(), registry);
	const config = JSON.parse(registry.values(KEY).Config);

	assert.ok(config.defaults != null && config.enforced != null, 'Config has defaults and enforced');
});

// The guide's own reg add recipe sets ConfigFile in the same key
test('the Intune script keeps ConfigFile and other values that the policy key already has', () =>
{
	const registry = newRegistry();
	const file = 'C:\\Program Files\\Company\\drawio\\company-config.json';
	registry.newItem(KEY, true);
	registry.setValue(KEY, 'ConfigFile', file);
	run(getIntuneScript(), registry);
	const values = registry.values(KEY);

	assert.equal(values.ConfigFile, file, 'ConfigFile is still set after the script');
	assert.ok(values.Config != null, 'Config is set');
});
