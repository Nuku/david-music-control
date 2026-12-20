const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const MODULE_ID = 'pf2-david-music-control';
const SOUNDER_ID = 'sounder';

function loadMusicHarness({
	settings = {},
	sounderActive = false,
	sounderSettings = {},
	sounderApi = null,
	playlists = [],
} = {}) {
	const hooks = new Map();
	const Hooks = {
		on(event, fn) {
			if (!hooks.has(event)) hooks.set(event, []);
			hooks.get(event).push(fn);
		},
		once(event, fn) {
			if (!hooks.has(event)) hooks.set(event, []);
			hooks.get(event).push(fn);
		},
		async callAll(event, ...args) {
			for (const fn of hooks.get(event) ?? []) {
				await fn(...args);
			}
		},
	};

	const playlistMap = new Map(playlists.map((p) => [p.id, p]));
	const playlistsCollection = {
		contents: playlists,
		get(id) {
			return playlistMap.get(id);
		},
		get playing() {
			return playlists.filter((p) => p.playing);
		},
		[Symbol.iterator]() {
			return playlists[Symbol.iterator]();
		},
	};

	const modulesMap = new Map([
		[MODULE_ID, { id: MODULE_ID, active: true, api: {} }],
	]);
	if (sounderActive !== null) {
		modulesMap.set(SOUNDER_ID, {
			id: SOUNDER_ID,
			active: Boolean(sounderActive),
			api: sounderApi,
		});
	}

	const worldSettings = {
		pauseAmbience: true,
		pauseTrack: false,
		defaultPlaylist: '',
		combatComingMusic: '',
		traitRules: [],
		fireworksOnVictory: false,
		victoryMusicGeneric: '',
		victoryMusicTrivial: '',
		victoryMusicBoss: '',
		...settings,
	};

	const game = {
		user: { isGM: true },
		combat: null,
		modules: modulesMap,
		playlists: playlistsCollection,
		socket: { emit() {}, on() {} },
		settings: {
			get(moduleId, key) {
				if (moduleId === MODULE_ID) return worldSettings[key];
				if (moduleId === SOUNDER_ID) {
					if (!(key in sounderSettings)) throw new Error(`Unknown setting ${moduleId}.${key}`);
					return sounderSettings[key];
				}
				return undefined;
			},
		},
	};

	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		window: { setTimeout, clearTimeout, setInterval, clearInterval },
		CONST: { TOKEN_DISPOSITIONS: { FRIENDLY: 1, NEUTRAL: 0, HOSTILE: -1 } },
		Hooks,
		game,
		ui: { notifications: { error() {}, info() {}, warn() {} } },
		foundry: {
			applications: {
				api: {
					ApplicationV2: class {},
					HandlebarsApplicationMixin: (Base) => Base,
				},
			},
			utils: {
				isEmpty: () => true,
				getDocumentClass: () => ({}),
			},
		},
		CONFIG: { Actor: { trackableAttributes: {} } },
	};

	let musicSource = fs.readFileSync(path.join(root, 'module/music-manager.js'), 'utf8')
		.replace(/import\s+\{[^}]*\}\s+from\s+'\.\/settings\.js';/, '')
		.replace(/import\s+\{[^}]*\}\s+from\s+'\.\/token\.js';/, '')
		.replace(/\bexport\s+async\s+function\b/g, 'async function')
		.replace(/\bexport\s+function\b/g, 'function');

	let tokenSource = fs.readFileSync(path.join(root, 'module/token.js'), 'utf8')
		.replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\/music-manager\.js';/, '')
		.replace(/import\s+\{[^}]*\}\s+from\s+'\.\/settings\.js';/, '')
		.replace(/\bexport\s+function\b/g, 'function');

	const combined = `
		const MODULE_ID = '${MODULE_ID}';
		function getSetting(key) { return game.settings.get(MODULE_ID, key); }
		${musicSource}
		${tokenSource}
		globalThis.__exports = {
			isSounderHandlingCombat,
			updateTurnMusic,
			playCombatMusic,
			resumePlaylists,
			resolveEncounterMusic,
			resourceTracker,
			getTokenMusic,
			stringifyMusic,
		};
	`;

	vm.runInNewContext(combined, sandbox, { filename: 'sounder-compat-harness.js' });
	return {
		...sandbox.__exports,
		Hooks,
		game,
		sounderSettings,
		modulesMap,
	};
}

