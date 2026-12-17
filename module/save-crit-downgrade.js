import { MODULE_ID } from './settings.js';

const SETTING_KEY = 'downgradeSaveCritUpgrades';
const TOOLBELT_MODULE_ID = 'pf2e-toolbelt';
const QUARTER_MULTIPLIER = '0.25';
const NOTE_CLASS = 'dmc-save-downgrade-note';
const DEGREE_OF_SUCCESS_STRINGS = ['criticalFailure', 'failure', 'success', 'criticalSuccess'];

function getSystemId() {
	return game.system?.id ?? 'pf2e';
}

function isPf2FamilySystem() {
	const systemId = getSystemId();
	return systemId === 'pf2e' || systemId === 'sf2e';
}

function isFeatureEnabled() {
	if (!isPf2FamilySystem()) return false;
	try {
		return Boolean(game.settings?.get?.(MODULE_ID, SETTING_KEY));
	} catch (_error) {
		return false;
	}
}

function isSuccessUpgradeAmount(amount) {
	if (amount === 'criticalSuccess') return true;
	const numeric = Number(amount);
	return Number.isFinite(numeric) && numeric > 0;
}

function getSuccessUpgradeAdjustment(dosAdjustments) {
	if (!dosAdjustments || typeof dosAdjustments !== 'object') return null;
	for (const key of ['all', 'success']) {
		const entry = dosAdjustments[key];
		if (!entry || typeof entry !== 'object') continue;
		if (!entry.label || !isSuccessUpgradeAmount(entry.amount)) continue;
		return {
			key,
			label: String(entry.label),
			amount: entry.amount,
		};
	}
	return null;
}

function calculateUnadjustedOutcome(total, die, dc) {
	const numericTotal = Number(total);
	const numericDie = Number(die);
	const numericDc = Number(dc);
	if (!Number.isFinite(numericTotal) || !Number.isFinite(numericDc)) return null;

	let degree;
	if (numericTotal - numericDc >= 10) {
		degree = 3;
	} else if (numericDc - numericTotal >= 10) {
		degree = 0;
	} else if (numericTotal >= numericDc) {
		degree = 2;
	} else {
		degree = 1;
	}

	if (numericDie === 20) {
		degree = Math.min(3, degree + 1);
	} else if (numericDie === 1) {
		degree = Math.max(0, degree - 1);
	}

	return DEGREE_OF_SUCCESS_STRINGS[degree] ?? null;
}

function getToolbeltData(message) {
	const root = message?.flags?.[TOOLBELT_MODULE_ID];
	if (!root || typeof root !== 'object') return null;
	return root.targetHelper && typeof root.targetHelper === 'object' ? root.targetHelper : root;
}

function getToolbeltSaveVariants(message) {
	const data = getToolbeltData(message);
	const variants = data?.saveVariants;
	if (variants && typeof variants === 'object') return variants;
	return null;
}

function findToolbeltSaveDc(message, targetId, statistic) {
	const variants = getToolbeltSaveVariants(message);
	if (!variants) return null;

	const list = Object.values(variants).filter((variant) => variant && typeof variant === 'object');
	const exact = list.find((variant) => targetId && variant.saves?.[targetId] && (!statistic || variant.statistic === statistic));
	if (Number.isFinite(Number(exact?.dc))) return Number(exact.dc);

	const byStat = list.find((variant) => (!statistic || variant.statistic === statistic) && Number.isFinite(Number(variant.dc)));
	if (byStat) return Number(byStat.dc);

	return null;
}

function isDowngradedSuccessSave(save) {
	if (!save || typeof save !== 'object') return false;
	if (save.success !== 'success') return false;
	if (save.unadjustedOutcome !== 'success') return false;
	return Boolean(getSuccessUpgradeAdjustment(save.dosAdjustments));
}

function buildDowngradeNoteText(label, _isBasic) {
	const sourceLabel = label ? `${label} downgraded` : 'Save upgrade downgraded';
	return `${sourceLabel}: Success outcome applies (quarter damage if damaging).`;
}

