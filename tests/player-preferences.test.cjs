const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../module/player-preferences.js'), 'utf8')
	.replace(/^import .*;\r?\n/m, '');
const legacyApps = { api: { Application: class {} } };

test('the world toggle exposes the preferences button to both players and GMs', () => {
	let enabled = false;
	let registerControls;
	const opened = [];
	const context = vm.createContext({
		getSetting: () => enabled,
		game: { user: { isGM: false } },
		foundry: { appv1: { api: { Application: class { render() { opened.push('overview'); } } } } },
		FormApplication: class { render() { opened.push('form'); } },
		Hooks: { on: (name, callback) => {
			if (name === 'getSceneControlButtons') registerControls = callback;
		} },
	});
	vm.runInContext(source, context);

	const disabledControls = { tokens: { tools: {} } };
	registerControls(disabledControls);
	assert.deepEqual(disabledControls.tokens.tools, {});

	enabled = true;
	for (const isGM of [false, true]) {
		context.game.user.isGM = isGM;
		const controls = { tokens: { tools: {} } };
		registerControls(controls);
		const button = controls.tokens.tools['pf2-director-player-preferences'];
		assert.equal(button.button, true);
		button.onChange();
	}
	assert.deepEqual(opened, ['form', 'overview']);
});

test('ratings and boundary choices round-trip across worlds and malformed exports are rejected', async () => {
	let saved;
	const context = vm.createContext({
		foundry: { appv1: legacyApps },
		FormApplication: class {},
		Hooks: { on() {} },
		ui: { notifications: { info() {} } },
		setSetting: async (key, ratings) => { saved = [key, ratings]; },
	});
	vm.runInContext(source, context);
	const app = vm.runInContext('new PlayerPreferences()', context);
	const input = { combatDifficulty: '4', roleplay: '2', combat: '3', exploration: '', characterDeath: '5',
		storyPace: '2', deathCheckIn: 'surprise', feedback: 'private', horrorBoundary: 'offscreen' };
	await app._updateObject(null, input);
	const [key, preferences] = saved;
	assert.equal(key, 'playerPreferences');
	assert.equal(preferences.combatDifficulty, 4);
	assert.equal(preferences.characterDeath, 5);
	assert.equal(preferences.exploration, null);
	assert.equal(preferences.storyPace, 2);
	assert.equal(preferences.deathCheckIn, 'surprise');
	assert.equal(preferences.feedback, 'private');
	assert.equal(preferences.horrorBoundary, 'offscreen');
	assert.equal(preferences.romanceBoundary, null);

	const stringifyPreferences = vm.runInContext('stringifyPreferences', context);
	const json = stringifyPreferences(preferences);
	const data = JSON.parse(json);
	const parsePreferences = vm.runInContext('parsePreferences', context);
	assert.equal(data.version, 2);
	assert.deepEqual({ ...parsePreferences(json) }, { ...preferences });
	assert.throws(() => parsePreferences(JSON.stringify({ ...data, version: 3 })), /Invalid/);
	assert.throws(() => parsePreferences(JSON.stringify({
		...data,
		preferences: { ...preferences, characterDeath: 6 },
	})), /Invalid/);
	assert.throws(() => parsePreferences(JSON.stringify({
		...data,
		preferences: { ...preferences, horrorBoundary: 'toString' },
	})), /Invalid/);
	assert.throws(() => parsePreferences(JSON.stringify({
		...data,
		preferences: { ...preferences, storyPace: undefined },
	})), /Invalid/);
});

test('legacy ratings remain readable and legacy imports only supply the original fields', () => {
	const ratings = { combatDifficulty: 4, roleplay: 2, combat: 3, exploration: null, characterDeath: 5 };
	const context = vm.createContext({
		foundry: { appv1: legacyApps },
		FormApplication: class {},
		Hooks: { on() {} },
		getSetting: () => ratings,
	});
	vm.runInContext(source, context);
	const { tabs } = vm.runInContext('new PlayerPreferences().getData()', context);
	assert.equal(tabs.length, 6);
	assert.equal(tabs[0].fields[0].value, 4);
	assert.equal(tabs.find(({ id }) => id === 'story').fields[0].value, '');

	const parsePreferences = vm.runInContext('parsePreferences', context);
	const legacy = { format: 'pf2-director-player-preferences', version: 1, ratings };
	assert.deepEqual({ ...parsePreferences(JSON.stringify(legacy)) }, ratings);
	assert.throws(() => parsePreferences(JSON.stringify({
		...legacy,
		ratings: { ...ratings, exploration: undefined },
	})), /Invalid/);
});

test('the GM overview counts only answered questions and includes offline players by name', async () => {
	const users = new Map([
		['online', { name: 'Zuri', active: true }],
		['offline', { name: 'Avery', active: false }],
		['blank', { name: 'Morgan', active: true }],
		['gm', { name: 'GM', isGM: true }],
	]);
	const records = [
		['online', { combatDifficulty: 5, horrorBoundary: 'discuss' }],
		['offline', { combatDifficulty: 2, horrorBoundary: 'offscreen' }],
		['blank', { combatDifficulty: null, horrorBoundary: 'discuss', characterDeath: 8 }],
		['gm', { combatDifficulty: 1, horrorBoundary: 'omit' }],
		['removed', { combatDifficulty: 1 }],
	];
	let reads = 0;
	const Setting = {
		documentName: 'Setting',
		database: {
			async get(documentClass, operation) {
				assert.equal(documentClass, Setting);
				assert.equal(operation.query.key, 'pf2-david-music-control.playerPreferences');
				reads++;
				return records.map(([user, value]) => ({ toObject: () => ({ user, value: JSON.stringify(value) }) }));
			},
		},
	};
	const context = vm.createContext({
		MODULE_ID: 'pf2-david-music-control',
		FormApplication: class {},
		Hooks: { on() {} },
		game: { user: { isGM: true }, users },
		foundry: { appv1: legacyApps, documents: { Setting } },
	});
	vm.runInContext(source, context);
	const app = vm.runInContext('new PlayerPreferencesOverview()', context);
	const { tabs } = await app.getData();
	const combat = tabs.find(({ id }) => id === 'difficulty').fields[0];
	assert.equal(combat.count, 2);
	assert.equal(combat.average, (3.5).toLocaleString());
	assert.deepEqual(Array.from(combat.answers, ({ name, answer }) => [name, answer]), [
		['Avery', '2'], ['Zuri', '5'],
	]);
	const horror = tabs.find(({ id }) => id === 'boundaries').fields[0];
	assert.equal(horror.average, null);
	assert.deepEqual(Array.from(horror.breakdown, ({ label, count }) => [label, count]), [
		['Check with me first', 2], ['Fade to black', 1],
	]);
	const death = tabs.find(({ id }) => id === 'character-death').fields[0];
	assert.equal(death.count, 0);
	assert.equal(death.average, null);

	context.game.user.isGM = false;
	assert.equal((await app.getData()).tabs.length, 0);
	assert.equal(reads, 1);
});
