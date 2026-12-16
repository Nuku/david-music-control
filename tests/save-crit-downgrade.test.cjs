const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');

class FakeClassList {
	constructor(initial = []) {
		this.set = new Set(initial);
	}
	add(...names) {
		for (const name of names) this.set.add(name);
	}
	remove(...names) {
		for (const name of names) this.set.delete(name);
	}
	contains(name) {
		return this.set.has(name);
	}
}

class FakeElement {
	constructor(tagName, { dataset = {}, classes = [], textContent = '', attributes = {} } = {}) {
		this.tagName = tagName.toUpperCase();
		this.dataset = { ...dataset };
		this.classList = new FakeClassList(classes);
		this.textContent = textContent;
		this.attributes = new Map(Object.entries(attributes));
		this.children = [];
	}
	appendChild(child) {
		this.children.push(child);
		return child;
	}
	setAttribute(name, value) {
		this.attributes.set(name, String(value));
	}
	getAttribute(name) {
		return this.attributes.get(name) ?? null;
	}
	hasAttribute(name) {
		return this.attributes.has(name);
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	querySelectorAll(selector) {
		const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
		const results = [];
		const walk = (node) => {
			for (const child of node.children) {
				if (parts.some((sel) => matchesSimpleSelector(child, sel))) {
					results.push(child);
				}
				walk(child);
			}
		};
		walk(this);
		return results;
	}
}

function matchesSimpleSelector(el, selector) {
	const tokens = selector.split(/\s+/);
	const leaf = tokens[tokens.length - 1];
	const leafWithoutAttrs = leaf.replace(/\[[^\]]*\]/g, '');
	const tagMatch = leafWithoutAttrs.match(/^([a-zA-Z]+)/);
	if (tagMatch && el.tagName !== tagMatch[1].toUpperCase()) return false;
	for (const classMatch of leafWithoutAttrs.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
		if (!el.classList.contains(classMatch[1])) return false;
	}
	for (const attrMatch of leaf.matchAll(/\[data-([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
		const camelKey = attrMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
		if (!(camelKey in el.dataset)) return false;
		if (attrMatch[2] !== undefined && String(el.dataset[camelKey]) !== attrMatch[2]) return false;
	}
	return true;
}

function loadSaveCritDowngrade({ systemId = 'pf2e', enabled = true, existingEvents = {} } = {}) {
	const source = fs.readFileSync(path.join(rootDir, 'module/save-crit-downgrade.js'), 'utf8')
		.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\n")
		.replace(/^export function /gm, 'function ');

	const hooks = new Map();
	const events = {};
	for (const [name, list] of Object.entries(existingEvents)) {
		events[name] = [...list];
	}
	const onceListeners = [];
	const context = vm.createContext({
		HTMLElement: FakeElement,
		document: {
			createElement: (tag) => new FakeElement(tag),
		},
		foundry: {
			utils: {
				deepClone: (value) => structuredClone(value),
			},
		},
		game: {
			system: { id: systemId },
			settings: {
				get: (moduleId, key) => (moduleId === 'pf2-david-music-control' && key === 'downgradeSaveCritUpgrades' ? enabled : false),
			},
		},
		Hooks: {
			events,
			on: (name, cb) => {
				hooks.set(name, cb);
				if (!events[name]) events[name] = [];
				events[name].push({ hook: name, fn: cb });
			},
			once: (name, cb) => {
				onceListeners.push({ name, cb });
			},
		},
		console,
	});

	vm.runInContext(source, context);
	return { context, hooks, events, onceListeners };
}

for (const systemId of ['pf2e', 'sf2e']) {
	test(`${systemId}: Toolbelt rollSave downgrades feature Success -> Crit Success back to Success`, () => {
		const { hooks } = loadSaveCritDowngrade({ systemId, enabled: true });
		const rollSave = hooks.get('pf2e-toolbelt.rollSave');
		const data = {
			die: 12,
			value: 25,
			statistic: 'reflex',
			unadjustedOutcome: 'success',
			success: 'criticalSuccess',
			dosAdjustments: {
				success: { label: 'Evasion', amount: 1 },
			},
			notes: [],
		};
		const message = {
			flags: {
				'pf2e-toolbelt': {
					targetHelper: {
						saveVariants: {
							null: { basic: true, dc: 22, statistic: 'reflex', saves: {} },
						},
					},
				},
			},
		};

		rollSave({ data, message, target: { id: 'tok1' } });
		assert.equal(data.success, 'success');
		assert.equal(data.unadjustedOutcome, 'success');
		assert.equal(data.notes.length, 1);
		assert.match(data.notes[0].text, /Evasion downgraded.*quarter damage/i);
	});
}

test('Toolbelt rollSave preserves natural Critical Success (rolled DC+10 or nat 20 on raw Success)', () => {
	const { hooks } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });
	const rollSave = hooks.get('pf2e-toolbelt.rollSave');

	const highRoll = {
		die: 18,
		value: 35,
		statistic: 'reflex',
		unadjustedOutcome: 'criticalSuccess',
		success: 'criticalSuccess',
		dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
		notes: [],
	};
	rollSave({ data: highRoll, message: { flags: {} }, target: { id: 'tok1' } });
	assert.equal(highRoll.success, 'criticalSuccess');
	assert.equal(highRoll.notes.length, 0);

	const nat20OnSuccess = {
		die: 20,
		value: 24,
		statistic: 'reflex',
		unadjustedOutcome: 'criticalSuccess',
		success: 'criticalSuccess',
		dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
		notes: [],
	};
	rollSave({ data: nat20OnSuccess, message: { flags: {} }, target: { id: 'tok1' } });
	assert.equal(nat20OnSuccess.success, 'criticalSuccess');
	assert.equal(nat20OnSuccess.notes.length, 0);
});

test('Toolbelt rollSave leaves Critical Failure -> Failure upgrades (Greater Evasion) untouched', () => {
	const { hooks } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });
	const rollSave = hooks.get('pf2e-toolbelt.rollSave');
	const data = {
		die: 2,
		value: 10,
		statistic: 'reflex',
		unadjustedOutcome: 'criticalFailure',
		success: 'failure',
		dosAdjustments: {
			criticalFailure: { label: 'Greater Evasion', amount: 1 },
			success: { label: 'Greater Evasion', amount: 1 },
		},
		notes: [],
	};

	rollSave({ data, message: { flags: {} }, target: { id: 'tok1' } });
	assert.equal(data.success, 'failure');
	assert.equal(data.notes.length, 0);
});