function appendDowngradeRollNote(notes, statistic, label, isBasic) {
	const list = Array.isArray(notes) ? notes : [];
	const text = buildDowngradeNoteText(label, isBasic);
	if (list.some((note) => note?.text === text)) return list;
	list.push({
		selector: statistic || 'saving-throw',
		title: 'PF2 Director',
		text,
		outcome: ['success'],
		visibility: null,
	});
	return list;
}

function isBasicSaveMessage(message, targetId, statistic) {
	const variants = getToolbeltSaveVariants(message);
	if (variants) {
		const list = Object.values(variants).filter((variant) => variant && typeof variant === 'object');
		const matched = list.find((variant) => (targetId && variant.saves?.[targetId]) || (statistic && variant.statistic === statistic))
			?? variants.null
			?? list[0];
		if (matched) return Boolean(matched.basic);
	}
	const systemFlags = message?.flags?.[getSystemId()];
	const options = systemFlags?.context?.options;
	if (Array.isArray(options) && options.includes('check:statistic:basic')) return true;
	return Boolean(systemFlags?.context?.dc?.slug === 'basic');
}

function downgradeToolbeltSaveData(saveData, { message = null, target = null, dc = null } = {}) {
	if (!isFeatureEnabled()) return false;
	if (!saveData || typeof saveData !== 'object') return false;
	if (saveData.success !== 'criticalSuccess') return false;

	const adjustment = getSuccessUpgradeAdjustment(saveData.dosAdjustments);
	if (!adjustment) return false;

	let unadjustedOutcome = saveData.unadjustedOutcome ?? null;
	if (!unadjustedOutcome) {
		const resolvedDc = Number.isFinite(Number(dc))
			? Number(dc)
			: findToolbeltSaveDc(message, target?.id ?? null, saveData.statistic);
		if (Number.isFinite(resolvedDc)) {
			unadjustedOutcome = calculateUnadjustedOutcome(saveData.value, saveData.die, resolvedDc);
			saveData.unadjustedOutcome = unadjustedOutcome;
		}
	}

	if (unadjustedOutcome !== 'success') return false;

	const isBasic = isBasicSaveMessage(message, target?.id ?? null, saveData.statistic);
	saveData.success = 'success';
	saveData.notes = appendDowngradeRollNote(saveData.notes, saveData.statistic, adjustment.label, isBasic);
	return true;
}

function extractTargetTokenId(targetUuid) {
	const raw = String(targetUuid ?? '').trim();
	if (!raw) return null;
	const parts = raw.split('.');
	return parts[parts.length - 1] || null;
}

function getToolbeltTargetSaveEntry(message, targetUuid) {
	const tokenId = extractTargetTokenId(targetUuid);
	if (!tokenId) return null;

	const variants = getToolbeltSaveVariants(message);
	if (!variants) return null;

	const ordered = [];
	if (variants.null && typeof variants.null === 'object') ordered.push(variants.null);
	for (const [key, variant] of Object.entries(variants)) {
		if (key === 'null' || !variant || typeof variant !== 'object') continue;
		ordered.push(variant);
	}

	for (const variant of ordered) {
		const save = variant.saves?.[tokenId];
		if (save) {
			return {
				basic: Boolean(variant.basic),
				save,
			};
		}
	}

	return null;
}

function decorateQuarterDamageButton(button, adjustmentLabel) {
	if (!(button instanceof HTMLElement)) return false;
	const tooltip = adjustmentLabel
		? `Quarter Damage (${adjustmentLabel} downgraded from Critical Success)`
		: 'Quarter Damage (feature Critical Success downgraded)';

	button.dataset.multiplier = QUARTER_MULTIPLIER;
	button.dataset.dmcQuarterDamage = 'true';
	button.classList.add('dmc-quarter-damage-button');
	button.setAttribute('title', tooltip);
	if (button.hasAttribute('data-tooltip')) {
		button.setAttribute('data-tooltip', tooltip);
	}

	const labelEl = button.querySelector('.label');
	if (labelEl) {
		labelEl.textContent = 'Quarter';
	} else if (!button.querySelector('.dmc-quarter-badge')) {
		const badge = document.createElement('span');
		badge.className = 'dmc-quarter-badge';
		badge.textContent = '¼';
		button.appendChild(badge);
	}

	return true;
}

