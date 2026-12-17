const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const MODULE_ID = 'pf2-david-music-control';
const bossSource = fs.readFileSync(path.join(root, 'module/boss-stages.js'), 'utf8')
	.replace("import { MODULE_ID } from './settings.js';", `const MODULE_ID = '${MODULE_ID}';`);

function setByPath(target, dotPath, value) {
	const parts = dotPath.split('.');
	let cursor = target;
	for (let index = 0; index < parts.length - 1; index += 1) {
		const part = parts[index];
		if (part.startsWith('-=')) return;
		if (!cursor[part] || typeof cursor[part] !== 'object') cursor[part] = {};
		cursor = cursor[part];
	}
	const last = parts[parts.length - 1];
	if (last.startsWith('-=')) {
		delete cursor[last.slice(2)];
	} else {
		cursor[last] = value;
	}
}

function createActor({
	id = 'npc-1',
	name = 'Ancient Dragon',
	type = 'npc',
	level = 10,
	maxHp = 200,
	sourceMaxHp = maxHp,
	currentHp = maxHp,
	hasPlayerOwner = false,
	alliance = type === 'character' ? 'party' : 'opposition',
	items = [],
	effects = [],
} = {}) {
	const modifierDelta = maxHp - sourceMaxHp;
	let createdCounter = 0;
	const actor = {
		id,
		uuid: `Actor.${id}`,
		name,
		type,
		hasPlayerOwner,
		alliance,
		flags: {},
		_source: {
			system: {
				attributes: { hp: { max: sourceMaxHp } },
			},
		},
		system: {
			details: { level: { value: level } },
			attributes: { hp: { value: currentHp, max: maxHp } },
		},
		items: items.slice(),
		effects: effects.slice(),
		getFlag(scope, key) {
			return this.flags?.[scope]?.[key];
		},
		async update(changes) {
			for (const [key, value] of Object.entries(changes)) {
				if (key === 'system.attributes.hp.max') {
					this._source.system.attributes.hp.max = value;
					this.system.attributes.hp.max = value + modifierDelta;
				} else {
					setByPath(this, key, structuredClone(value));
				}
			}
			return this;
		},
		async createEmbeddedDocuments(docName, sources) {
			const created = [];
			if (docName === 'Item') {
				for (const source of sources) {
					const doc = { ...structuredClone(source), id: `created-item-${++createdCounter}` };
					this.items.push(doc);
					created.push(doc);
				}
			}
			return created;
		},
		async deleteEmbeddedDocuments(docName, ids) {
			if (docName === 'Item') {
				this.items = this.items.filter((item) => !ids.includes(item.id) && !(item.isLocked && ids.includes(item.grantedBy?.id)));
			} else if (docName === 'ActiveEffect') {
				this.effects = this.effects.filter((effect) => !ids.includes(effect.id));
			}
			return ids;
		},
	};
	return actor;
}