function createSound(playlist, id, { playing = false, pausedTime = null, channel = undefined, currentTime = 12 } = {}) {
	const sound = {
		id,
		documentName: 'PlaylistSound',
		parent: playlist,
		channel,
		playing,
		pausedTime,
		sound: { currentTime },
		async update(changes) {
			if ('playing' in changes) this.playing = changes.playing;
			if ('pausedTime' in changes) this.pausedTime = changes.pausedTime;
			return this;
		},
	};
	return sound;
}

function createPlaylist(id, { combat = false, channel = 'music', soundIds = ['t1'] } = {}) {
	const playlist = {
		id,
		documentName: 'Playlist',
		channel,
		flags: combat ? { [MODULE_ID]: { combat: true } } : {},
		getFlag(scope, key) {
			return this.flags?.[scope]?.[key];
		},
		get playing() {
			return this.sounds.contents.some((s) => s.playing);
		},
		sounds: {
			contents: [],
			get(soundId) {
				return this.contents.find((s) => s.id === soundId);
			},
		},
		async playSound(sound) {
			sound.playing = true;
			sound.pausedTime = null;
		},
		async stopSound(sound) {
			sound.playing = false;
			sound.pausedTime = null;
		},
		async playAll() {
			for (const s of this.sounds.contents) {
				s.playing = true;
				s.pausedTime = null;
			}
		},
		async stopAll() {
			for (const s of this.sounds.contents) {
				s.playing = false;
				s.pausedTime = null;
			}
		},
	};
	playlist.sounds.contents = soundIds.map((sid) => createSound(playlist, sid));
	return playlist;
}

function createToken(id, {
	active = false,
	turnOnly = false,
	combatTheme = false,
	priority = 10,
	musicList = [],
	hp = 100,
	maxHp = 100,
	disposition = -1,
} = {}) {
	const flags = {
		[MODULE_ID]: {
			active,
			turnOnly,
			combatTheme,
			priority,
			musicList,
		},
	};
	const token = {
		id,
		disposition,
		flags,
		actor: {
			level: 5,
			system: {
				attributes: { hp: { value: hp, max: maxHp } },
				traits: { value: [] },
			},
		},
		getFlag(scope, key) {
			return this.flags?.[scope]?.[key];
		},
		getBarAttribute() {
			return this.actor.system.attributes.hp;
		},
	};
	token.actor.token = token;
	return token;
}

function createCombat(tokens, { started = true, activeIndex = 0 } = {}) {
	const flags = {};
	const combatants = tokens.map((token, idx) => {
		const combatant = { id: `c-${idx}`, token, actor: token.actor };
		token.combatant = combatant;
		return combatant;
	});
	const combat = {
		started,
		_combatMusic: '',
		_activeIndex: activeIndex,
		flags,
		combatants: { contents: combatants },
		get combatant() {
			return combatants[this._activeIndex] ?? null;
		},
		getFlag(scope, key) {
			return this.flags?.[scope]?.[key];
		},
		async setFlag(scope, key, value) {
			if (!this.flags[scope]) this.flags[scope] = {};
			this.flags[scope][key] = value;
		},
		async unsetFlag(scope, key) {
			if (this.flags[scope]) delete this.flags[scope][key];
		},
		async update(changes) {
			for (const [k, v] of Object.entries(changes)) {
				if (k === `flags.${MODULE_ID}`) {
					this.flags[MODULE_ID] = { ...(this.flags[MODULE_ID] ?? {}), ...v };
				}
			}
		},
	};
	for (const c of combatants) c.combat = combat;
	return combat;
}

