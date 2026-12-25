const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');

function createHarness({ systemId = 'pf2e', withLibWrapper = true } = {}) {
	const source = fs.readFileSync(path.join(rootDir, 'module/force-field.js'), 'utf8')
		.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\n");

	const onceHooks = new Map();
	const onHooks = new Map();
	const calledHooks = [];
	const chatMessages = [];
	const libWrapperRegistrations = [];

	class ActorPF2e {
		constructor({ name = 'Hero', type = 'character', items = [] } = {}) {
			this.name = name;
			this.type = type;
			this.items = items;
		}
		async applyDamage(args) {
			this.lastAppliedDamage = {
				total: args.damage._total,
				instances: args.damage.instances.map((instance) => ({
					type: instance.type,
					total: instance._total,
				})),
			};
			return 'base-applied';
		}
	}

	class CharacterPF2e extends ActorPF2e {}
	class NPCPF2e extends ActorPF2e {}
	class HazardPF2e extends ActorPF2e {}

	const CONFIG = {
		Actor: {
			documentClass: ActorPF2e,
		},
		PF2E: {
			Actor: {
				documentClasses: {
					character: CharacterPF2e,
					npc: NPCPF2e,
					hazard: HazardPF2e,
				},
			},
		},
	};

	function resolveTarget(targetPath) {
		const parts = targetPath.split('.');
		const prop = parts.pop();
		let obj = { CONFIG };
		for (const part of parts) obj = obj[part];
		return { obj, prop };
	}

	const libWrapper = withLibWrapper ? {
		register(moduleId, target, fn, type) {
			libWrapperRegistrations.push({ moduleId, target, fn, type });
			const { obj, prop } = resolveTarget(target);
			const next = obj[prop];
			obj[prop] = function (...args) {
				const boundNext = (...innerArgs) => next.apply(this, innerArgs);
				return fn.call(this, boundNext, ...args);
			};
		},
	} : undefined;

	const context = vm.createContext({
		console,
		Map,
		Set,
		Number,
		Math,
		Array,
		Object,
		Symbol,
		CONFIG,
		libWrapper,
		game: {
			system: { id: systemId },
			user: { id: 'gm-1', isGM: true },
			users: Object.assign([{ id: 'gm-1', isGM: true }], { activeGM: { id: 'gm-1' } }),
		},
		ChatMessage: {
			getSpeaker: ({ actor }) => ({ alias: actor.name }),
			create: async (data) => {
				chatMessages.push(data);
				return data;
			},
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
			callAll(name, payload) {
				calledHooks.push({ name, payload });
			},
		},
		fromUuidSync: () => null,
	});
	context.globalThis = context;

	vm.runInContext(source, context, { filename: 'module/force-field.js' });

	return {
		ActorPF2e,
		CharacterPF2e,
		NPCPF2e,
		HazardPF2e,
		CONFIG,
		libWrapper,
		libWrapperRegistrations,
		onceHooks,
		calledHooks,
		chatMessages,
		runReady() {
			for (const fn of onceHooks.get('ready') ?? []) fn();
		},
	};
}

function createForceFieldEffect(value = 6) {
	const flags = {};
	const effect = {
		type: 'effect',
		slug: 'effect-force-field',
		system: { badge: { value, max: 6 } },
		getFlag(_moduleId, key) {
			return flags[key];
		},
		async setFlag(_moduleId, key, val) {
			flags[key] = val;
		},
		async update(data) {
			if ('system.badge.value' in data) {
				this.system.badge.value = data['system.badge.value'];
			}
		},
	};
	return effect;
}