test('Toolbelt rerollSave computes unadjustedOutcome and downgrades feature Success -> Crit Success', () => {
	const { hooks } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });
	const rerollSave = hooks.get('pf2e-toolbelt.rerollSave');
	const data = {
		die: 11,
		value: 24,
		statistic: 'will',
		unadjustedOutcome: null,
		success: 'criticalSuccess',
		dosAdjustments: { success: { label: 'Resolve', amount: 1 } },
		notes: [],
	};
	const rollMessageData = {
		context: {
			dc: { value: 22 },
			outcome: 'criticalSuccess',
		},
	};
	const message = {
		flags: {
			'pf2e-toolbelt': {
				targetHelper: {
					saveVariants: {
						null: { basic: false, dc: 22, statistic: 'will', saves: {} },
					},
				},
			},
		},
	};

	rerollSave({ data, message, target: { id: 'tok1' }, rollMessageData });
	assert.equal(data.unadjustedOutcome, 'success');
	assert.equal(data.success, 'success');
	assert.equal(rollMessageData.context.outcome, 'success');
	assert.match(data.notes[0].text, /Resolve downgraded.*Success outcome applies/i);
});

test('Toolbelt rerollSave preserves natural Critical Success on reroll', () => {
	const { hooks } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });
	const rerollSave = hooks.get('pf2e-toolbelt.rerollSave');
	const data = {
		die: 20,
		value: 25,
		statistic: 'will',
		unadjustedOutcome: null,
		success: 'criticalSuccess',
		dosAdjustments: { success: { label: 'Resolve', amount: 1 } },
		notes: [],
	};
	const rollMessageData = {
		context: {
			dc: { value: 22 },
			outcome: 'criticalSuccess',
		},
	};

	rerollSave({ data, message: { flags: {} }, target: { id: 'tok1' }, rollMessageData });
	assert.equal(data.unadjustedOutcome, 'criticalSuccess');
	assert.equal(data.success, 'criticalSuccess');
	assert.equal(rollMessageData.context.outcome, 'criticalSuccess');
});