test('when Sounder is not active, existing combat music behavior is unchanged', async () => {
	const scenePl = createPlaylist('scenePl', { combat: false, channel: 'music', soundIds: ['explore'] });
	scenePl.sounds.get('explore').playing = true;
	const generalPl = createPlaylist('generalPl', { combat: true, soundIds: ['battle'] });
	const bossPl = createPlaylist('bossPl', { combat: true, soundIds: ['bossTrack'] });

	const hero = createToken('hero', { disposition: 1 });
	const boss = createToken('boss', {
		active: true,
		turnOnly: false,
		musicList: [['bossPl.bossTrack', 100]],
	});
	const combat = createCombat([hero, boss], { started: true, activeIndex: 0 });

	const h = loadMusicHarness({
		settings: { defaultPlaylist: 'generalPl', pauseAmbience: true },
		sounderActive: false,
		playlists: [scenePl, generalPl, bossPl],
	});
	h.game.combat = combat;

	assert.equal(h.isSounderHandlingCombat(combat), false);

	await h.playCombatMusic(combat);
	// Pre-combat music paused, general combat music (or non-turnOnly boss track) started.
	assert.equal(scenePl.sounds.get('explore').playing, false);
	assert.equal(bossPl.sounds.get('bossTrack').playing, true);

	await h.resumePlaylists(combat);
	assert.equal(bossPl.sounds.get('bossTrack').playing, false);
	assert.equal(scenePl.sounds.get('explore').playing, true);
});

test('when Sounder is active but combatAutomation is off and no active combat state, existing behavior is unchanged', async () => {
	const generalPl = createPlaylist('generalPl', { combat: true, soundIds: ['battle'] });
	const hero = createToken('hero', { disposition: 1 });
	const combat = createCombat([hero], { started: true, activeIndex: 0 });

	const h = loadMusicHarness({
		settings: { defaultPlaylist: 'generalPl' },
		sounderActive: true,
		sounderSettings: {
			combatAutomation: false,
			directorMode: 'suggest',
			combatPlaylist: '',
			combatSoundscape: '',
			activeState: { id: null, combat: null },
		},
		sounderApi: { active: () => ({ id: null, combat: null }), list: () => [] },
		playlists: [generalPl],
	});

	h.game.combat = combat;

	assert.equal(h.isSounderHandlingCombat(combat), false);
	await h.playCombatMusic(combat);
	assert.equal(generalPl.sounds.get('battle').playing, true);
});

test('when Sounder has combatAutomation on but director is off and no combat playlist/soundscape, existing behavior is unchanged', async () => {
	const generalPl = createPlaylist('generalPl', { combat: true, soundIds: ['battle'] });
	const hero = createToken('hero', { disposition: 1 });
	const combat = createCombat([hero], { started: true, activeIndex: 0 });

	const h = loadMusicHarness({
		settings: { defaultPlaylist: 'generalPl' },
		sounderActive: true,
		sounderSettings: {
			combatAutomation: true,
			directorMode: 'off',
			combatPlaylist: '',
			combatSoundscape: '',
			activeState: { id: null, combat: null },
		},
		sounderApi: { active: () => ({ id: null, combat: null }), list: () => [] },
		playlists: [generalPl],
	});
	h.game.combat = combat;

	assert.equal(h.isSounderHandlingCombat(combat), false);
	await h.playCombatMusic(combat);
	assert.equal(generalPl.sounds.get('battle').playing, true);
});

