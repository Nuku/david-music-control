function itemRequirementsText(entry) {
	const prerequisites = (entry.system?.prerequisites?.value ?? []).map((prerequisite) => {
		const value = typeof prerequisite === 'string' ? prerequisite : prerequisite?.value;
		return typeof value === 'string' ? value.trim().toLocaleLowerCase(game.i18n.lang) : '';
	});
	return prerequisites.filter(Boolean).join(' ');
}

function patchTab(tab, browser) {
	if (tab.__requirementsFilterPatched) return;
	tab.__requirementsFilterPatched = true;
	const prototype = Object.getPrototypeOf(tab);
	let resultsDescriptor;
	for (let current = prototype; current && !resultsDescriptor; current = Object.getPrototypeOf(current)) {
		resultsDescriptor = Object.getOwnPropertyDescriptor(current, 'results');
	}
	if (resultsDescriptor?.get && resultsDescriptor?.set) {
		let cachedSource = null;
		let cachedQuery = '';
		let cachedFiltered = null;
		Object.defineProperty(tab, 'results', {
			configurable: true,
			get() {
				const results = resultsDescriptor.get.call(this);
				if (this.tabName !== 'feat' && this.tabName !== 'campaignFeature') return results;
				const rawQuery = this.filterData.requirementsQuery;
				if (!rawQuery || !rawQuery.trim()) return results;
				const query = rawQuery.trim().toLocaleLowerCase(game.i18n.lang);
				if (cachedSource === results && cachedQuery === query && cachedFiltered) return cachedFiltered;
				cachedSource = results;
				cachedQuery = query;
				cachedFiltered = results.filter((entry) => browser.__requirementsByUuid.get(entry.uuid)?.includes(query));
				return cachedFiltered;
			},
			set(value) {
				cachedSource = null;
				cachedFiltered = null;
				resultsDescriptor.set.call(this, value);
			}
		});
	}

	const filterData = foundry.utils.deepClone(tab.filterData);
	filterData.requirementsQuery = browser.__requirementsQuery ?? '';
	tab.filterData = filterData;
}

function addRequirementsInput(app, element) {
	const root = element instanceof HTMLElement ? element : element?.[0];
	if (!(root instanceof HTMLElement)) return;
	const existing = root.querySelector('.pf2d-requirements-filter');
	if (app.activeTab?.tabName !== 'feat' && app.activeTab?.tabName !== 'campaignFeature') {
		existing?.remove();
		return;
	}
	const query = app.__requirementsQuery ?? '';
	if (app.activeTab.filterData.requirementsQuery !== query) {
		const filterData = foundry.utils.deepClone(app.activeTab.filterData);
		filterData.requirementsQuery = query;
		app.activeTab.filterData = filterData;
	}
	if (existing) {
		existing.querySelector('input').value = query;
		return;
	}
	const traitField = [...root.querySelectorAll('.traits-select')].find((node) => node.closest('fieldset'));
	const traitSet = traitField?.closest('fieldset');
	if (!traitSet) return;

	const field = document.createElement('div');
	field.className = 'form-group pf2d-requirements-filter';
	field.innerHTML = '<label for="pf2d-requirements-query">Prerequisites</label><input id="pf2d-requirements-query" type="text" autocomplete="off" placeholder="Search prerequisites">';
	traitSet.after(field);
	const input = field.querySelector('input');
	input.value = query;
	let debounceTimer = null;
	input.addEventListener('input', () => {
		app.__requirementsQuery = input.value;
		if (debounceTimer !== null) window.clearTimeout(debounceTimer);
		debounceTimer = window.setTimeout(() => {
			debounceTimer = null;
			const filterData = foundry.utils.deepClone(app.activeTab.filterData);
			filterData.requirementsQuery = app.__requirementsQuery;
			app.activeTab.filterData = filterData;
		}, 120);
	});
}

Hooks.once('ready', () => {
	if (game.system.id !== 'pf2e') return;
	const browser = game.pf2e?.compendiumBrowser;
	if (!browser) return;
	browser.__requirementsQuery ??= '';
	browser.__requirementsByUuid = new Map();
	const loader = browser.packLoader;
	const originalLoadPacks = loader.loadPacks;
	loader.loadPacks = async function* (documentName, packs, fields, ...args) {
		const isItemPack = documentName === 'Item';
		if (isItemPack && Array.isArray(fields)) {
			if (!fields.includes('system.prerequisites.value')) fields = [...fields, 'system.prerequisites.value'];
		}
		for await (const result of originalLoadPacks.call(this, documentName, packs, fields, ...args)) {
			if (isItemPack) {
				for (const entry of result.index ?? []) {
					if (entry.type === 'feat' || entry.type === 'campaignFeature' || entry.system?.prerequisites?.value?.length) {
						browser.__requirementsByUuid.set(entry.uuid, itemRequirementsText(entry));
					}
				}
			}
			yield result;
		}
	};
	for (const tab of browser.tabsArray ?? []) patchTab(tab, browser);
	Hooks.on('renderCompendiumBrowser', (app, element) => {
		if (app !== browser) return;
		for (const tab of browser.tabsArray ?? []) patchTab(tab, browser);
		addRequirementsInput(app, element);
		const root = element instanceof HTMLElement ? element : element?.[0];
		if (root && !root.__pf2dRequirementsObserver) {
			let scheduled = false;
			const observer = new MutationObserver(() => {
				if (scheduled) return;
				scheduled = true;
				requestAnimationFrame(() => {
					scheduled = false;
					if (root.isConnected) addRequirementsInput(app, root);
				});
			});
			observer.observe(root, { childList: true, subtree: true });
			root.__pf2dRequirementsObserver = observer;
		}
	});
	Hooks.on('closeCompendiumBrowser', (app, element) => {
		if (app !== browser) return;
		const root = element instanceof HTMLElement ? element : element?.[0] ?? app.element?.[0] ?? app.element;
		if (root?.__pf2dRequirementsObserver) {
			root.__pf2dRequirementsObserver.disconnect();
			delete root.__pf2dRequirementsObserver;
		}
	});
});
