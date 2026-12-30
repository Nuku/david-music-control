const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');

function makeMatcher(predicateFn) {
	return (statements) => {
		const set = statements instanceof Set ? statements : new Set(statements);
		return Boolean(predicateFn(set));
	};
}

function makeImmunity(type, predicateFn, { label = type, exceptions = [] } = {}) {
	return {
		type,
		label,
		typeLabel: label,
		applicationLabel: label,
		exceptions,
		test: makeMatcher(predicateFn),
	};
}

function makeWeakness(type, value, predicateFn, { label = type, applyOnce = false } = {}) {
	return {
		type,
		value,
		label,
		typeLabel: label,
		applicationLabel: label,
		applyOnce,
		test: makeMatcher(predicateFn),
	};
}

function makeResistance(type, value, predicateFn, { label = type, exceptions = [], doubleVsFn = null } = {}) {
	return {
		type,
		value,
		label,
		typeLabel: label,
		applicationLabel: label,
		exceptions,
		test: makeMatcher(predicateFn),
		getDoubledValue(statements) {
			if (!doubleVsFn) return value;
			const set = statements instanceof Set ? statements : new Set(statements);
			return doubleVsFn(set) ? value * 2 : value;
		},
	};
}

function makeInstance({
	type,
	total,
	materials = [],
	traits = [],
	magical = false,
	persistent = false,
	evaluatePersistent = false,
	critImmuneTotal = null,
	precision = 0,
	splash = 0,
	formula = '1d6',
}) {
	const physical = new Set(['bludgeoning', 'piercing', 'slashing', 'bleed']);
	const energy = new Set(['acid', 'cold', 'electricity', 'fire', 'force', 'sonic', 'vitality', 'void', 'plasma', 'radiation']);
	const formalDescription = new Set(['damage', `damage:type:${type}`]);
	if (physical.has(type)) formalDescription.add('damage:category:physical');
	if (energy.has(type)) formalDescription.add('damage:category:energy');
	for (const mat of materials) formalDescription.add(`damage:material:${mat}`);
	for (const trait of traits) formalDescription.add(`item:trait:${trait}`);
	if (magical) formalDescription.add('item:magical');
	if (persistent) formalDescription.add('damage:category:persistent');

	return {
		type,
		_total: total,
		get total() {
			return this._total;
		},
		formalDescription,
		persistent,
		options: { evaluatePersistent },
		critImmuneTotal: critImmuneTotal ?? total,
		head: { expression: formula },
		componentTotal(component) {
			if (component === 'precision') return precision;
			if (component === 'splash') return splash;
			return 0;
		},
	};
}

function makeDamageRoll(instances, options = {}) {
	const roll = {
		instances,
		options,
		_total: instances.reduce((sum, i) => sum + (i.persistent && !i.options?.evaluatePersistent ? 0 : i.total), 0),
		get total() {
			return this._total;
		},
		materials: new Set(instances.flatMap((i) => [...i.formalDescription].filter((s) => s.startsWith('damage:material:')).map((s) => s.slice('damage:material:'.length)))),
	};
	return roll;
}