test('applyQuarterDamageButtonsToRoot converts 0.5 button to 0.25 only for downgraded basic saves', () => {
	const { context } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });

	const makeRow = (tokenId) => {
		const section = new FakeElement('section', {
			classes: ['damage-application', 'success'],
			dataset: { targetUuid: `Scene.s1.Token.${tokenId}` },
		});
		const halfBtn = new FakeElement('button', {
			dataset: { action: 'target-applyDamage', multiplier: '0.5' },
			attributes: { title: 'Half Damage' },
		});
		const label = new FakeElement('span', { classes: ['label'], textContent: 'Half' });
		halfBtn.appendChild(label);
		section.appendChild(halfBtn);
		return { section, halfBtn, label };
	};

	const root = new FakeElement('div');
	const wrapper = new FakeElement('div', { classes: ['pf2e-toolbelt-target-damage'] });
	const downgradedRow = makeRow('tokDowngraded');
	const normalSuccessRow = makeRow('tokNormal');
	const natCritRow = makeRow('tokNatCrit');
	wrapper.appendChild(downgradedRow.section);
	wrapper.appendChild(normalSuccessRow.section);
	wrapper.appendChild(natCritRow.section);
	root.appendChild(wrapper);

	const message = {
		flags: {
			'pf2e-toolbelt': {
				targetHelper: {
					saveVariants: {
						null: {
							basic: true,
							dc: 25,
							statistic: 'reflex',
							saves: {
								tokDowngraded: {
									unadjustedOutcome: 'success',
									success: 'success',
									dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
								},
								tokNormal: {
									unadjustedOutcome: 'success',
									success: 'success',
									dosAdjustments: {},
								},
								tokNatCrit: {
									unadjustedOutcome: 'criticalSuccess',
									success: 'criticalSuccess',
									dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
								},
							},
						},
					},
				},
			},
		},
	};

	const updated = context.applyQuarterDamageButtonsToRoot(message, root);
	assert.equal(updated, 1);
	assert.equal(downgradedRow.halfBtn.dataset.multiplier, '0.25');
	assert.equal(downgradedRow.label.textContent, 'Quarter');
	assert.equal(downgradedRow.halfBtn.classList.contains('dmc-quarter-damage-button'), true);
	assert.equal(normalSuccessRow.halfBtn.dataset.multiplier, '0.5');
	assert.equal(natCritRow.halfBtn.dataset.multiplier, '0.5');

	// Idempotent re-run
	assert.equal(context.applyQuarterDamageButtonsToRoot(message, root), 1);
	assert.equal(downgradedRow.halfBtn.dataset.multiplier, '0.25');

	// Non-basic damaging saves (e.g. Tortured Gaze DC 32 Will) also convert Half -> Quarter
	const nonBasicRow = makeRow('tokNonBasic');
	const nonBasicWrapper = new FakeElement('div', { classes: ['pf2e-toolbelt-target-damage'] });
	nonBasicWrapper.appendChild(nonBasicRow.section);
	const nonBasicRoot = new FakeElement('div');
	nonBasicRoot.appendChild(nonBasicWrapper);
	const nonBasicMessage = {
		flags: {
			'pf2e-toolbelt': {
				targetHelper: {
					saveVariants: {
						null: {
							basic: false,
							dc: 32,
							statistic: 'will',
							saves: {
								tokNonBasic: {
									unadjustedOutcome: 'success',
									success: 'success',
									dosAdjustments: { success: { label: 'Divine Will', amount: 1 } },
								},
							},
						},
					},
				},
			},
		},
	};
	assert.equal(context.applyQuarterDamageButtonsToRoot(nonBasicMessage, nonBasicRoot), 1);
	assert.equal(nonBasicRow.halfBtn.dataset.multiplier, '0.25');
	assert.equal(nonBasicRow.label.textContent, 'Quarter');
});