export function applyQuarterDamageButtonsToRoot(message, root) {
	if (!isFeatureEnabled()) return 0;
	if (!(root instanceof HTMLElement)) return 0;

	const sections = Array.from(root.querySelectorAll('.pf2e-toolbelt-target-damage .damage-application[data-target-uuid]'));
	if (sections.length === 0) return 0;

	let updatedCount = 0;
	for (const section of sections) {
		const entry = getToolbeltTargetSaveEntry(message, section.dataset?.targetUuid);
		if (!entry || !isDowngradedSuccessSave(entry.save)) continue;

		const button = section.querySelector(
			'button[data-action="target-applyDamage"][data-multiplier="0.25"], '
			+ 'button[data-action="target-applyDamage"][data-multiplier="0.5"]'
		);
		if (!(button instanceof HTMLElement)) continue;

		const adjustment = getSuccessUpgradeAdjustment(entry.save.dosAdjustments);
		if (decorateQuarterDamageButton(button, adjustment?.label ?? '')) {
			section.dataset.dmcQuarterDamage = 'true';
			updatedCount += 1;
		}
	}

	return updatedCount;
}

const observedDamageRoots = new WeakSet();

function observeToolbeltDamageRows(message, root) {
	if (!isFeatureEnabled()) return;
	if (!(root instanceof HTMLElement)) return;
	if (observedDamageRoots.has(root)) return;
	observedDamageRoots.add(root);

	if (applyQuarterDamageButtonsToRoot(message, root) > 0) return;

	const variants = getToolbeltSaveVariants(message);
	if (!variants) return;
	const hasDowngradedSave = Object.values(variants).some((variant) => {
		if (!variant?.saves) return false;
		return Object.values(variant.saves).some((save) => isDowngradedSuccessSave(save));
	});
	if (!hasDowngradedSave) return;

	const observer = new MutationObserver(() => {
		if (applyQuarterDamageButtonsToRoot(message, root) > 0) {
			observer.disconnect();
			window.clearTimeout(timeoutId);
		}
	});

	const timeoutId = window.setTimeout(() => {
		observer.disconnect();
	}, 2000);

	observer.observe(root, { childList: true, subtree: true });
}

function downgradeStandaloneSaveFlavor(flavor, adjustmentLabel, isBasic) {
	const existing = String(flavor ?? '');
	let next = existing
		.replace(/(<span\b[^>]*class="[^"]*)\bcriticalSuccess\b([^"]*"[^>]*>)([\s\S]*?)(<\/span>)/i, '$1success$2Success$4')
		.replace(/(<span\b[^>]*class="[^"]*)\bdegree-of-success\b([^"]*"[^>]*>)([\s\S]*?)Critical Success([\s\S]*?)(<\/span>)/i, '$1degree-of-success$2$3Success$4$5');

	const noteText = buildDowngradeNoteText(adjustmentLabel, isBasic);
	if (!next.includes(NOTE_CLASS)) {
		next = `${next}<p class="${NOTE_CLASS}">${noteText}</p>`;
	}
	return next;
}

function handleStandaloneSavePreCreate(message) {
	if (!isFeatureEnabled()) return;

	const systemId = getSystemId();
	const context = message?.flags?.[systemId]?.context;
	if (!context || context.type !== 'saving-throw') return;
	if (context.unadjustedOutcome !== 'success' || context.outcome !== 'criticalSuccess') return;

	const adjustment = getSuccessUpgradeAdjustment(context.dosAdjustments);
	if (!adjustment) return;

	const source = typeof message.toObject === 'function' ? message.toObject() : null;
	if (!source) return;

	const nextFlags = foundry.utils?.deepClone
		? foundry.utils.deepClone(source.flags ?? {})
		: structuredClone(source.flags ?? {});
	const nextContext = nextFlags?.[systemId]?.context;
	if (!nextContext) return;

	nextContext.outcome = 'success';
	nextFlags[MODULE_ID] = {
		...(nextFlags[MODULE_ID] ?? {}),
		downgradedSaveCrit: {
			label: adjustment.label,
			unadjustedOutcome: 'success',
			originalOutcome: 'criticalSuccess',
		},
	};

	const isBasic = Array.isArray(context.options) && context.options.includes('check:statistic:basic');
	const updateData = {
		flags: nextFlags,
		flavor: downgradeStandaloneSaveFlavor(source.flavor, adjustment.label, isBasic),
	};

	if (Array.isArray(source.rolls) && source.rolls.length > 0) {
		const nextRolls = source.rolls.map((rawRoll, index) => {
			if (index !== 0) return rawRoll;
			if (typeof rawRoll === 'string') {
				try {
					const parsed = JSON.parse(rawRoll);
					if (parsed?.options && typeof parsed.options === 'object') {
						parsed.options.degreeOfSuccess = 2;
						return JSON.stringify(parsed);
					}
				} catch (_error) {
					return rawRoll;
				}
			} else if (rawRoll && typeof rawRoll === 'object') {
				const cloned = foundry.utils?.deepClone ? foundry.utils.deepClone(rawRoll) : structuredClone(rawRoll);
				if (cloned.options && typeof cloned.options === 'object') {
					cloned.options.degreeOfSuccess = 2;
				}
				return cloned;
			}
			return rawRoll;
		});
		updateData.rolls = nextRolls;
	}

	message.updateSource?.(updateData);
}