function createHarness({ systemId = 'pf2e', enabled = true, withLibWrapper = true, withForceField = false, iwrEnabled = true } = {}) {
	const errataSource = `(() => {\n${fs.readFileSync(path.join(rootDir, 'module/errata-resistance.js'), 'utf8')
		.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\n")
		.replace(/^export \{[\s\S]*?\};\r?\n?/gm, 'globalThis.__errataExports = { applyErrataIWR, solveMaximumWeightMatching, injectApplicationsIntoDamageContent, injectPersistentIntoDamageContent };\n')}\n})();`;

	const forceFieldSource = withForceField
		? `(() => {\n${fs.readFileSync(path.join(rootDir, 'module/force-field.js'), 'utf8')
			.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\n")}\n})();`
		: null;

	const onceHooks = new Map();
	const onHooks = new Map();
	const libWrapperRegistrations = [];
	const createdMessages = [];
	const settingsStore = new Map([['enableErrataResistance', enabled]]);

	class ActorPF2e {
		constructor({
			uuid = 'Actor.1',
			name = 'Target',
			type = 'npc',
			hasPlayerOwner = false,
			isDead = false,
			hitPoints = { value: 100, max: 100 },
			immunities = [],
			weaknesses = [],
			resistances = [],
			items = [],
			unaffectedTypes = [],
		} = {}) {
			this.uuid = uuid;
			this.name = name;
			this.type = type;
			this.hasPlayerOwner = hasPlayerOwner;
			this.isDead = isDead;
			this.hitPoints = hitPoints;
			this.attributes = { immunities, weaknesses, resistances };
			this.items = items;
			this._unaffectedTypes = new Set(unaffectedTypes);
			this.createdItems = [];
		}

		isAffectedBy(damageType) {
			return !this._unaffectedTypes.has(damageType);
		}

		async createEmbeddedDocuments(type, docs) {
			const created = docs.map((doc, idx) => ({ ...doc, id: `cond-${idx + 1}` }));
			this.createdItems.push(...created);
			return created;
		}

		async applyDamage(args) {
			this.lastCoreCall = {
				skipIWR: Boolean(args.skipIWR),
				damageTotal: typeof args.damage === 'number' ? args.damage : args.damage.total,
			};
			const existingHardness = this._simulateHardness
				? `<span class="iwr" data-visibility="gm" data-applications="[{&quot;category&quot;:&quot;reduction&quot;,&quot;type&quot;:&quot;Hardness&quot;,&quot;adjustment&quot;:-5}]"><i class="fa-solid fa-circle-info small"></i></span>`
				: '';
			const message = {
				content: `<section class="damage-taken"><span class="statements">${this.name} takes ${this.lastCoreCall.damageTotal} damage.</span>${existingHardness}</section>`,
				flags: {
					[systemId]: {
						appliedDamage: this.lastCoreCall.damageTotal > 0 ? { uuid: this.uuid, persistent: [], updates: [] } : null,
						context: { type: 'damage-taken' },
					},
				},
				updateSource(updates) {
					if ('content' in updates) this.content = updates.content;
					for (const [key, value] of Object.entries(updates)) {
						if (key === `flags.${systemId}.appliedDamage.persistent`) {
							this.flags[systemId].appliedDamage.persistent = value;
						} else if (key === `flags.${systemId}.appliedDamage`) {
							this.flags[systemId].appliedDamage = value;
						}
					}
				},
			};
			for (const fn of onHooks.get('preCreateChatMessage') ?? []) fn(message);
			createdMessages.push(message);
			return this;
		}
	}

	const CONFIG = {
		Actor: { documentClass: ActorPF2e },
		PF2E: {
			effectTraits: { fire: 'Fire', water: 'Water', magical: 'Magical' },
			immunityTypes: { fire: 'Fire', piercing: 'Piercing', bludgeoning: 'Bludgeoning', nonlethal: 'Nonlethal' },
			weaknessTypes: { fire: 'Fire', slashing: 'Slashing', 'cold-iron': 'Cold Iron', water: 'Water' },
			resistanceTypes: {
				fire: 'Fire',
				slashing: 'Slashing',
				piercing: 'Piercing',
				bludgeoning: 'Bludgeoning',
				physical: 'Physical',
				'all-damage': 'All Damage',
			},
		},
		SF2E: {
			effectTraits: { fire: 'Fire', water: 'Water', magical: 'Magical' },
			immunityTypes: { fire: 'Fire', piercing: 'Piercing', bludgeoning: 'Bludgeoning' },
			weaknessTypes: { fire: 'Fire', slashing: 'Slashing', 'cold-iron': 'Cold Iron' },
			resistanceTypes: { fire: 'Fire', slashing: 'Slashing', physical: 'Physical', 'all-damage': 'All Damage' },
		},
	};

	const libWrapper = withLibWrapper ? {
		register(moduleId, target, fn, type) {
			if (libWrapperRegistrations.some((r) => r.moduleId === moduleId && r.target === target)) {
				throw new Error(`Duplicate libWrapper registration for ${moduleId}:${target}`);
			}
			libWrapperRegistrations.push({ moduleId, target, fn, type });
			const parts = target.split('.');
			const prop = parts.pop();
			let obj = { CONFIG };
			for (const part of parts) obj = obj[part];
			const next = obj[prop];
			obj[prop] = function (...args) {
				const boundNext = (...innerArgs) => next.apply(this, innerArgs);
				return fn.call(this, boundNext, ...args);
			};
		},
	} : undefined;

	const conditionManager = {
		getCondition(slug) {
			return {
				toObject() {
					return { type: 'condition', slug, system: {} };
				},
			};
		},
	};

	const context = vm.createContext({
		console,
		Map,
		Set,
		Number,
		Math,
		Array,
		Object,
		Symbol,
		JSON,
		CONFIG,
		libWrapper,
		ChatMessage: {
			getSpeaker: ({ actor }) => ({ alias: actor?.name ?? '' }),
			create: async (data) => {
				createdMessages.push(data);
				return data;
			},
		},
		game: {
			system: { id: systemId },
			[systemId]: {
				settings: { iwr: iwrEnabled },
				ConditionManager: conditionManager,
			},
			pf2e: {
				settings: { iwr: iwrEnabled },
				ConditionManager: conditionManager,
			},
			i18n: { localize: (k) => k },
			settings: {
				get(_moduleId, key) {
					return settingsStore.get(key);
				},
			},
			user: { id: 'gm-1', isGM: true },
			users: Object.assign([{ id: 'gm-1', isGM: true }], { activeGM: { id: 'gm-1' } }),
		},
		Hooks: {
			once(name, fn) {
				if (!onceHooks.has(name)) onceHooks.set(name, []);
				onceHooks.get(name).push(fn);
			},
			on(name, fn) {
				if (!onHooks.has(name)) onHooks.set(name, []);
				onHooks.get(name).push(fn);
			},
			callAll() {},
		},
		fromUuidSync: () => null,
	});
	context.globalThis = context;

	if (forceFieldSource) {
		vm.runInContext(forceFieldSource, context, { filename: 'module/force-field.js' });
	}
	vm.runInContext(errataSource, context, { filename: 'module/errata-resistance.js' });

	return {
		ActorPF2e,
		libWrapperRegistrations,
		createdMessages,
		settingsStore,
		exports: context.__errataExports,
		runReady() {
			for (const fn of onceHooks.get('ready') ?? []) fn();
		},
	};
}