test('when Sounder handles combat: skips general music and non-turnOnly tracks, interrupts only for turnOnly tracks, and resumes Sounder music', async () => {
	const sounderMusicPl = createPlaylist('sounderPl', { combat: false, channel: 'music', soundIds: ['fight'] });
	const ambiencePl = createPlaylist('ambiencePl', { combat: false, channel: 'environment', soundIds: ['rain'] });
	const generalPl = createPlaylist('generalPl', { combat: true, soundIds: ['dmcGeneral'] });
	const actorPl = createPlaylist('actorPl', { combat: true, soundIds: ['nonTurnOnly', 'turnOnlyA', 'turnOnlyB'] });

	sounderMusicPl.sounds.get('fight').playing = true;
	ambiencePl.sounds.get('rain').playing = true;

	const hero = createToken('hero', { disposition: 1 });
	const themeFoe = createToken('themeFoe', {
		active: true,
		turnOnly: false,
		combatTheme: true,
		musicList: [['actorPl.nonTurnOnly', 100]],
	});
	const turnOnlyA = createToken('turnOnlyA', {
		active: true,
		turnOnly: true,
		musicList: [['actorPl.turnOnlyA', 100]],
	});
	const turnOnlyB = createToken('turnOnlyB', {
		active: true,
		turnOnly: true,
		musicList: [['actorPl.turnOnlyB', 100]],
	});

	const combat = createCombat([hero, themeFoe, turnOnlyA, turnOnlyB], { started: true, activeIndex: 0 });
	const activeState = { id: null, combat: { previousId: null, previousTracks: [] } };

	const h = loadMusicHarness({
		settings: { defaultPlaylist: 'generalPl', pauseAmbience: true, pauseTrack: false },
		sounderActive: true,
		sounderSettings: {
			combatAutomation: true,
			directorMode: 'suggest',
			combatPlaylist: '',
			combatSoundscape: '',
			activeState,
		},
		sounderApi: { active: () => activeState, list: () => [] },
		playlists: [sounderMusicPl, ambiencePl, generalPl, actorPl],
	});
	h.game.combat = combat;

	assert.equal(h.isSounderHandlingCombat(combat), true);

	// 1. Combat starts on hero (no turnOnly track): Sounder music & ambience stay untouched; DMC general music skipped.
	await h.playCombatMusic(combat);
	assert.equal(sounderMusicPl.sounds.get('fight').playing, true);
	assert.equal(ambiencePl.sounds.get('rain').playing, true);
	assert.equal(generalPl.sounds.get('dmcGeneral').playing, false);
	assert.equal(actorPl.sounds.get('nonTurnOnly').playing, false);

	// 2. Turn advances to themeFoe (active + combatTheme, turnOnly: false): Sounder keeps playing!
	combat._activeIndex = 1;
	await h.updateTurnMusic(combat, { turn: 1 });
	assert.equal(sounderMusicPl.sounds.get('fight').playing, true);
	assert.equal(actorPl.sounds.get('nonTurnOnly').playing, false);

	// 3. Turn advances to turnOnlyA (turnOnly: true): Sounder music pauses (ambience untouched), turnOnlyA plays!
	combat._activeIndex = 2;
	await h.updateTurnMusic(combat, { turn: 2 });
	assert.equal(sounderMusicPl.sounds.get('fight').playing, false);
	assert.equal(sounderMusicPl.sounds.get('fight').pausedTime, 12);
	assert.equal(ambiencePl.sounds.get('rain').playing, true);
	assert.equal(actorPl.sounds.get('turnOnlyA').playing, true);

	// 4. Turn advances consecutively to turnOnlyB (turnOnly: true): turnOnlyA stops, turnOnlyB plays, original Sounder track stays saved!
	combat._activeIndex = 3;
	await h.updateTurnMusic(combat, { turn: 3 });
	assert.equal(actorPl.sounds.get('turnOnlyA').playing, false);
	assert.equal(actorPl.sounds.get('turnOnlyB').playing, true);
	assert.deepEqual(Array.from(combat.getFlag(MODULE_ID, 'pausedSounderMusic')), ['sounderPl.fight']);

	// 5. Turn advances back to hero (no turnOnly track): turnOnlyB stops, Sounder music resumes!
	combat._activeIndex = 0;
	await h.updateTurnMusic(combat, { turn: 0 });
	assert.equal(actorPl.sounds.get('turnOnlyB').playing, false);
	assert.equal(sounderMusicPl.sounds.get('fight').playing, true);
	assert.equal(combat.getFlag(MODULE_ID, 'encounterInterrupted'), false);
});