function downgradeRollDegreeOptions(roll) {
	if (roll?.options && typeof roll.options === 'object') {
		roll.options.degreeOfSuccess = 2;
	}
}

function downgradeRollMessageOutcome(rollMessage) {
	if (!rollMessage || typeof rollMessage !== 'object') return;
	const systemId = getSystemId();
	const context = rollMessage.flags?.[systemId]?.context;
	if (context && typeof context === 'object') {
		context.outcome = 'success';
	}
	const sourceContext = rollMessage._source?.flags?.[systemId]?.context;
	if (sourceContext && typeof sourceContext === 'object') {
		sourceContext.outcome = 'success';
	}
	if (Array.isArray(rollMessage.rolls)) {
		downgradeRollDegreeOptions(rollMessage.rolls[0]);
	}
}

function promoteHookListener(hookName, listener) {
	const entries = Hooks?.events?.[hookName];
	if (!Array.isArray(entries) || entries.length <= 1) return;
	const index = entries.findIndex((entry) => entry?.fn === listener);
	if (index > 0) {
		const [entry] = entries.splice(index, 1);
		entries.unshift(entry);
	}
}

function registerFirstHook(hookName, listener) {
	Hooks.on(hookName, listener);
	promoteHookListener(hookName, listener);
	Hooks.once?.('ready', () => promoteHookListener(hookName, listener));
}

function handleToolbeltRollSave(hookData) {
	const downgraded = downgradeToolbeltSaveData(hookData?.data, {
		message: hookData?.message ?? null,
		target: hookData?.target ?? null,
	});
	if (!downgraded) return;
	downgradeRollMessageOutcome(hookData?.rollMessage);
	downgradeRollDegreeOptions(hookData?.roll);
}

function handleToolbeltRerollSave(hookData) {
	const downgraded = downgradeToolbeltSaveData(hookData?.data, {
		message: hookData?.message ?? null,
		target: hookData?.target ?? null,
		dc: hookData?.rollMessageData?.context?.dc?.value ?? null,
	});
	if (!downgraded) return;
	if (hookData?.rollMessageData?.context && typeof hookData.rollMessageData.context === 'object') {
		hookData.rollMessageData.context.outcome = 'success';
	}
	downgradeRollDegreeOptions(hookData?.keptRoll);
}

registerFirstHook('pf2e-toolbelt.rollSave', handleToolbeltRollSave);
registerFirstHook('pf2e-toolbelt.rerollSave', handleToolbeltRerollSave);
registerFirstHook('preCreateChatMessage', handleStandaloneSavePreCreate);

Hooks.on('renderChatMessage', (message, html) => {
	const root = html instanceof HTMLElement ? html : html?.[0];
	if (!root) return;
	observeToolbeltDamageRows(message, root);
});

Hooks.on('renderChatMessageHTML', (message, html) => {
	const root = html instanceof HTMLElement ? html : html?.[0];
	if (!root) return;
	observeToolbeltDamageRows(message, root);
});

globalThis.__dmcApplyQuarterDamageButtons = applyQuarterDamageButtonsToRoot;