test('errata weakness example: flaming cold iron battle axe + extra fire spell applies all 3 weaknesses, fire only once', () => {
	const harness = createHarness();
	const actor = new harness.ActorPF2e({
		weaknesses: [
			makeWeakness('cold-iron', 5, (s) => s.has('damage:material:cold-iron'), { label: 'Cold Iron' }),
			makeWeakness('fire', 5, (s) => s.has('damage:type:fire'), { label: 'Fire' }),
			makeWeakness('slashing', 5, (s) => s.has('damage:type:slashing'), { label: 'Slashing' }),
		],
	});
	const roll = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 10, materials: ['cold-iron'] }),
		makeInstance({ type: 'fire', total: 4 }),
		makeInstance({ type: 'fire', total: 3 }),
	]);

	const result = harness.exports.applyErrataIWR(actor, roll, new Set());
	assert.equal(result.finalDamage, 10 + 4 + 3 + 5 + 5 + 5);
	assert.deepEqual(
		JSON.parse(JSON.stringify(result.applications.map((a) => ({ category: a.category, type: a.type, adjustment: a.adjustment })))),
		[
			{ category: 'weakness', type: 'Cold Iron', adjustment: 5 },
			{ category: 'weakness', type: 'Fire', adjustment: 5 },
			{ category: 'weakness', type: 'Slashing', adjustment: 5 },
		],
	);
});

test('weakness applies before resistance on the same damage source', () => {
	const harness = createHarness();
	const actor = new harness.ActorPF2e({
		weaknesses: [
			makeWeakness('cold-iron', 5, (s) => s.has('damage:material:cold-iron'), { label: 'Cold Iron' }),
		],
		resistances: [
			makeResistance('slashing', 10, (s) => s.has('damage:type:slashing'), { label: 'Slashing' }),
		],
	});

	// 4 slashing (cold-iron) + 5 weakness = 9 -> reduced by 10 slashing resistance to 0
	const rollZero = makeDamageRoll([makeInstance({ type: 'slashing', total: 4, materials: ['cold-iron'] })]);
	const resZero = harness.exports.applyErrataIWR(actor, rollZero, new Set());
	assert.equal(resZero.finalDamage, 0);

	// 8 slashing (cold-iron) + 5 weakness = 13 -> reduced by 10 slashing resistance to 3
	const rollThree = makeDamageRoll([makeInstance({ type: 'slashing', total: 8, materials: ['cold-iron'] })]);
	const resThree = harness.exports.applyErrataIWR(actor, rollThree, new Set());
	assert.equal(resThree.finalDamage, 3);
});