test('when Sounder escalates to a new track during a turnOnly turn, ending the turn does not resume the stale paused track', async () => {
	const sounderMusicPl = createPlaylist('sounderPl', { combat: false, channel: 'music', soundIds: ['fight1', 'fight2'] });
	const actorPl = createPlaylist('actorPl', { combat: true, soundIds: ['turnOnlyA'] });
	sounderMusicPl.sounds.get('fight1').playing = true;

	const hero = createToken('hero', { disposition: 1 });
	const turnOnlyA = createToken('turnOnlyA', {
		active: true,
		turnOnly: true,
		musicList: [['actorPl.turnOnlyA', 100]],
	});
	const combat = createCombat([hero, turnOnlyA], { started: true, activeIndex: 1 });
	const activeState = { id: null, combat: { previousId: null, previousTracks: [] } };

	const h = loadMusicHarness({
		sounderActive: true,
		sounderSettings: { combatAutomation: true, directorMode: 'suggest', activeState },
		sounderApi: { active: () => activeState, list: () => [] },
		playlists: [sounderMusicPl, actorPl],
	});
	h.game.combat = combat;

	await h.updateTurnMusic(combat, { turn: 1 });
	assert.equal(sounderMusicPl.sounds.get('fight1').playing, false);
	assert.equal(actorPl.sounds.get('turnOnlyA').playing, true);

	// Simulate Sounder escalating mid-turn to fight2.
	actorPl.sounds.get('turnOnlyA').playing = false;
	sounderMusicPl.sounds.get('fight2').playing = true;

	combat._activeIndex = 0;
	await h.updateTurnMusic(combat, { turn: 0 });
	assert.equal(sounderMusicPl.sounds.get('fight2').playing, true);
	assert.equal(sounderMusicPl.sounds.get('fight1').playing, false);
});

test('combatStart waits briefly for Sounder when the first combatant has a turnOnly track', async () => {
	const sounderMusicPl = createPlaylist('sounderPl', { combat: false, channel: 'music', soundIds: ['fight'] });
	const actorPl = createPlaylist('actorPl', { combat: true, soundIds: ['turnOnlyFirst'] });
	const turnOnlyFirst = createToken('turnOnlyFirst', {
		active: true,
		turnOnly: true,
		musicList: [['actorPl.turnOnlyFirst', 100]],
	});
	const combat = createCombat([turnOnlyFirst], { started: true, activeIndex: 0 });
	const activeState = { id: null, combat: null };

	const h = loadMusicHarness({
		sounderActive: true,
		sounderSettings: {
			combatAutomation: true,
			directorMode: 'suggest',
			combatPlaylist: '',
			combatSoundscape: '',
			activeState,
		},
		sounderApi: { active: () => activeState, list: () => [] },
		playlists: [sounderMusicPl, actorPl],
	});
	h.game.combat = combat;

	// Simulate Sounder's onCombatStart firing right after PF2 Director's hook.
	setTimeout(() => {
		activeState.combat = { previousId: null, previousTracks: [] };
		sounderMusicPl.sounds.get('fight').playing = true;
	}, 20);

	await h.playCombatMusic(combat);

	assert.equal(sounderMusicPl.sounds.get('fight').playing, false);
	assert.equal(actorPl.sounds.get('turnOnlyFirst').playing, true);
	assert.deepEqual(Array.from(combat.getFlag(MODULE_ID, 'pausedSounderMusic')), ['sounderPl.fight']);
});