function setup({
	enabled = true,
	isGM = true,
	activeGM = true,
	systemId = 'pf2e',
	partyLevels = [5, 5, 5, 5],
} = {}) {
	const hooks = new Map();
	const messages = [];
	const notifications = { info: [], warn: [] };

	const pcActors = partyLevels.map((lvl, index) => createActor({
		id: `pc-${index + 1}`,
		name: `Hero ${index + 1}`,
		type: 'character',
		level: lvl,
		maxHp: 60,
		hasPlayerOwner: true,
		alliance: 'party',
	}));

	const partyActor = {
		id: 'party-1',
		uuid: 'Actor.party-1',
		type: 'party',
		active: true,
		members: pcActors,
	};

	const actors = [partyActor, ...pcActors];
	actors.party = partyActor;
	actors.get = (id) => actors.find((a) => a.id === id) ?? null;

	const combat = { combatants: [] };
	const moduleRecord = { api: {} };
	const socketEmissions = [];
	const socketHandlers = new Map();

	const game = {
		system: { id: systemId },
		user: { id: 'gm', isGM },
		users: { activeGM: { id: activeGM ? 'gm' : 'other-gm' } },
		settings: { get: (_mod, key) => (key === 'enableBossStages' ? enabled : false) },
		actors,
		combat,
		socket: {
			emit(event, payload) {
				socketEmissions.push({ event, payload });
			},
			on(event, fn) {
				socketHandlers.set(event, fn);
			},
		},
		modules: { get: (id) => (id === MODULE_ID ? moduleRecord : null) },
	};

	const ChatMessage = {
		getSpeaker: ({ actor }) => ({ alias: actor?.name }),
		async create(data) {
			messages.push(data);
			return data;
		},
	};

	const ui = {
		windows: {},
		notifications: {
			info: (msg) => notifications.info.push(msg),
			warn: (msg) => notifications.warn.push(msg),
		},
	};

	const fromUuidSync = (uuid) => actors.find((a) => a.uuid === uuid) ?? null;

	const timers = [];
	let nextTimerId = 1;
	const scheduledTimers = new Map();
	const mockSetTimeout = (fn, delay) => {
		const id = nextTimerId++;
		const entry = { id, fn, delay, cleared: false, ran: false };
		timers.push(entry);
		scheduledTimers.set(id, entry);
		return id;
	};
	const mockClearTimeout = (id) => {
		const entry = scheduledTimers.get(id);
		if (entry) {
			entry.cleared = true;
			scheduledTimers.delete(id);
		}
	};

	const context = vm.createContext({
		game,
		ui,
		ChatMessage,
		fromUuidSync,
		setTimeout: mockSetTimeout,
		clearTimeout: mockClearTimeout,
		console: { error: assert.fail, warn: () => {}, log: () => {} },
		Hooks: {
			on(name, fn) {
				if (!hooks.has(name)) hooks.set(name, []);
				hooks.get(name).push(fn);
			},
			once(name, fn) {
				if (!hooks.has(name)) hooks.set(name, []);
				hooks.get(name).push(fn);
			},
		},
	});

	vm.runInContext(bossSource, context);
	for (const fn of hooks.get('ready') ?? []) fn();

	return {
		api: moduleRecord.api.bossStages,
		actors,
		pcActors,
		combat,
		game,
		hooks,
		messages,
		notifications,
		socketEmissions,
		socketHandlers,
		timers,
		flushTimers: async () => {
			const pending = [...scheduledTimers.values()];
			for (const entry of pending) {
				if (entry.cleared || entry.ran) continue;
				entry.ran = true;
				scheduledTimers.delete(entry.id);
				entry.fn();
			}
			await new Promise((resolve) => setImmediate(resolve));
			await new Promise((resolve) => setImmediate(resolve));
		},
		setEnabled: (value) => { enabled = value; },
		emitUpdateActor: async (actor, changes, options = {}) => {
			for (const fn of hooks.get('updateActor') ?? []) {
				await fn(actor, changes, options);
			}
			// Wait a tick for queued microtasks in pendingTransitions.
			await new Promise((resolve) => setImmediate(resolve));
		},
	};
}