test('resistance to all damage or physical damage applies only once, choosing the most beneficial damage type', () => {
	const harness = createHarness();
	const allResActor = new harness.ActorPF2e({
		resistances: [
			makeResistance('all-damage', 5, (s) => s.has('damage'), { label: 'All Damage' }),
		],
	});
	const flamingHit = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 3 }),
		makeInstance({ type: 'fire', total: 10 }),
	]);
	const allResResult = harness.exports.applyErrataIWR(allResActor, flamingHit, new Set());
	assert.equal(allResResult.finalDamage, 8);
	assert.equal(allResResult.applications.length, 1);
	assert.equal(allResResult.applications[0].adjustment, -5);

	const physResActor = new harness.ActorPF2e({
		resistances: [
			makeResistance('physical', 5, (s) => s.has('damage:category:physical'), { label: 'Physical' }),
		],
	});
	const dualPhysical = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 3 }),
		makeInstance({ type: 'piercing', total: 10 }),
	]);
	const physResResult = harness.exports.applyErrataIWR(physResActor, dualPhysical, new Set());
	assert.equal(physResResult.finalDamage, 8);
	assert.equal(physResResult.applications.length, 1);
	assert.equal(physResResult.applications[0].adjustment, -5);
});

test('optimal resistance matching pairs specific and broad resistances across damage types without stacking on one type', () => {
	const harness = createHarness();
	const actor = new harness.ActorPF2e({
		resistances: [
			makeResistance('slashing', 5, (s) => s.has('damage:type:slashing'), { label: 'Slashing' }),
			makeResistance('all-damage', 8, (s) => s.has('damage'), { label: 'All Damage' }),
		],
	});

	// Multi-type hit: Slashing 5 -> slashing (-5), All Damage 8 -> fire (-8) = -13 total
	const multiHit = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 10 }),
		makeInstance({ type: 'fire', total: 10 }),
	]);
	const multiRes = harness.exports.applyErrataIWR(actor, multiHit, new Set());
	assert.equal(multiRes.finalDamage, 7);
	assert.equal(multiRes.applications.reduce((sum, a) => sum + a.adjustment, 0), -13);

	// Single-type hit: only highest resistance (-8) applies to slashing
	const singleHit = makeDamageRoll([makeInstance({ type: 'slashing', total: 10 })]);
	const singleRes = harness.exports.applyErrataIWR(actor, singleHit, new Set());
	assert.equal(singleRes.finalDamage, 2);
	assert.equal(singleRes.applications.length, 1);
	assert.equal(singleRes.applications[0].adjustment, -8);
});

test('multiple instances of the same damage type share one resistance application up to its cap', () => {
	const harness = createHarness();
	const actorHigh = new harness.ActorPF2e({
		resistances: [makeResistance('fire', 10, (s) => s.has('damage:type:fire'), { label: 'Fire' })],
	});
	const actorMid = new harness.ActorPF2e({
		resistances: [makeResistance('fire', 5, (s) => s.has('damage:type:fire'), { label: 'Fire' })],
	});
	const twoFires = makeDamageRoll([
		makeInstance({ type: 'fire', total: 4 }),
		makeInstance({ type: 'fire', total: 3 }),
	]);

	assert.equal(harness.exports.applyErrataIWR(actorHigh, twoFires, new Set()).finalDamage, 0);
	assert.equal(harness.exports.applyErrataIWR(actorMid, twoFires, new Set()).finalDamage, 2);
});

test('resistance exceptions and doubleVs are respected when choosing optimal assignment', () => {
	const harness = createHarness();
	const silverExceptionActor = new harness.ActorPF2e({
		resistances: [
			makeResistance(
				'physical',
				10,
				(s) => s.has('damage:category:physical') && !s.has('damage:material:silver'),
				{ label: 'Physical (except silver)', exceptions: ['silver'] },
			),
		],
	});
	const mixedSilver = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 8, materials: ['silver'] }),
		makeInstance({ type: 'piercing', total: 6 }),
	]);
	assert.equal(harness.exports.applyErrataIWR(silverExceptionActor, mixedSilver, new Set()).finalDamage, 8);

	const doubleVsActor = new harness.ActorPF2e({
		resistances: [
			makeResistance('all-damage', 5, (s) => s.has('damage'), {
				label: 'All Damage (double vs non-magical)',
				doubleVsFn: (s) => !s.has('item:magical'),
			}),
		],
	});
	const mixedMagic = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 10, magical: false }),
		makeInstance({ type: 'fire', total: 10, magical: true }),
	]);
	const res = harness.exports.applyErrataIWR(doubleVsActor, mixedMagic, new Set());
	assert.equal(res.finalDamage, 10);
	assert.equal(res.applications[0].adjustment, -10);
});