test('Standalone saving throw preCreateChatMessage downgrades feature Crit Success and preserves natural Crit Success', () => {
	const { hooks } = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: true });
	const preCreate = hooks.get('preCreateChatMessage');

	let updatedPayload = null;
	const upgradedMessage = {
		flags: {
			pf2e: {
				context: {
					type: 'saving-throw',
					unadjustedOutcome: 'success',
					outcome: 'criticalSuccess',
					dosAdjustments: { success: { label: 'Juggernaut', amount: 1 } },
					options: ['check:statistic:basic'],
				},
			},
		},
		flavor: '<span class="degree-of-success"><span class="criticalSuccess">Critical Success</span></span>',
		rolls: [JSON.stringify({ options: { degreeOfSuccess: 3 } })],
		toObject() {
			return {
				flags: structuredClone(this.flags),
				flavor: this.flavor,
				rolls: [...this.rolls],
			};
		},
		updateSource(update) {
			updatedPayload = update;
		},
	};

	const preCreateReturn = preCreate(upgradedMessage);
	assert.notEqual(preCreateReturn, false);
	assert.ok(updatedPayload);
	assert.equal(updatedPayload.flags.pf2e.context.outcome, 'success');
	assert.equal(JSON.parse(updatedPayload.rolls[0]).options.degreeOfSuccess, 2);
	assert.match(updatedPayload.flavor, /class="success">Success<\/span>/);
	assert.match(updatedPayload.flavor, /Juggernaut downgraded/);

	let natCritUpdated = false;
	const natCritMessage = {
		flags: {
			pf2e: {
				context: {
					type: 'saving-throw',
					unadjustedOutcome: 'criticalSuccess',
					outcome: 'criticalSuccess',
					dosAdjustments: { success: { label: 'Juggernaut', amount: 1 } },
				},
			},
		},
		toObject() { return {}; },
		updateSource() { natCritUpdated = true; },
	};
	assert.notEqual(preCreate(natCritMessage), false);
	assert.equal(natCritUpdated, false);

	// Non-save messages (e.g. monster abilities) and disabled setting must never return false to preCreateChatMessage
	assert.notEqual(preCreate({ flags: { pf2e: { origin: { type: 'action' } } } }), false);
	const disabled = loadSaveCritDowngrade({ systemId: 'pf2e', enabled: false });
	assert.notEqual(disabled.hooks.get('preCreateChatMessage')({ flags: {} }), false);
});

test('Setting is a no-op when disabled or on dnd5e', () => {
	for (const opts of [{ systemId: 'pf2e', enabled: false }, { systemId: 'dnd5e', enabled: true }]) {
		const { hooks } = loadSaveCritDowngrade(opts);
		const rollSave = hooks.get('pf2e-toolbelt.rollSave');
		const data = {
			die: 12,
			value: 25,
			statistic: 'reflex',
			unadjustedOutcome: 'success',
			success: 'criticalSuccess',
			dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
			notes: [],
		};
		rollSave({ data, message: { flags: {} }, target: { id: 'tok1' } });
		assert.equal(data.success, 'criticalSuccess');
	}
});

test('Trigger Engine (and other listeners) see downgraded outcome on rollMessage before firing', () => {
	let triggerEngineObservedOutcome = null;
	let triggerEngineObservedDegree = null;
	const triggerEngineListener = ({ rollMessage, roll }) => {
		triggerEngineObservedOutcome = rollMessage.flags.pf2e.context.outcome;
		triggerEngineObservedDegree = roll.options.degreeOfSuccess;
	};

	const { events } = loadSaveCritDowngrade({
		systemId: 'pf2e',
		enabled: true,
		existingEvents: {
			'pf2e-toolbelt.rollSave': [{ hook: 'pf2e-toolbelt.rollSave', fn: triggerEngineListener }],
		},
	});

	const payload = {
		data: {
			die: 13,
			value: 26,
			statistic: 'reflex',
			unadjustedOutcome: 'success',
			success: 'criticalSuccess',
			dosAdjustments: { success: { label: 'Evasion', amount: 1 } },
			notes: [],
		},
		roll: { options: { degreeOfSuccess: 3 } },
		rollMessage: {
			flags: { pf2e: { context: { outcome: 'criticalSuccess', unadjustedOutcome: 'success' } } },
			_source: { flags: { pf2e: { context: { outcome: 'criticalSuccess' } } } },
			rolls: [{ options: { degreeOfSuccess: 3 } }],
		},
		message: { flags: {} },
		target: { id: 'tok1' },
	};

	for (const entry of events['pf2e-toolbelt.rollSave']) {
		entry.fn(payload);
	}

	assert.equal(triggerEngineObservedOutcome, 'success');
	assert.equal(triggerEngineObservedDegree, 2);
	assert.equal(payload.rollMessage._source.flags.pf2e.context.outcome, 'success');
	assert.equal(payload.rollMessage.rolls[0].options.degreeOfSuccess, 2);
});

test('settings.js registers downgradeSaveCritUpgrades as a GM-only PF2e/SF2e world setting', () => {
	const settingsSource = fs.readFileSync(path.join(rootDir, 'module/settings.js'), 'utf8');
	assert.match(settingsSource, /downgradeSaveCritUpgrades:\s*\{[\s\S]*?scope:\s*'world'[\s\S]*?type:\s*Boolean[\s\S]*?default:\s*false/);
	assert.match(settingsSource, /gmOnlyKeys:\s*\[[^\]]*'downgradeSaveCritUpgrades'/);
});