test('enableBossStages setting is registered with default false', () => {
	const settingsSource = fs.readFileSync(path.join(root, 'module/settings.js'), 'utf8');
	assert.match(settingsSource, /enableBossStages:\s*\{[\s\S]*?scope:\s*'world'[\s\S]*?type:\s*Boolean[\s\S]*?default:\s*false/);
});

test('eligibility requires an NPC at least +2 levels over the party average', () => {
	const env = setup({ partyLevels: [5, 5, 6, 6] }); // average = 5.5 -> needs >= 7.5 (level 8+)
	assert.equal(env.api.getPartyAverageLevel(), 5.5);

	const lvl6 = createActor({ id: 'm6', level: 6 });
	const lvl7 = createActor({ id: 'm7', level: 7 });
	const lvl8 = createActor({ id: 'm8', level: 8 });
	const pcLvl10 = createActor({ id: 'pc10', type: 'character', level: 10 });

	assert.equal(env.api.isBossEligible(lvl6), false);
	assert.equal(env.api.isBossEligible(lvl7), false);
	assert.equal(env.api.isBossEligible(lvl8), true);
	assert.equal(env.api.isBossEligible(pcLvl10), false);

	const exactEnv = setup({ partyLevels: [5, 5, 5, 5] }); // average = 5 -> needs >= 7
	assert.equal(exactEnv.api.isBossEligible(createActor({ id: 'm6b', level: 6 })), false);
	assert.equal(exactEnv.api.isBossEligible(createActor({ id: 'm7b', level: 7 })), true);

	const emptyPartyEnv = setup({ partyLevels: [] });
	assert.equal(emptyPartyEnv.api.getPartyAverageLevel(), null);
	assert.equal(emptyPartyEnv.api.isBossEligible(lvl8), false);
});

test('makeBoss halves HP (including Elite adjustment) and removeBoss restores original max HP', async () => {
	const env = setup({ partyLevels: [5, 5, 5, 5] });
	// Elite monster: source 100, prepared 120 (+20 Elite modifier). 50% of 120 = 60 -> source becomes 40.
	const boss = createActor({ id: 'elite-boss', level: 8, maxHp: 120, sourceMaxHp: 100, currentHp: 120 });

	assert.equal(await env.api.makeBoss(boss), true);
	assert.equal(boss.system.attributes.hp.max, 60);
	assert.equal(boss._source.system.attributes.hp.max, 40);
	assert.equal(boss.system.attributes.hp.value, 60);
	assert.equal(env.api.getBossState(boss).stage, 1);
	assert.equal(env.api.getBossState(boss).drops, 0);

	assert.equal(await env.api.removeBoss(boss), true);
	assert.equal(env.api.getBossState(boss), null);
	assert.equal(boss._source.system.attributes.hp.max, 100);
	assert.equal(boss.system.attributes.hp.max, 120);
	assert.equal(boss.system.attributes.hp.value, 120);
});

for (const systemId of ['pf2e', 'sf2e']) {
	test(`${systemId}: 3-stage boss snaps to full on drops 1 & 2, clears PC effects and prone/wounded/dying, and is defeated on drop 3`, async () => {
		const env = setup({ systemId, partyLevels: [5, 5, 5, 5] });
		const pc = env.pcActors[0];
		const allyNpc = createActor({ id: 'ally-1', name: 'Cult Priest', type: 'npc', level: 5, alliance: 'opposition' });
		env.actors.push(allyNpc);

		const boss = createActor({
			id: 'dragon-1',
			name: 'Cinder Sovereign',
			level: 8,
			maxHp: 180,
			currentHp: 180,
		});
		env.actors.push(boss);

		const combatant = {
			actor: boss,
			defeated: false,
			async update(changes) {
				Object.assign(this, changes);
			},
		};
		env.combat.combatants.push(combatant);

		await env.api.makeBoss(boss);
		assert.equal(boss.system.attributes.hp.max, 90);
		assert.equal(boss.system.attributes.hp.value, 90);

		// Add a mix of effects & conditions before Drop 1:
		boss.items.push(
			// Should be REMOVED:
			{ id: 'eff-pc', name: 'Hex of Weakness', type: 'effect', system: { context: { origin: { actor: pc.uuid } } } },
			{ id: 'cond-prone', name: 'Prone', type: 'condition', slug: 'prone' },
			{ id: 'cond-wounded', name: 'Wounded 2', type: 'condition', slug: 'wounded' },
			{ id: 'cond-dying', name: 'Dying 1', type: 'condition', slug: 'dying' },
			{ id: 'cond-frightened', name: 'Frightened 2', type: 'condition', slug: 'frightened' },
			// Should be KEPT:
			{ id: 'eff-self', name: 'Draconic Fury', type: 'effect', system: { context: { origin: { actor: boss.uuid } } } },
			{ id: 'eff-ally', name: 'Unholy Blessing', type: 'effect', system: { context: { origin: { actor: allyNpc.uuid } } } },
			{ id: 'cond-quickened', name: 'Quickened', type: 'condition', slug: 'quickened' },
			{ id: 'cond-locked', name: 'Innate Drawback', type: 'condition', slug: 'clumsy', isLocked: true },
		);
		boss.effects.push(
			{ id: 'ae-dead', statuses: new Set(['dead']) },
			{ id: 'ae-aura', statuses: new Set(['aura']) },
		);

		// Drop 1 (Stage 1 -> Stage 2)
		boss.system.attributes.hp.value = 0;
		combatant.defeated = true;
		await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });

		assert.equal(boss.system.attributes.hp.value, 90);
		assert.equal(env.api.getBossState(boss).stage, 2);
		assert.equal(env.api.getBossState(boss).drops, 1);
		assert.equal(env.api.getBossState(boss).defeated, false);
		assert.equal(combatant.defeated, false);
		assert.deepEqual(boss.items.map((i) => i.id), ['eff-self', 'eff-ally', 'cond-quickened', 'cond-locked']);
		assert.deepEqual(boss.effects.map((e) => e.id), ['ae-aura']);
		assert.equal(env.messages.length, 1);
		assert.match(env.messages[0].content, /Stage 2 \/ 3/);

		// Add another PC effect & prone before Drop 2
		boss.items.push(
			{ id: 'eff-pc-2', name: 'Off-Guard Debuff', type: 'effect', origin: pc },
			{ id: 'cond-prone-2', name: 'Prone', type: 'condition', slug: 'prone' },
		);

		// Drop 2 (Stage 2 -> Stage 3: Final Stage applies Desperate effect)
		boss.system.attributes.hp.value = 0;
		await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });

		assert.equal(boss.system.attributes.hp.value, 90);
		assert.equal(env.api.getBossState(boss).stage, 3);
		assert.equal(env.api.getBossState(boss).drops, 2);
		assert.equal(env.api.getBossState(boss).defeated, false);

		const desperate = boss.items.find((i) => i.flags?.[MODULE_ID]?.bossDesperation === true);
		assert.ok(desperate, 'Final stage should apply the Desperate effect');
		assert.deepEqual(
			desperate.system.rules.map((r) => ({ selector: r.selector, value: r.value })),
			[
				{ selector: 'ac', value: -2 },
				{ selector: 'saving-throw', value: -2 },
				{ selector: 'attack-roll', value: 1 },
				{ selector: 'spell-dc', value: 1 },
				{ selector: 'class-dc', value: 1 },
			]
		);
		assert.deepEqual(
			boss.items.filter((i) => i !== desperate).map((i) => i.id),
			['eff-self', 'eff-ally', 'cond-quickened', 'cond-locked']
		);
		assert.equal(env.messages.length, 2);
		assert.match(env.messages[1].content, /Stage 3 \/ 3/);
		assert.match(env.messages[1].content, /Desperate/);

		// Drop 3 (Stage 3 -> Defeated! Removes Desperate effect)
		boss.system.attributes.hp.value = 0;
		combatant.defeated = true;
		await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });

		assert.equal(boss.system.attributes.hp.value, 0);
		assert.equal(env.api.getBossState(boss).stage, 3);
		assert.equal(env.api.getBossState(boss).drops, 3);
		assert.equal(env.api.getBossState(boss).defeated, true);
		assert.equal(combatant.defeated, true);
		assert.equal(boss.items.some((i) => i.flags?.[MODULE_ID]?.bossDesperation === true), false);
		assert.equal(env.messages.length, 3);
		assert.match(env.messages[2].content, /Boss Defeated/);

		// Further 0-HP updates after defeat do not re-trigger
		await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
		assert.equal(env.messages.length, 3);

		// Verify escalating special effect socket broadcasts: Tier 1 -> Tier 2 -> Tier 3
		assert.equal(env.socketEmissions.length, 3);
		assert.deepEqual(
			env.socketEmissions.map((e) => ({
				type: e.payload.type,
				tier: e.payload.tier,
				dropNumber: e.payload.dropNumber,
				defeated: e.payload.defeated,
			})),
			[
				{ type: 'bossStageEffect', tier: 1, dropNumber: 1, defeated: false },
				{ type: 'bossStageEffect', tier: 2, dropNumber: 2, defeated: false },
				{ type: 'bossStageEffect', tier: 3, dropNumber: 3, defeated: true },
			]
		);
	});
}