test('immunities negate damage, prevent type weaknesses, handle nonlethal and crit immunity, and preserve applyOnce weaknesses', () => {
	const harness = createHarness();
	const actor = new harness.ActorPF2e({
		immunities: [
			makeImmunity('fire', (s) => s.has('damage:type:fire'), { label: 'Fire' }),
			makeImmunity('nonlethal', (s) => s.has('item:trait:nonlethal'), { label: 'Nonlethal' }),
			makeImmunity('critical-hits', (s) => s.has('damage'), { label: 'Critical Hits' }),
		],
		weaknesses: [
			makeWeakness('fire', 5, (s) => s.has('damage:type:fire'), { label: 'Fire' }),
			makeWeakness('water', 5, (s) => s.has('item:trait:water'), { label: 'Water', applyOnce: true }),
		],
	});

	// Fire immunity blocks fire damage AND fire weakness, while water applyOnce weakness still triggers
	const steamSpell = makeDamageRoll([makeInstance({ type: 'fire', total: 8, traits: ['water'] })]);
	assert.equal(harness.exports.applyErrataIWR(actor, steamSpell, new Set()).finalDamage, 5);

	// Nonlethal immunity blocks all damage from nonlethal attack
	const nonlethalStrike = makeDamageRoll([makeInstance({ type: 'bludgeoning', total: 12 })]);
	assert.equal(harness.exports.applyErrataIWR(actor, nonlethalStrike, new Set(['item:trait:nonlethal'])).finalDamage, 0);

	// Critical hit immunity undoubles crit total
	const critHit = makeDamageRoll(
		[makeInstance({ type: 'slashing', total: 20, critImmuneTotal: 10 })],
		{ degreeOfSuccess: 3 },
	);
	assert.equal(harness.exports.applyErrataIWR(actor, critHit, new Set()).finalDamage, 10);
});

test('concussive resistance redirection and ignored resistances behave like core PF2e', () => {
	const harness = createHarness();
	const actor = new harness.ActorPF2e({
		resistances: [
			makeResistance('piercing', 10, (s) => s.has('damage:type:piercing'), { label: 'Piercing' }),
			makeResistance('bludgeoning', 4, (s) => s.has('damage:type:bludgeoning'), { label: 'Bludgeoning' }),
		],
	});
	const concussiveRoll = makeDamageRoll(
		[makeInstance({ type: 'piercing', total: 10 })],
		{ bypass: { immunity: { redirect: [] }, resistance: { ignore: [], redirect: [{ from: 'piercing', to: 'bludgeoning' }] } } },
	);
	const res = harness.exports.applyErrataIWR(actor, concussiveRoll, new Set());
	assert.equal(res.finalDamage, 6);
	assert.equal(res.applications[0].redirect, 'Bludgeoning');

	const ignoredRoll = makeDamageRoll(
		[makeInstance({ type: 'piercing', total: 10 })],
		{ bypass: { immunity: { redirect: [] }, resistance: { ignore: [{ type: 'piercing', max: Infinity }], redirect: [] } } },
	);
	const ignoredRes = harness.exports.applyErrataIWR(actor, ignoredRoll, new Set());
	assert.equal(ignoredRes.finalDamage, 10);
	assert.equal(ignoredRes.applications[0].ignored, true);
	assert.equal(ignoredRes.applications[0].adjustment, 0);
});