test('deleteCombat stops active turnOnly track and lets Sounder restore pre-combat audio', async () => {
	const sounderMusicPl = createPlaylist('sounderPl', { combat: false, channel: 'music', soundIds: ['fight'] });
	const preCombatPl = createPlaylist('preCombatPl', { combat: false, channel: 'music', soundIds: ['town'] });
	const actorPl = createPlaylist('actorPl', { combat: true, soundIds: ['turnOnlyA'] });
	const turnOnlyA = createToken('turnOnlyA', {
		active: true,
		turnOnly: true,
		musicList: [['actorPl.turnOnlyA', 100]],
	});
	const combat = createCombat([turnOnlyA], { started: true, activeIndex: 0 });
	await combat.setFlag(MODULE_ID, 'preCombatMusic', ['preCombatPl.town']);
	const activeState = { id: null, combat: { previousId: null, previousTracks: ['preCombatPl.town'] } };

	const h = loadMusicHarness({
		sounderActive: true,
		sounderSettings: { combatAutomation: true, directorMode: 'suggest', activeState },
		sounderApi: { active: () => activeState, list: () => [] },
		playlists: [sounderMusicPl, preCombatPl, actorPl],
	});
	h.game.combat = combat;

	sounderMusicPl.sounds.get('fight').playing = true;
	await h.updateTurnMusic(combat, { turn: 0 });
	assert.equal(actorPl.sounds.get('turnOnlyA').playing, true);

	await h.resumePlaylists(combat);
	assert.equal(actorPl.sounds.get('turnOnlyA').playing, false);
	// PF2 Director does NOT resume preCombatPl; Sounder owns restoring pre-combat audio.
	assert.equal(preCombatPl.sounds.get('town').playing, false);
});

test('resourceTracker skips combatTheme HP changes under Sounder, but still updates active turnOnly threshold tracks', async () => {
	const sounderMusicPl = createPlaylist('sounderPl', { combat: false, channel: 'music', soundIds: ['fight'] });
	const actorPl = createPlaylist('actorPl', { combat: true, soundIds: ['theme1', 'theme2', 'turn1', 'turn2'] });
	sounderMusicPl.sounds.get('fight').playing = true;

	const themeBoss = createToken('themeBoss', {
		active: true,
		turnOnly: false,
		combatTheme: true,
		hp: 40,
		maxHp: 100,
		musicList: [['actorPl.theme1', 100], ['actorPl.theme2', 50]],
	});
	const turnBoss = createToken('turnBoss', {
		active: true,
		turnOnly: true,
		hp: 100,
		maxHp: 100,
		musicList: [['actorPl.turn1', 100], ['actorPl.turn2', 50]],
	});
	const combat = createCombat([themeBoss, turnBoss], { started: true, activeIndex: 1 });
	const activeState = { id: null, combat: { previousId: null, previousTracks: [] } };

	const h = loadMusicHarness({
		sounderActive: true,
		sounderSettings: { combatAutomation: true, directorMode: 'suggest', activeState },
		sounderApi: { active: () => activeState, list: () => [] },
		playlists: [sounderMusicPl, actorPl],
	});
	h.game.combat = combat;

	// CombatTheme HP change does NOT hijack Sounder.
	h.resourceTracker(themeBoss.actor);
	assert.equal(actorPl.sounds.get('theme2').playing, false);
	assert.equal(sounderMusicPl.sounds.get('fight').playing, true);

	// Enter turnBoss's turn (plays turn1).
	await h.updateTurnMusic(combat, { turn: 1 });
	assert.equal(actorPl.sounds.get('turn1').playing, true);

	// Drop turnBoss HP below 50% during their turn -> switches to turn2.
	turnBoss.actor.system.attributes.hp.value = 40;
	h.resourceTracker(turnBoss.actor);
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(actorPl.sounds.get('turn1').playing, false);
	assert.equal(actorPl.sounds.get('turn2').playing, true);
});