test('libWrapper: registers on CONFIG.Actor.documentClass.prototype.applyDamage and chains with later wrappers like pf2e-guarder', async () => {
	const harness = createHarness({ systemId: 'pf2e', withLibWrapper: true });
	harness.runReady();

	assert.equal(harness.libWrapperRegistrations.length, 1);
	assert.equal(harness.libWrapperRegistrations[0].target, 'CONFIG.Actor.documentClass.prototype.applyDamage');
	assert.equal(harness.libWrapperRegistrations[0].type, 'WRAPPER');
	assert.equal(Object.prototype.hasOwnProperty.call(harness.CharacterPF2e.prototype, 'applyDamage'), false);
	assert.equal(Object.prototype.hasOwnProperty.call(harness.NPCPF2e.prototype, 'applyDamage'), false);
	assert.equal(Object.prototype.hasOwnProperty.call(harness.HazardPF2e.prototype, 'applyDamage'), false);

	// Simulate pf2e-guarder registering on CONFIG.Actor.documentClass.prototype.applyDamage later in ready
	const guarderCalls = [];
	harness.libWrapper.register('pf2e-guarder', 'CONFIG.Actor.documentClass.prototype.applyDamage', async function (wrapped, ...args) {
		guarderCalls.push({ actor: this.name, totalBefore: args[0].damage._total });
		return wrapped(...args);
	}, 'WRAPPER');

	// Character without a force field must still pass through pf2e-guarder
	const plainPc = new harness.CharacterPF2e({ name: 'Valeros', type: 'character', items: [] });
	const plainArgs = { damage: { _total: 10, instances: [{ type: 'slashing', _total: 10 }] } };
	const plainResult = await plainPc.applyDamage(plainArgs);
	assert.equal(plainResult, 'base-applied');
	assert.equal(guarderCalls.length, 1);
	assert.deepEqual(guarderCalls[0], { actor: 'Valeros', totalBefore: 10 });
	assert.equal(plainPc.lastAppliedDamage.total, 10);

	// Character with a force field absorbs 6 of 10 damage, chains with pf2e-guarder, and restores original damage totals
	const effect = createForceFieldEffect(6);
	const shieldedPc = new harness.CharacterPF2e({ name: 'Navasi', type: 'character', items: [effect] });
	effect.parent = shieldedPc;
	const shieldArgs = { damage: { _total: 10, instances: [{ type: 'fire', _total: 10 }] } };
	const shieldResult = await shieldedPc.applyDamage(shieldArgs);
	assert.equal(shieldResult, 'base-applied');
	assert.equal(guarderCalls.length, 2);
	assert.equal(effect.system.badge.value, 0);
	assert.equal(shieldedPc.lastAppliedDamage.total, 4);
	assert.equal(shieldArgs.damage._total, 10);
	assert.equal(shieldArgs.damage.instances[0]._total, 10);
	assert.equal(harness.chatMessages.length, 1);
	assert.match(harness.chatMessages[0].content, /absorbed 6 damage; 4 damage reached Navasi/);
});

test('fallback without libWrapper: wraps base Actor prototype and chains with later base-class wrappers', async () => {
	const harness = createHarness({ systemId: 'sf2e', withLibWrapper: false });
	harness.runReady();

	assert.equal(Object.prototype.hasOwnProperty.call(harness.CharacterPF2e.prototype, 'applyDamage'), false);

	const guarderCalls = [];
	const prev = harness.CONFIG.Actor.documentClass.prototype.applyDamage;
	harness.CONFIG.Actor.documentClass.prototype.applyDamage = async function (args) {
		guarderCalls.push(this.name);
		return prev.call(this, args);
	};

	const effect = createForceFieldEffect(6);
	const pc = new harness.CharacterPF2e({ name: 'Obozaya', type: 'character', items: [effect] });
	effect.parent = pc;
	const args = { damage: { _total: 8, instances: [{ type: 'piercing', _total: 8 }] } };
	await pc.applyDamage(args);

	assert.deepEqual(guarderCalls, ['Obozaya']);
	assert.equal(effect.system.badge.value, 0);
	assert.equal(pc.lastAppliedDamage.total, 2);
});

test('skips installation on unsupported systems (dnd5e) and skips unsupported actor types', async () => {
	const dndHarness = createHarness({ systemId: 'dnd5e', withLibWrapper: true });
	dndHarness.runReady();
	assert.equal(dndHarness.libWrapperRegistrations.length, 0);

	const pf2eHarness = createHarness({ systemId: 'pf2e', withLibWrapper: true });
	pf2eHarness.runReady();
	const effect = createForceFieldEffect(6);
	const party = new pf2eHarness.ActorPF2e({ name: 'Party', type: 'party', items: [effect] });
	effect.parent = party;
	const args = { damage: { _total: 10, instances: [{ type: 'fire', _total: 10 }] } };
	await party.applyDamage(args);
	assert.equal(effect.system.badge.value, 6);
	assert.equal(party.lastAppliedDamage.total, 10);
});
