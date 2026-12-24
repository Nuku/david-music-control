const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function loadPartyStash(overrides = {}) {
	const source = fs.readFileSync(path.join(root, 'module', 'party-stash.js'), 'utf8')
		.replace(/^import .*;\r?\n/gm, "const MODULE_ID = 'pf2-david-music-control';\n");
	const hooks = new Map();
	const worldSettings = new Map();
	const settingsValues = new Map([['enablePartyStashMerchant', true]]);
	const notifications = [];
	const renderCalls = [];

	const context = vm.createContext({
		console,
		getSetting: (key) => settingsValues.get(key),
		setSetting: async (key, value) => settingsValues.set(key, value),
		Hooks: {
			on: (name, callback) => {
				if (!hooks.has(name)) hooks.set(name, []);
				hooks.get(name).push(callback);
			},
			once: () => {},
		},
		ui: {
			notifications: {
				warn: (message) => notifications.push(message),
			},
		},
		foundry: {
			utils: {
				fromUuidSync: () => null,
			},
		},
		game: {
			user: { isGM: true },
			modules: new Map([['item-piles', { active: true }]]),
			settings: {
				storage: new Map([['world', worldSettings]]),
			},
			actors: {
				party: { id: 'party-1', type: 'party', name: 'The Party' },
			},
			itempiles: {
				API: {
					renderItemPileInterface: async (target, options) => {
						renderCalls.push({ target, options });
					},
				},
			},
		},
		...overrides,
	});

	vm.runInContext(source, context);
	return { context, hooks, renderCalls, notifications };
}

for (const hookName of [
	'getApplicationHeaderButtons',
	'getApplicationV1HeaderButtons',
	'getMerchantAppHeaderButtons',
	'getSvelteApplicationHeaderButtons',
]) {
	test(`adds Use Party Stash header button via ${hookName} without duplicating`, async () => {
		const { hooks, renderCalls } = loadPartyStash();
		const callbacks = hooks.get(hookName) ?? [];
		assert.equal(callbacks.length, 1);

		let closed = false;
		const merchant = { id: 'merchant-1', type: 'loot', name: 'Loot' };
		const app = {
			merchant,
			svelte: {
				applicationShell: {
					store: {
						recipient: { id: 'pc-1' },
						updateRecipient: () => {},
					},
				},
			},
			close: async () => {
				closed = true;
			},
		};
		const buttons = [{ label: 'Close', class: 'close', icon: 'fas fa-times' }];

		callbacks[0](app, buttons);
		callbacks[0](app, buttons);

		assert.equal(buttons.length, 2);
		assert.equal(buttons[0].class, 'dmc-party-stash-merchant-btn');
		assert.equal(buttons[0].label, 'Use Party Stash');
		assert.equal(buttons[1].class, 'close');

		await buttons[0].onclick({ event: { preventDefault() {}, stopPropagation() {} } });
		assert.equal(closed, true);
		assert.equal(renderCalls.length, 1);
		assert.equal(renderCalls[0].target, merchant);
		assert.equal(renderCalls[0].options.inspectingTarget.id, 'party-1');
	});
}

test('preserves placed token target when app.tokenUuid is set (Item Piles 3.4+)', async () => {
	const tokenDoc = { uuid: 'Scene.1.Token.2', name: 'Loot Token' };
	const { hooks, renderCalls } = loadPartyStash({
		foundry: {
			utils: {
				fromUuidSync: (uuid) => (uuid === tokenDoc.uuid ? tokenDoc : null),
			},
		},
	});
	const app = {
		merchant: { id: 'merchant-1', type: 'loot', name: 'Loot' },
		tokenUuid: tokenDoc.uuid,
		svelte: {
			applicationShell: {
				store: {
					recipient: { id: 'pc-1' },
					updateRecipient: () => {},
				},
			},
		},
		close: async () => {},
	};
	const buttons = [{ label: 'Close', class: 'close' }];
	hooks.get('getApplicationV1HeaderButtons')[0](app, buttons);

	await buttons[0].onclick({ preventDefault() {}, stopPropagation() {} });
	assert.equal(renderCalls.length, 1);
	assert.equal(renderCalls[0].target, tokenDoc);
	assert.equal(renderCalls[0].options.inspectingTarget.id, 'party-1');
});