test('applyDamage wrapper injects IWR tooltip (merging with hardness), applies persistent damage, and restores roll total', async () => {
	const harness = createHarness({ systemId: 'sf2e', enabled: true, withLibWrapper: true });
	harness.runReady();

	const actor = new harness.ActorPF2e({
		uuid: 'Actor.target-1',
		resistances: [makeResistance('all-damage', 5, (s) => s.has('damage'), { label: 'All Damage' })],
	});
	actor._simulateHardness = true;

	const roll = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 10 }),
		makeInstance({ type: 'fire', total: 4 }),
		makeInstance({ type: 'fire', total: 0, persistent: true, formula: '1d6' }),
	]);
	assert.equal(roll.total, 14);

	await actor.applyDamage({ damage: roll, rollOptions: new Set(['origin:action:trait:fire']) });

	// Core applyDamage received skipIWR: true and finalDamage = 9 (14 - 5)
	assert.equal(actor.lastCoreCall.skipIWR, true);
	assert.equal(actor.lastCoreCall.damageTotal, 9);
	// Original roll total restored
	assert.equal(roll.total, 14);
	// Persistent condition created
	assert.equal(actor.createdItems.length, 1);
	assert.equal(actor.createdItems[0].system.persistent.damageType, 'fire');
	// Chat message contains merged IWR applications (Resistance + Hardness) and persistent section + undo ids
	assert.equal(harness.createdMessages.length, 1);
	const msg = harness.createdMessages[0];
	assert.match(msg.content, /All Damage/);
	assert.match(msg.content, /Hardness/);
	assert.match(msg.content, /Persistent Damage/);
	assert.deepEqual(Array.from(msg.flags.sf2e.appliedDamage.persistent), ['cond-1']);
});

test('coexists with force-field.js via a single libWrapper registration and runs force field before errata resistance', async () => {
	const harness = createHarness({ systemId: 'pf2e', enabled: true, withLibWrapper: true, withForceField: true });
	harness.runReady();

	assert.equal(harness.libWrapperRegistrations.length, 1);
	assert.equal(harness.libWrapperRegistrations[0].target, 'CONFIG.Actor.documentClass.prototype.applyDamage');

	const forceField = {
		type: 'effect',
		slug: 'effect-force-field',
		system: { badge: { value: 6, max: 6 } },
		getFlag: () => 6,
		setFlag: async () => {},
		async update(data) {
			if ('system.badge.value' in data) this.system.badge.value = data['system.badge.value'];
		},
	};
	const actor = new harness.ActorPF2e({
		type: 'character',
		items: [forceField],
		resistances: [makeResistance('all-damage', 5, (s) => s.has('damage'), { label: 'All Damage' })],
	});
	forceField.parent = actor;

	// 10 slashing + 10 fire = 20 total -> Force Field absorbs 6 (leaving 4 slashing + 10 fire = 14)
	// -> Errata Resistance 5 all-damage applies once to fire (-5) -> 9 final damage!
	const roll = makeDamageRoll([
		makeInstance({ type: 'slashing', total: 10 }),
		makeInstance({ type: 'fire', total: 10 }),
	]);
	await actor.applyDamage({ damage: roll, rollOptions: new Set() });

	assert.equal(forceField.system.badge.value, 0);
	assert.equal(actor.lastCoreCall.skipIWR, true);
	assert.equal(actor.lastCoreCall.damageTotal, 9);
	assert.equal(roll.total, 20);
});

test('disabled setting and unsupported systems (dnd5e) leave applyDamage untouched', async () => {
	const disabledHarness = createHarness({ systemId: 'pf2e', enabled: false });
	disabledHarness.runReady();
	const actor = new disabledHarness.ActorPF2e({
		resistances: [makeResistance('all-damage', 5, (s) => s.has('damage'), { label: 'All Damage' })],
	});
	const roll = makeDamageRoll([makeInstance({ type: 'slashing', total: 10 })]);
	await actor.applyDamage({ damage: roll, rollOptions: new Set() });
	assert.equal(actor.lastCoreCall.skipIWR, false);
	assert.equal(actor.lastCoreCall.damageTotal, 10);

	const dndHarness = createHarness({ systemId: 'dnd5e', enabled: true });
	dndHarness.runReady();
	assert.equal(dndHarness.libWrapperRegistrations.length, 0);
});

test('settings.js registers enableErrataResistance as a GM-only PF2e/SF2e world boolean defaulting to false', () => {
	const source = fs.readFileSync(path.join(rootDir, 'module/settings.js'), 'utf8');
	assert.match(source, /enableErrataResistance:\s*\{[\s\S]*?name:\s*'Errata Resistance'[\s\S]*?scope:\s*'world'[\s\S]*?type:\s*Boolean[\s\S]*?default:\s*false/);
	assert.match(source, /gmOnlyKeys:\s*\[[^\]]*'enableErrataResistance'/);
});