test('boss stage effect tier escalates from 1 to 3 as the party nears victory', () => {
	const env = setup();
	assert.equal(env.api.getBossEffectTier(1, 3, false), 1);
	assert.equal(env.api.getBossEffectTier(2, 3, false), 2);
	assert.equal(env.api.getBossEffectTier(3, 3, true), 3);
	assert.equal(env.socketHandlers.has(`module.${MODULE_ID}`), true);
});

test('desperate final stage automatically bumps inline monster power DCs by +1 without double-bumping spells', async () => {
	const env = setup({ partyLevels: [5, 5, 5, 5] });
	const boss = createActor({ id: 'breath-boss', name: 'Flame Wyrm', level: 8, maxHp: 160, currentHp: 160 });
	env.actors.push(boss);

	await env.api.makeBoss(boss);

	const runPreCreate = (message) => {
		for (const fn of env.hooks.get('preCreateChatMessage') ?? []) fn(message);
	};

	// Stage 1: not desperate -> inline DCs unchanged
	const stage1Msg = {
		actor: boss,
		flags: { pf2e: { origin: { type: 'action' } } },
		content: '<p>Breath Weapon: @Check[reflex|dc:28|basic]</p>',
		updateSource(data) { Object.assign(this, data); },
	};
	runPreCreate(stage1Msg);
	assert.equal(stage1Msg.content, '<p>Breath Weapon: @Check[reflex|dc:28|basic]</p>');

	// Advance to Stage 3 (Desperate)
	boss.system.attributes.hp.value = 0;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
	boss.system.attributes.hp.value = 0;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
	assert.equal(env.api.isBossDesperate(boss), true);

	// Raw @Check static DC is bumped +1; dynamic resolve(...) DC is untouched
	const rawPowerMsg = {
		actor: boss,
		flags: { pf2e: { origin: { type: 'action' } } },
		content: '<p>@Check[reflex|dc:28|basic] and @Check[will|dc:resolve(@actor.system.attributes.spellDC.value)]</p>',
		updateSource(data) { Object.assign(this, data); },
	};
	runPreCreate(rawPowerMsg);
	assert.equal(
		rawPowerMsg.content,
		'<p>@Check[reflex|dc:29|basic] and @Check[will|dc:resolve(@actor.system.attributes.spellDC.value)]</p>'
	);

	// Already-enriched inline check HTML is bumped +1 and guarded against double-bumping
	const enrichedPowerMsg = {
		actor: boss,
		flags: { pf2e: { origin: { type: 'action' } } },
		content: '<a class="inline-check" data-pf2-check="fortitude" data-pf2-dc="30"><span class="label">DC 30 Fortitude</span></a>',
		updateSource(data) { Object.assign(this, data); },
	};
	runPreCreate(enrichedPowerMsg);
	assert.match(enrichedPowerMsg.content, /data-pf2-dc="31"/);
	assert.match(enrichedPowerMsg.content, /DC 31 Fortitude/);
	assert.match(enrichedPowerMsg.content, /data-dmc-desperate-dc="1"/);

	// Running again does not double-bump
	runPreCreate(enrichedPowerMsg);
	assert.match(enrichedPowerMsg.content, /data-pf2-dc="31"/);
	assert.match(enrichedPowerMsg.content, /DC 31 Fortitude/);

	// Spell cards are skipped because spell-dc FlatModifier already applied +1
	const spellMsg = {
		actor: boss,
		flags: { pf2e: { origin: { type: 'spell' } } },
		content: '<a class="inline-check" data-pf2-check="reflex" data-pf2-dc="29"><span class="label">DC 29 basic Reflex</span></a>',
		updateSource(data) { Object.assign(this, data); },
	};
	runPreCreate(spellMsg);
	assert.match(spellMsg.content, /data-pf2-dc="29"/);
	assert.match(spellMsg.content, /DC 29 basic Reflex/);
});

