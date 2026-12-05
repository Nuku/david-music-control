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
		storyPace: '2', deathCheckIn: 'surprise', feedback: 'private', horrorBoundary: 'offscreen',
		pcFlirtingBoundary: 'okay', pcRomanceBoundary: 'omit', npcFlirtingBoundary: 'discuss' };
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
	assert.equal(preferences.pcFlirtingBoundary, 'okay');
	assert.equal(preferences.pcRomanceBoundary, 'omit');
	assert.equal(preferences.npcFlirtingBoundary, 'discuss');
	assert.equal(preferences.npcRomanceBoundary, null);

	const stringifyPreferences = vm.runInContext('stringifyPreferences', context);
	const json = stringifyPreferences(preferences);
	const data = JSON.parse(json);
	const parsePreferences = vm.runInContext('parsePreferences', context);
	assert.equal(data.version, 3);
	assert.deepEqual({ ...parsePreferences(json) }, { ...preferences });
	assert.throws(() => parsePreferences(JSON.stringify({ ...data, version: 4 })), /Invalid/);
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

	const previousPreferences = { ...preferences, romanceBoundary: 'offscreen' };
	for (const key of ['pcFlirtingBoundary', 'pcRomanceBoundary', 'npcFlirtingBoundary', 'npcRomanceBoundary']) {
		delete previousPreferences[key];
	}
	const previous = parsePreferences(JSON.stringify({ ...data, version: 2, preferences: previousPreferences }));
	assert.equal(previous.pcRomanceBoundary, 'offscreen');
	assert.equal(previous.npcRomanceBoundary, 'offscreen');
	assert.equal(Object.hasOwn(previous, 'pcFlirtingBoundary'), false);
	assert.equal(Object.hasOwn(previous, 'npcFlirtingBoundary'), false);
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
	const direction = tabs.find(({ id }) => id === 'story').fields.find(({ key }) => key === 'campaignDirection');
	assert.equal(direction.options[2], '2 — Mostly guided, with room to choose');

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
		['online', { combatDifficulty: 5, campaignDirection: 2, storyPace: 5, horrorBoundary: 'discuss', pcRomanceBoundary: null, romanceBoundary: 'omit' }],
		['offline', { combatDifficulty: 2, storyPace: 1, horrorBoundary: 'offscreen', romanceBoundary: 'discuss' }],
		['blank', { combatDifficulty: null, storyPace: 2, horrorBoundary: 'discuss', characterDeath: 8 }],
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
	assert.equal(combat.averageMeaning, null);
	assert.equal(combat.median, (3.5).toLocaleString());
	assert.equal(combat.medianMeaning, null);
	assert.deepEqual(Array.from(combat.answers, ({ name, answer }) => [name, answer]), [
		['Avery', '2 — Mild challenge'], ['Zuri', '5 — Very challenging encounters'],
	]);
	const direction = tabs.find(({ id }) => id === 'story').fields.find(({ key }) => key === 'campaignDirection');
	assert.equal(direction.average, '2');
	assert.equal(direction.averageMeaning, 'Mostly guided, with room to choose');
	assert.equal(direction.median, '2');
	assert.equal(direction.scaleGuide, '1 — Guided by clear story hooks · 5 — Player-led sandbox');
	assert.equal(direction.breakdown[0].label, '2 — Mostly guided, with room to choose');
	const pace = tabs.find(({ id }) => id === 'story').fields.find(({ key }) => key === 'storyPace');
	assert.equal(pace.average, (2.67).toLocaleString());
	assert.equal(pace.median, '2');
	assert.equal(pace.medianMeaning, 'Unhurried');
	const horror = tabs.find(({ id }) => id === 'boundaries').fields[0];
	assert.equal(horror.average, null);
	assert.equal(horror.median, null);
	assert.deepEqual(Array.from(horror.breakdown, ({ label, count }) => [label, count]), [
		['Check with me first', 2], ['Fade to black', 1],
	]);
	const death = tabs.find(({ id }) => id === 'character-death').fields[0];
	assert.equal(death.count, 0);
	assert.equal(death.average, null);
	assert.equal(death.median, null);
	const boundaries = tabs.find(({ id }) => id === 'boundaries').fields;
	const pcRomance = boundaries.find(({ key }) => key === 'pcRomanceBoundary');
	const npcRomance = boundaries.find(({ key }) => key === 'npcRomanceBoundary');
	assert.deepEqual(Array.from(pcRomance.answers, ({ name }) => name), ['Avery']);
	assert.deepEqual(Array.from(npcRomance.answers, ({ name }) => name), ['Avery', 'Zuri']);
	assert.equal(boundaries.find(({ key }) => key === 'pcFlirtingBoundary').count, 0);

	context.game.user.isGM = false;
	assert.equal((await app.getData()).tabs.length, 0);
	assert.equal(reads, 1);
});
