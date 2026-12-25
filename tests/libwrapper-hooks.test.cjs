const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');

function makeLibWrapper(rootObj, registrations) {
	return {
		register(moduleId, target, fn, type) {
			registrations.push({ moduleId, target, fn, type });
			const parts = target.split('.');
			const prop = parts.pop();
			let obj = rootObj;
			for (const part of parts) obj = obj[part];
			const next = obj[prop];
			obj[prop] = function (...args) {
				const boundNext = (...innerArgs) => next.apply(this, innerArgs);
				return fn.call(this, boundNext, ...args);
			};
		},
	};
}

function loadModule(relPath, { systemId = 'pf2e', withLibWrapper = true, CONFIG }) {
	const source = fs.readFileSync(path.join(rootDir, relPath), 'utf8')
		.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\nfunction getSetting() { return false; }\n");

	const onceHooks = new Map();
	const onHooks = new Map();
	const registrations = [];
	const libWrapper = withLibWrapper ? makeLibWrapper({ CONFIG }, registrations) : undefined;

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
		canvas: {
			effects: { visionSources: new Map() },
			tokens: { placeables: [] },
			grid: { size: 100 },
		},
		game: {
			system: { id: systemId },
			user: { id: 'gm-1', isGM: true },
			packs: [],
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
		},
	});
	context.globalThis = context;

	vm.runInContext(source, context, { filename: relPath });

	return {
		registrations,
		libWrapper,
		runSetup() {
			for (const fn of onceHooks.get('setup') ?? []) fn();
		},
	};
}

test('enhanced-vision.js uses libWrapper on CONFIG.Token.objectClass.prototype.initializeVisionSource and falls back cleanly', () => {
	class TokenWithLib {
		initializeVisionSource(options = {}) {
			this.baseCalledWith = options;
			return 'vision-ok';
		}
	}
	const configWithLib = { Token: { objectClass: TokenWithLib } };
	const withLib = loadModule('module/enhanced-vision.js', { withLibWrapper: true, CONFIG: configWithLib });
	withLib.runSetup();

	assert.equal(withLib.registrations.length, 1);
	assert.equal(withLib.registrations[0].target, 'CONFIG.Token.objectClass.prototype.initializeVisionSource');
	assert.equal(withLib.registrations[0].type, 'WRAPPER');

	const otherCalls = [];
	withLib.libWrapper.register('other-vision-mod', 'CONFIG.Token.objectClass.prototype.initializeVisionSource', function (wrapped, ...args) {
		otherCalls.push(args[0]);
		return wrapped(...args);
	}, 'WRAPPER');

	const token = new TokenWithLib();
	assert.equal(token.initializeVisionSource({ deleted: false }), 'vision-ok');
	assert.deepEqual(otherCalls, [{ deleted: false }]);
	assert.deepEqual(token.baseCalledWith, { deleted: false });

	// Fallback without libWrapper
	class TokenNoLib {
		initializeVisionSource(options = {}) {
			this.baseCalledWith = options;
			return 'vision-fallback';
		}
	}
	const configNoLib = { Token: { objectClass: TokenNoLib } };
	const noLib = loadModule('module/enhanced-vision.js', { withLibWrapper: false, CONFIG: configNoLib });
	noLib.runSetup();

	const token2 = new TokenNoLib();
	assert.equal(token2.initializeVisionSource({ deleted: true }), 'vision-fallback');
	assert.deepEqual(token2.baseCalledWith, { deleted: true });
});

test('dragon-color-randomization.js uses libWrapper for V14 applyActiveEffects and V13 prepareBaseData', () => {
	// V14 path: applyActiveEffects
	class TokenDocV14 {
		constructor() {
			this._source = { flags: { 'pf2-david-music-control': { dragonColorRandomizationImage: 'art.webp' } } };
			this.actor = {
				tokenActiveEffectChanges: {
					initial: [
						{ key: 'texture.src', value: 'override.webp' },
						{ key: 'ring.subject.texture', value: 'ring.webp' },
						{ key: 'sight.range', value: 60 },
					],
				},
			};
		}
		applyActiveEffects(phase) {
			this.seenKeys = this.actor.tokenActiveEffectChanges[phase].map((c) => c.key);
			return 'v14-ok';
		}
	}
	const v14Config = { Token: { documentClass: TokenDocV14 } };
	const v14 = loadModule('module/dragon-color-randomization.js', { withLibWrapper: true, CONFIG: v14Config });
	v14.runSetup();

	assert.equal(v14.registrations.length, 1);
	assert.equal(v14.registrations[0].target, 'CONFIG.Token.documentClass.prototype.applyActiveEffects');
	assert.equal(v14.registrations[0].type, 'WRAPPER');

	const doc14 = new TokenDocV14();
	assert.equal(doc14.applyActiveEffects('initial'), 'v14-ok');
	assert.deepEqual(doc14.seenKeys, ['sight.range']);
	assert.equal(doc14.actor.tokenActiveEffectChanges.initial.length, 3);

	// V13 path: prepareBaseData (both with libWrapper and fallback)
	for (const withLibWrapper of [true, false]) {
		class TokenDocV13 {
			constructor() {
				this._source = { flags: { 'pf2-david-music-control': { dragonColorRandomizationImage: 'art.webp' } } };
				this.actor = {
					synthetics: {
						tokenOverrides: {
							texture: { src: 'override.webp' },
							ring: { enabled: true },
							alpha: 0.5,
						},
					},
				};
			}
			prepareBaseData() {
				this.seenOverrides = { ...this.actor.synthetics.tokenOverrides };
				return 'v13-ok';
			}
		}
		const v13Config = { Token: { documentClass: TokenDocV13 } };
		const v13 = loadModule('module/dragon-color-randomization.js', { withLibWrapper, CONFIG: v13Config });
		v13.runSetup();

		if (withLibWrapper) {
			assert.equal(v13.registrations.length, 1);
			assert.equal(v13.registrations[0].target, 'CONFIG.Token.documentClass.prototype.prepareBaseData');
			assert.equal(v13.registrations[0].type, 'WRAPPER');
		}
		const doc13 = new TokenDocV13();
		assert.equal(doc13.prepareBaseData(), 'v13-ok');
		assert.deepEqual(doc13.seenOverrides, { alpha: 0.5 });
		assert.deepEqual(Object.keys(doc13.actor.synthetics.tokenOverrides).sort(), ['alpha', 'ring', 'texture']);
	}
});