test('disabled setting and non-active GM do not trigger boss activation or transitions', async () => {
	const disabledEnv = setup({ enabled: false, partyLevels: [5, 5, 5, 5] });
	const boss = createActor({ id: 'b1', level: 8, maxHp: 100 });
	assert.equal(await disabledEnv.api.makeBoss(boss), false);
	assert.equal(boss.system.attributes.hp.max, 100);

	const inactiveGmEnv = setup({ enabled: true, activeGM: false, partyLevels: [5, 5, 5, 5] });
	await inactiveGmEnv.api.makeBoss(boss);
	boss.system.attributes.hp.value = 0;
	await inactiveGmEnv.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
	// Inactive GM should not snap HP or advance stage
	assert.equal(boss.system.attributes.hp.value, 0);
	assert.equal(inactiveGmEnv.api.getBossState(boss).stage, 1);
});

test('entering a new boss stage removes all persistent damage conditions regardless of slug variant or origin', async () => {
	const env = setup({ partyLevels: [5, 5, 5, 5] });
	const allyNpc = createActor({ id: 'ally-2', name: 'Flame Acolyte', type: 'npc', level: 5, alliance: 'opposition' });
	env.actors.push(allyNpc);

	const boss = createActor({ id: 'persist-boss', name: 'Ash Titan', level: 8, maxHp: 160, currentHp: 160 });
	env.actors.push(boss);

	await env.api.makeBoss(boss);

	const grantEffect = { id: 'eff-burn', name: 'Alchemical Fire', type: 'effect' };
	boss.items.push(
		// Standard persistent damage with damage-type slug & non-PC origin
		{
			id: 'pd-fire',
			name: 'Persistent Fire Damage',
			type: 'condition',
			slug: 'persistent-damage-fire',
			system: { slug: 'persistent-damage', persistent: { formula: '2d6', damageType: 'fire', dc: 15 } },
			origin: allyNpc,
		},
		// Persistent bleed with self origin
		{
			id: 'pd-bleed',
			name: 'Persistent Bleed Damage',
			type: 'condition',
			slug: 'persistent-damage',
			system: { persistent: { formula: '1d8', damageType: 'bleed', dc: 15 } },
			origin: boss,
		},
		// Locked persistent damage backed by an effect item
		grantEffect,
		{
			id: 'pd-locked',
			name: 'Persistent Acid Damage',
			type: 'condition',
			slug: 'persistent-damage-acid',
			isLocked: true,
			grantedBy: grantEffect,
			system: { persistent: { formula: '1d6', damageType: 'acid', dc: 15 } },
		},
		// Non-persistent self buff & locked passive should stay
		{ id: 'eff-self', name: 'Molten Armor', type: 'effect', origin: boss },
		{ id: 'cond-locked-passive', name: 'Innate Clumsy', type: 'condition', slug: 'clumsy', isLocked: true },
	);

	boss.system.attributes.hp.value = 0;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });

	assert.equal(env.api.getBossState(boss).stage, 2);
	assert.deepEqual(boss.items.map((i) => i.id), ['eff-self', 'cond-locked-passive']);
});

test('entering stage 2 and stage 3 waits 500ms then strips Prone, Dying, Wounded, and Dead', async () => {
	const env = setup({ partyLevels: [5, 5, 5, 5] });
	const boss = createActor({ id: 'delayed-boss', name: 'Dread Lich', level: 9, maxHp: 200, currentHp: 200 });
	boss.statuses = new Set();
	boss.isDead = false;
	const toggledStatuses = [];
	boss.toggleStatusEffect = async (status, options) => {
		toggledStatuses.push({ status, options });
		if (options?.active === false) {
			boss.statuses.delete(status);
			if (status === 'dead') boss.isDead = false;
			boss.effects = boss.effects.filter((e) => !e.statuses?.has?.(status));
		}
	};

	// Simulate PF2e auto-adding Wounded when Dying is deleted
	const origDelete = boss.deleteEmbeddedDocuments.bind(boss);
	boss.deleteEmbeddedDocuments = async (docName, ids) => {
		const hadDying = docName === 'Item' && boss.items.some((i) => ids.includes(i.id) && i.slug === 'dying');
		const result = await origDelete(docName, ids);
		if (hadDying && !boss.items.some((i) => i.slug === 'wounded')) {
			boss.items.push({ id: 'auto-wounded', name: 'Wounded 1', type: 'condition', slug: 'wounded' });
		}
		return result;
	};

	env.actors.push(boss);

	const combatant = {
		actor: boss,
		defeated: false,
		async update(changes) {
			Object.assign(this, changes);
		},
	};
	env.combat.combatants.push(combatant);

	await env.api.makeBoss(boss);

	// Stage 1 -> Stage 2
	boss.system.attributes.hp.value = 0;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
	assert.equal(env.api.getBossState(boss).stage, 2);

	const stage2Timer = env.timers.at(-1);
	assert.ok(stage2Timer, 'Should schedule a post-transition cleanup timer for stage 2');
	assert.equal(stage2Timer.delay, 500);

	// Simulate Foundry/PF2e applying 0-HP effects asynchronously right after hitting 0 HP
	boss.items.push(
		{ id: 'late-prone', name: 'Prone', type: 'condition', slug: 'prone' },
		{ id: 'late-dying', name: 'Dying 1', type: 'condition', slug: 'dying' },
		{ id: 'late-wounded', name: 'Wounded 1', type: 'condition', slug: 'wounded' },
		{ id: 'keep-quickened', name: 'Quickened', type: 'condition', slug: 'quickened' },
	);
	boss.statuses.add('dead');
	boss.isDead = true;
	boss.effects.push(
		{ id: 'late-ae-dead', name: 'Dead', statuses: new Set(['dead']) },
		{ id: 'late-ae-prone', flags: { core: { statusId: 'prone' } } },
		{ id: 'keep-ae-aura', statuses: new Set(['aura']) },
	);
	combatant.defeated = true;

	// Flush the 500ms delayed cleanup
	await env.flushTimers();

	assert.deepEqual(boss.items.map((i) => i.id), ['keep-quickened']);
	assert.deepEqual(boss.effects.map((e) => e.id), ['keep-ae-aura']);
	assert.equal(boss.statuses.has('dead'), false);
	assert.equal(boss.isDead, false);
	assert.equal(combatant.defeated, false);
	assert.ok(toggledStatuses.some((call) => call.status === 'dead' && call.options?.active === false));

	// Stage 2 -> Stage 3 (Final Stage)
	boss.system.attributes.hp.value = 0;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });
	assert.equal(env.api.getBossState(boss).stage, 3);

	const stage3Timer = env.timers.at(-1);
	assert.ok(stage3Timer && stage3Timer !== stage2Timer, 'Should schedule a post-transition cleanup timer for stage 3');
	assert.equal(stage3Timer.delay, 500);

	// Simulate late 0-HP effects on entering stage 3
	boss.items.push(
		{ id: 's3-prone', name: 'Prone', type: 'condition', slug: 'prone' },
		{ id: 's3-dying', name: 'Dying 2', type: 'condition', slug: 'dying' },
	);
	boss.statuses.add('dead');
	boss.isDead = true;
	boss.effects.push({ id: 's3-ae-dead', name: 'Dead', statuses: new Set(['dead']) });
	combatant.defeated = true;

	await env.flushTimers();

	// Desperate effect and keep-quickened remain; Prone, Dying, auto-Wounded, and Dead are all gone
	assert.equal(boss.items.some((i) => ['prone', 'dying', 'wounded', 'dead'].includes(i.slug)), false);
	assert.equal(boss.items.some((i) => i.flags?.[MODULE_ID]?.bossDesperation === true), true);
	assert.deepEqual(boss.effects.map((e) => e.id), ['keep-ae-aura']);
	assert.equal(boss.statuses.has('dead'), false);
	assert.equal(combatant.defeated, false);

	// Stage 3 -> Defeated: should NOT schedule cleanup and should keep Dead/defeated intact
	const timersBeforeDefeat = env.timers.length;
	boss.system.attributes.hp.value = 0;
	boss.statuses.add('dead');
	boss.effects.push({ id: 'final-dead', name: 'Dead', statuses: new Set(['dead']) });
	combatant.defeated = true;
	await env.emitUpdateActor(boss, { system: { attributes: { hp: { value: 0 } } } });

	assert.equal(env.api.getBossState(boss).defeated, true);
	assert.equal(env.timers.length, timersBeforeDefeat);
	await env.flushTimers();
	assert.equal(combatant.defeated, true);
	assert.equal(boss.statuses.has('dead'), true);
});
