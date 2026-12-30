import { MODULE_ID } from './settings.js';

const SETTING_KEY = 'enableErrataResistance';
const APPLY_DAMAGE_HANDLERS = Symbol.for(`${MODULE_ID}.applyDamageHandlers`);
const APPLY_DAMAGE_TARGET = 'CONFIG.Actor.documentClass.prototype.applyDamage';
const DEGREE_OF_SUCCESS_CRITICAL_SUCCESS = 3;

const PHYSICAL_DAMAGE_TYPES = new Set(['bludgeoning', 'piercing', 'slashing', 'bleed']);
const ENERGY_DAMAGE_TYPES = new Set([
	'acid', 'cold', 'electricity', 'fire', 'force', 'sonic',
	'vitality', 'void', 'positive', 'negative', 'plasma', 'radiation',
]);

const pendingDamageContexts = [];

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

function isSystemIWREnabled() {
	const systemId = getSystemId();
	const systemSettings = game[systemId]?.settings ?? game.pf2e?.settings;
	return systemSettings?.iwr ?? true;
}

function getSystemConfig() {
	const systemId = getSystemId();
	return CONFIG?.[systemId.toUpperCase()] ?? CONFIG?.PF2E ?? {};
}

function localizeText(key) {
	if (!key) return '';
	if (typeof game?.i18n?.localize === 'function') {
		return game.i18n.localize(key);
	}
	return String(key);
}

function getDamageCategory(damageType) {
	if (PHYSICAL_DAMAGE_TYPES.has(damageType)) return 'physical';
	if (ENERGY_DAMAGE_TYPES.has(damageType)) return 'energy';
	return null;
}

function getIWRTypeLabel(kind, type) {
	const config = getSystemConfig();
	const table = kind === 'immunity'
		? config.immunityTypes
		: kind === 'weakness'
			? config.weaknessTypes
			: config.resistanceTypes;
	const key = table?.[type];
	return key ? localizeText(key) : String(type ?? '???');
}

function escapeHtmlAttr(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function unescapeHtmlAttr(value) {
	return String(value ?? '')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

function escapeHtmlText(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function getResistanceDoubledValue(resistance, formalDescription) {
	if (typeof resistance?.getDoubledValue === 'function') {
		return Number(resistance.getDoubledValue(formalDescription)) || 0;
	}
	return Number(resistance?.value) || 0;
}

function testIWR(entry, statements) {
	if (!entry || typeof entry.test !== 'function') return false;
	return Boolean(entry.test(statements));
}

function testIgnoredResistance(ignored, formalDescription, ResistanceCtor) {
	if (!ignored) return false;
	if (typeof ignored.test === 'function') {
		return Boolean(ignored.test(formalDescription));
	}
	if (ResistanceCtor) {
		try {
			const probe = new ResistanceCtor({ type: ignored.type, value: ignored.max ?? Infinity });
			if (typeof probe.test === 'function') return Boolean(probe.test(formalDescription));
		} catch (_error) {
			// Fall back to direct formalDescription checks below.
		}
	}
	const type = ignored.type;
	if (!type) return false;
	if (type === 'all-damage') return formalDescription.has('damage');
	if (type === 'physical' || type === 'energy') {
		return formalDescription.has(`damage:category:${type}`);
	}
	if (type === 'non-magical') return !formalDescription.has('item:magical');
	if (type === 'magical') return formalDescription.has('item:magical') || formalDescription.has('origin:action:trait:magical');
	return (
		formalDescription.has(`damage:type:${type}`) ||
		formalDescription.has(`damage:material:${type}`) ||
		formalDescription.has(`damage:category:${type}`) ||
		formalDescription.has(`item:trait:${type}`)
	);
}

function hasImmunityRedirection(testImmunity, immunities, redirections) {
	if (!Array.isArray(redirections) || redirections.length === 0) return false;
	return redirections.some((redirect) => {
		const categoryFrom = getDamageCategory(redirect.from);
		const categoryTo = getDamageCategory(redirect.to);
		const fromStatements = [`damage:type:${redirect.from}`, ...(categoryFrom ? [`damage:category:${categoryFrom}`] : [])];
		const toStatements = [`damage:type:${redirect.to}`, ...(categoryTo ? [`damage:category:${categoryTo}`] : [])];
		return (
			testIWR(testImmunity, fromStatements) &&
			!immunities.some((i) => testIWR(i, toStatements))
		);
	});
}

function getResistanceRedirection({ immunities, resistances, candidate, candidateValue, redirects, formalDescription }) {
	if (!candidate || !Array.isArray(redirects) || redirects.length === 0) return null;
	const createDefinition = (type) => {
		const category = getDamageCategory(type);
		return [`damage:type:${type}`, ...(category ? [`damage:category:${category}`] : [])];
	};
	const applicableRedirects = redirects.filter((redirect) => {
		const toDefinition = createDefinition(redirect.to);
		return (
			redirect.from === candidate.type &&
			redirect.to !== candidate.type &&
			!immunities.some((i) => testIWR(i, toDefinition))
		);
	});
	if (applicableRedirects.length === 0) return null;

	return applicableRedirects.reduce((bestMatch, redirect) => {
		if (bestMatch && !bestMatch.resistance) return bestMatch;
		const toDefinition = createDefinition(redirect.to);
		const redirectTarget = resistances.find((r) => !r.ignored && testIWR(r.resistance, toDefinition)) ?? null;
		const redirectReduction = redirectTarget
			? (typeof redirectTarget.value === 'number'
				? redirectTarget.value
				: getResistanceDoubledValue(redirectTarget.resistance, formalDescription))
			: 0;
		const mostReduction = Math.min(candidateValue, bestMatch?.value ?? Infinity);
		return redirectReduction < mostReduction
			? { redirect, resistance: redirectTarget, value: redirectReduction }
			: bestMatch;
	}, null);
}

/**
 * Exact maximum-weight bipartite matching (1-indexed Hungarian / Kuhn-Munkres algorithm).
 * Each row (actor resistance) and each column (damage type group) is matched at most once.
 */
function solveMaximumWeightMatching(weights) {
	const rows = weights.length;
	const cols = rows > 0 ? weights[0].length : 0;
	if (rows === 0 || cols === 0) return [];

	const n = Math.max(rows, cols);
	let maxWeight = 0;
	for (let i = 0; i < rows; i += 1) {
		for (let j = 0; j < cols; j += 1) {
			if (weights[i][j] > maxWeight) maxWeight = weights[i][j];
		}
	}
	if (maxWeight <= 0) return [];

	const u = new Array(n + 1).fill(0);
	const v = new Array(n + 1).fill(0);
	const p = new Array(n + 1).fill(0);
	const way = new Array(n + 1).fill(0);

	for (let i = 1; i <= n; i += 1) {
		p[0] = i;
		let j0 = 0;
		const minv = new Array(n + 1).fill(Infinity);
		const used = new Array(n + 1).fill(false);
		do {
			used[j0] = true;
			const i0 = p[j0];
			let delta = Infinity;
			let j1 = 0;
			for (let j = 1; j <= n; j += 1) {
				if (used[j]) continue;
				const w = i0 <= rows && j <= cols ? weights[i0 - 1][j - 1] : 0;
				const cur = (maxWeight - w) - u[i0] - v[j];
				if (cur < minv[j]) {
					minv[j] = cur;
					way[j] = j0;
				}
				if (minv[j] < delta) {
					delta = minv[j];
					j1 = j;
				}
			}
			for (let j = 0; j <= n; j += 1) {
				if (used[j]) {
					u[p[j]] += delta;
					v[j] -= delta;
				} else {
					minv[j] -= delta;
				}
			}
			j0 = j1;
		} while (p[j0] !== 0);
		do {
			const j1 = way[j0];
			p[j0] = p[j1];
			j0 = j1;
		} while (j0 !== 0);
	}

	const matches = [];
	for (let j = 1; j <= n; j += 1) {
		const i = p[j];
		if (i >= 1 && i <= rows && j <= cols && weights[i - 1][j - 1] > 0) {
			matches.push({ row: i - 1, col: j - 1, weight: weights[i - 1][j - 1] });
		}
	}
	matches.sort((a, b) => a.col - b.col || a.row - b.row);
	return matches;
}

function getInstanceTotal(instance, index, roll) {
	const raw = Number(instance?.total ?? instance?._total ?? 0);
	const wasIncreased = raw <= 0 && typeof roll?.options?.increasedFrom === 'number';
	return wasIncreased && index === 0 ? 1 : Math.max(raw, 0);
}

function getRollTotal(roll) {
	const raw = roll?.total ?? roll?._total ?? 0;
	return Number(raw) || 0;
}

function sortApplications(applications) {
	const order = { unaffected: 0, immunity: 1, weakness: 2, resistance: 3, reduction: 4 };
	return applications.sort((a, b) => (order[a.category] ?? 99) - (order[b.category] ?? 99));
}

/**
 * Apply PF2e/SF2e Errata (Player Core p. 408) Immunities, Weaknesses, and Resistances:
 * - Each weakness applies at most once per single effect (DamageRoll), and multiple weaknesses
 *   can apply simultaneously (e.g., both damage type and material).
 * - Weaknesses apply before resistances.
 * - Each resistance applies at most once per single effect, each damage type receives at most
 *   one resistance, and multi-type resistances (e.g., physical, spells, all damage) are assigned
 *   to the most beneficial damage type(s) via maximum-weight matching.
 */
function applyErrataIWR(actor, roll, rollOptions = new Set()) {
	if (actor?.isDead) {
		return { finalDamage: 0, applications: [], persistent: [] };
	}

	const instances = Array.isArray(roll?.instances) ? roll.instances : [];
	if (!isSystemIWREnabled()) {
		return {
			finalDamage: getRollTotal(roll),
			applications: [],
			persistent: instances.filter((i) => i.persistent && !i.options?.evaluatePersistent),
		};
	}

	const attributes = actor?.attributes ?? {};
	const immunities = Array.isArray(attributes.immunities) ? attributes.immunities : [];
	const weaknesses = Array.isArray(attributes.weaknesses) ? attributes.weaknesses : [];
	const resistances = Array.isArray(attributes.resistances) ? attributes.resistances : [];
	const ResistanceCtor = resistances[0]?.constructor ?? null;

	const rollOptionList = rollOptions instanceof Set ? [...rollOptions] : Array.isArray(rollOptions) ? rollOptions : [];
	const ignoredResistances = roll?.options?.bypass?.resistance?.ignore ?? [];
	const irRedirects = {
		immunities: roll?.options?.bypass?.immunity?.redirect ?? [],
		resistances: roll?.options?.bypass?.resistance?.redirect ?? [],
	};

	const persistent = [];
	const applications = [];
	const survivingInstances = [];

	// Step 0 & Step 1: Unaffected and Immunities (per instance)
	for (let index = 0; index < instances.length; index += 1) {
		const instance = instances[index];
		const formalDescription = new Set([...(instance.formalDescription ?? []), ...rollOptionList]);
		const instanceTotal = getInstanceTotal(instance, index, roll);

		if (typeof actor.isAffectedBy === 'function' && !actor.isAffectedBy(instance.type)) {
			applications.push({ category: 'unaffected', type: instance.type, adjustment: -1 * instanceTotal });
			continue;
		}

		const applicableImmunities = immunities.filter(
			(i) => i.type !== 'critical-hits' && testIWR(i, formalDescription),
		);
		const appliedImmunity = applicableImmunities.find(
			(i) => !hasImmunityRedirection(i, immunities, irRedirects.immunities),
		);
		if (appliedImmunity) {
			applications.push({
				category: 'immunity',
				type: appliedImmunity.label ?? appliedImmunity.applicationLabel ?? getIWRTypeLabel('immunity', appliedImmunity.type),
				adjustment: -1 * instanceTotal,
			});
			continue;
		}

		const instanceImmunityApps = [];
		let redirectedFromImmunity = null;
		for (const immunity of applicableImmunities) {
			const redirect = irRedirects.immunities.find((ir) =>
				hasImmunityRedirection(immunity, immunities, [ir]),
			);
			const redirectLabel = redirect ? getIWRTypeLabel('immunity', redirect.to) : '???';
			if (redirect) redirectedFromImmunity = redirect.to;
			instanceImmunityApps.push({
				category: 'immunity',
				type: immunity.typeLabel ?? immunity.label ?? getIWRTypeLabel('immunity', immunity.type),
				adjustment: 0,
				redirect: redirectLabel,
			});
		}

		const critImmunity = immunities.find((i) => i.type === 'critical-hits' && testIWR(i, formalDescription));
		const isCriticalSuccess = roll?.options?.degreeOfSuccess === DEGREE_OF_SUCCESS_CRITICAL_SUCCESS;
		const critImmuneTotal = typeof instance.critImmuneTotal === 'number' ? instance.critImmuneTotal : instanceTotal;
		const critImmunityApplies = isCriticalSuccess && Boolean(critImmunity) && critImmuneTotal < instanceTotal;

		if (critImmunityApplies) {
			instanceImmunityApps.push({
				category: 'immunity',
				type: critImmunity.label ?? critImmunity.applicationLabel ?? getIWRTypeLabel('immunity', critImmunity.type),
				adjustment: -1 * (instanceTotal - critImmuneTotal),
			});
		}

		const precisionImmunity = immunities.find((i) => i.type === 'precision');
		const rawPrecision = typeof instance.componentTotal === 'function' ? Number(instance.componentTotal('precision')) || 0 : 0;
		const precisionDamage = critImmunityApplies ? Math.floor(rawPrecision / 2) : rawPrecision;
		if (precisionDamage > 0 && testIWR(precisionImmunity, [...formalDescription, 'damage:component:precision'])) {
			const maxReducible = critImmunityApplies ? critImmuneTotal : instanceTotal;
			if (maxReducible > 0) {
				instanceImmunityApps.push({
					category: 'immunity',
					type: precisionImmunity.applicationLabel ?? precisionImmunity.label ?? getIWRTypeLabel('immunity', precisionImmunity.type),
					adjustment: -1 * Math.min(precisionDamage, maxReducible),
				});
			}
		}

		applications.push(...instanceImmunityApps);
		const immunityDelta = instanceImmunityApps.reduce((sum, app) => sum + app.adjustment, 0);
		const afterImmunities = Math.max(instanceTotal + immunityDelta, 0);

		if (instance.persistent && !instance.options?.evaluatePersistent) {
			persistent.push(instance);
		}

		if (afterImmunities === 0) continue;

		survivingInstances.push({
			instance,
			type: instance.type,
			formalDescription,
			instanceTotal,
			afterImmunities,
			afterWeaknesses: afterImmunities,
			critImmuneTotal,
			isCriticalSuccess,
			precisionDamage,
			precisionImmunity,
			splashDamage: typeof instance.componentTotal === 'function' ? Number(instance.componentTotal('splash')) || 0 : 0,
			applicableImmunities,
			redirectedFromImmunity,
		});
	}

	// Step 2: Weaknesses (each weakness applies at most once per single effect; multiple weaknesses can stack)
	const immediateInstances = instances.filter((i) => !i.persistent || i.options?.evaluatePersistent);
	const applyOnceWeaknesses = weaknesses.filter(
		(w) => w.applyOnce && immediateInstances.some((i) => testIWR(w, [...(i.formalDescription ?? []), ...rollOptionList])),
	);
	const damageWeaknesses = weaknesses.filter((w) => !applyOnceWeaknesses.includes(w));

	for (const weakness of damageWeaknesses) {
		const value = Number(weakness?.value) || 0;
		if (value <= 0) continue;

		const matching = survivingInstances.filter((entry) => {
			if (weakness.type === 'splash-damage') {
				return entry.splashDamage > 0;
			}
			if (weakness.type === 'precision') {
				return entry.precisionDamage > 0 && testIWR(weakness, [...entry.formalDescription, 'damage:component:precision']);
			}
			return testIWR(weakness, entry.formalDescription);
		});

		if (matching.length === 0) continue;

		// Add weakness once to the first matching surviving instance before resistances are evaluated.
		matching[0].afterWeaknesses += value;
		applications.push({
			category: 'weakness',
			type: weakness.applicationLabel ?? weakness.label ?? getIWRTypeLabel('weakness', weakness.type),
			adjustment: value,
		});
	}

	for (const weakness of applyOnceWeaknesses) {
		const value = Number(weakness?.value) || 0;
		if (value <= 0) continue;
		applications.push({
			category: 'weakness',
			type: weakness.typeLabel ?? weakness.applicationLabel ?? weakness.label ?? getIWRTypeLabel('weakness', weakness.type),
			adjustment: value,
		});
	}

	// Step 3: Resistances (after weaknesses; each resistance applies at most once; each damage type gets at most one)
	const groupMap = new Map();
	for (const entry of survivingInstances) {
		if (!groupMap.has(entry.type)) {
			groupMap.set(entry.type, {
				damageType: entry.type,
				instances: [],
				ignoredCandidates: [],
				zeroRedirectCandidates: [],
			});
		}
		groupMap.get(entry.type).instances.push(entry);
	}
	const groups = [...groupMap.values()];

	if (groups.length > 0 && resistances.length > 0) {
		const weights = Array.from({ length: resistances.length }, () => new Array(groups.length).fill(0));
		const edgeMeta = Array.from({ length: resistances.length }, () => new Array(groups.length).fill(null));

		for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
			const group = groups[gIdx];
			const representativeEntry = group.instances[0];

			// Precompute working resistance statuses for redirect lookups within this group
			const groupWorkingResistances = resistances.map((r) => {
				const anyIgnored = group.instances.some((entry) =>
					ignoredResistances.some((ir) => testIgnoredResistance(ir, entry.formalDescription, ResistanceCtor)),
				);
				return {
					resistance: r,
					ignored: anyIgnored,
					value: Math.max(...group.instances.map((entry) => getResistanceDoubledValue(r, entry.formalDescription))),
				};
			});

			for (let rIdx = 0; rIdx < resistances.length; rIdx += 1) {
				const resistance = resistances[rIdx];
				let reducibleDamage = 0;
				let effectiveValue = 0;
				let matchedNonIgnored = false;
				let matchedIgnored = false;
				let ignoredLabel = null;
				let sampleFormalDescription = representativeEntry.formalDescription;

				for (const entry of group.instances) {
					let applicable = false;
					let cap = 0;

					if (resistance.type === 'critical-hits') {
						const maxResistable = entry.instanceTotal - entry.critImmuneTotal;
						if (entry.isCriticalSuccess && maxResistable > 0) {
							applicable = true;
							cap = Math.min(getResistanceDoubledValue(resistance, entry.formalDescription), maxResistable);
						}
					} else if (resistance.type === 'precision') {
						if (
							entry.precisionDamage > 0 &&
							!entry.precisionImmunity &&
							testIWR(resistance, [...entry.formalDescription, 'damage:component:precision'])
						) {
							applicable = true;
							cap = Math.min(getResistanceDoubledValue(resistance, entry.formalDescription), entry.precisionDamage);
						}
					} else {
						const blockedBySameImmunity = entry.applicableImmunities.some(
							(imm) =>
								imm.type === resistance.type &&
								(imm.exceptions ?? []).every((e) => (resistance.exceptions ?? []).includes(e)),
						);
						if (!blockedBySameImmunity && testIWR(resistance, entry.formalDescription)) {
							applicable = true;
							cap = getResistanceDoubledValue(resistance, entry.formalDescription);
						}
					}

					if (!applicable) continue;

					const matchingIgnored = ignoredResistances.find((ir) =>
						testIgnoredResistance(ir, entry.formalDescription, ResistanceCtor),
					);
					if (matchingIgnored) {
						matchedIgnored = true;
						ignoredLabel = matchingIgnored.typeLabel ?? getIWRTypeLabel('resistance', matchingIgnored.type);
						continue;
					}

					matchedNonIgnored = true;
					reducibleDamage += entry.afterWeaknesses;
					if (cap > effectiveValue) effectiveValue = cap;
					sampleFormalDescription = entry.formalDescription;
				}

				if (!matchedNonIgnored) {
					if (matchedIgnored) {
						group.ignoredCandidates.push({
							label: ignoredLabel ?? getIWRTypeLabel('resistance', resistance.type),
							value: getResistanceDoubledValue(resistance, representativeEntry.formalDescription),
						});
					}
					continue;
				}

				const label = resistance.applicationLabel ?? resistance.label ?? getIWRTypeLabel('resistance', resistance.type);
				let reduction = Math.min(reducibleDamage, effectiveValue);
				let redirectLabel = null;

				if (irRedirects.resistances.length > 0) {
					const redirectInfo = getResistanceRedirection({
						immunities,
						resistances: groupWorkingResistances,
						candidate: resistance,
						candidateValue: effectiveValue,
						redirects: irRedirects.resistances,
						formalDescription: sampleFormalDescription,
					});
					if (redirectInfo) {
						reduction = Math.min(reducibleDamage, redirectInfo.value ?? 0);
						if (redirectInfo.redirect.to !== representativeEntry.redirectedFromImmunity) {
							redirectLabel = getIWRTypeLabel('resistance', redirectInfo.redirect.to);
						}
						if (reduction === 0) {
							group.zeroRedirectCandidates.push({ label, redirectLabel, value: effectiveValue });
						}
					}
				}

				if (reduction > 0) {
					weights[rIdx][gIdx] = reduction;
					edgeMeta[rIdx][gIdx] = { label, reduction, redirectLabel };
				}
			}
		}

		const matches = solveMaximumWeightMatching(weights);
		const matchedGroups = new Set();

		for (const match of matches) {
			const meta = edgeMeta[match.row][match.col];
			if (!meta) continue;
			matchedGroups.add(match.col);
			const app = {
				category: 'resistance',
				type: meta.label,
				adjustment: -1 * meta.reduction,
				ignored: false,
			};
			if (meta.redirectLabel) app.redirect = meta.redirectLabel;
			applications.push(app);
		}

		for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
			if (matchedGroups.has(gIdx)) continue;
			const group = groups[gIdx];
			if (group.zeroRedirectCandidates.length > 0) {
				const bestRedirect = group.zeroRedirectCandidates.reduce((best, item) =>
					!best || item.value > best.value ? item : best, null);
				const app = {
					category: 'resistance',
					type: bestRedirect.label,
					adjustment: 0,
					ignored: false,
				};
				if (bestRedirect.redirectLabel) app.redirect = bestRedirect.redirectLabel;
				applications.push(app);
			} else if (group.ignoredCandidates.length > 0) {
				const bestIgnored = group.ignoredCandidates.reduce((best, item) =>
					!best || item.value > best.value ? item : best, null);
				applications.push({
					category: 'resistance',
					type: bestIgnored.label,
					adjustment: 0,
					ignored: true,
				});
			}
		}
	}

	sortApplications(applications);
	const adjustment = applications.reduce((sum, app) => sum + app.adjustment, 0);
	const finalDamage = Math.max(getRollTotal(roll) + adjustment, 0);

	return { finalDamage, applications, persistent };
}

async function createPersistentDamageConditions(actor, persistentInstances, roll, rollOptions) {
	if (!persistentInstances.length || !actor?.hitPoints?.max) return [];
	const systemId = getSystemId();
	const conditionManager = game[systemId]?.ConditionManager ?? game.pf2e?.ConditionManager;
	const baseCondition = conditionManager?.getCondition?.('persistent-damage');
	if (!baseCondition || typeof actor.createEmbeddedDocuments !== 'function') return [];

	const config = getSystemConfig();
	const effectTraits = config.effectTraits ?? {};
	const optionArray = rollOptions instanceof Set ? [...rollOptions] : Array.isArray(rollOptions) ? rollOptions : [];
	const traits = [...new Set(optionArray.map((o) => String(o).replace(/^origin:action:trait:/, '')))]
		.filter((t) => t in effectTraits);

	const toCreate = persistentInstances.map((instance) => {
		const condition = baseCondition.toObject();
		condition.system.persistent = {
			formula: instance.head?.expression ?? instance.formula ?? '1',
			damageType: instance.type,
			dc: 15,
			criticalHit: roll?.options?.degreeOfSuccess === DEGREE_OF_SUCCESS_CRITICAL_SUCCESS,
		};
		condition.system.traits = { value: traits, otherTags: [] };
		return condition;
	});

	return (await actor.createEmbeddedDocuments('Item', toCreate)) ?? [];
}

function injectApplicationsIntoDamageContent(content, applications, visibility) {
	if (typeof content !== 'string' || !applications.length) return content;

	const existingMatch = content.match(/(<span\b[^>]*\bclass="[^"]*\biwr\b[^"]*"[^>]*\bdata-applications=")([^"]*)("[^>]*>)/i);
	if (existingMatch) {
		let existingApps = [];
		try {
			const parsed = JSON.parse(unescapeHtmlAttr(existingMatch[2]));
			if (Array.isArray(parsed)) existingApps = parsed;
		} catch (_error) {
			existingApps = [];
		}
		const merged = sortApplications([...applications, ...existingApps]);
		const serialized = escapeHtmlAttr(JSON.stringify(merged));
		return content.replace(existingMatch[0], `${existingMatch[1]}${serialized}${existingMatch[3]}`);
	}

	const serialized = escapeHtmlAttr(JSON.stringify(applications));
	const iwrSpan = `<span class="iwr" data-visibility="${escapeHtmlAttr(visibility)}" data-applications="${serialized}"><i class="fa-solid fa-circle-info small"></i></span>`;
	const statementsEnd = content.indexOf('</span>');
	if (statementsEnd !== -1) {
		return `${content.slice(0, statementsEnd + 7)}${iwrSpan}${content.slice(statementsEnd + 7)}`;
	}
	return `${content}${iwrSpan}`;
}

function injectPersistentIntoDamageContent(content, persistentCreated) {
	if (typeof content !== 'string' || !persistentCreated.length) return content;
	if (content.includes('class="persistent"')) return content;

	const items = persistentCreated
		.map((condition) => condition?.system?.persistent?.damage?.formula ?? condition?.system?.persistent?.formula)
		.filter(Boolean)
		.map((formula) => `<li>${escapeHtmlText(formula)}</li>`)
		.join('');
	if (!items) return content;

	const block = `<section class="persistent"><h4>Persistent Damage</h4><ul>${items}</ul></section>`;
	const closingSection = content.lastIndexOf('</section>');
	if (closingSection !== -1) {
		return `${content.slice(0, closingSection)}${block}${content.slice(closingSection)}`;
	}
	return `${content}${block}`;
}

function onPreCreateChatMessage(message) {
	if (!pendingDamageContexts.length) return;
	const systemId = getSystemId();
	const systemFlags = message?.flags?.[systemId];
	if (systemFlags?.context?.type !== 'damage-taken') return;

	const contextIndex = pendingDamageContexts.findIndex((ctx) => {
		if (ctx.systemId !== systemId) return false;
		const appliedUuid = systemFlags?.appliedDamage?.uuid;
		if (appliedUuid && ctx.actorUuid) return appliedUuid === ctx.actorUuid;
		return true;
	});
	if (contextIndex === -1) return;

	const ctx = pendingDamageContexts.splice(contextIndex, 1)[0];
	const updates = {};

	let content = typeof message.content === 'string' ? message.content : '';
	if (ctx.applications.length > 0) {
		content = injectApplicationsIntoDamageContent(content, ctx.applications, ctx.visibility);
	}
	if (ctx.persistentCreated.length > 0) {
		content = injectPersistentIntoDamageContent(content, ctx.persistentCreated);
		const persistentIds = ctx.persistentCreated.map((c) => c.id).filter(Boolean);
		if (persistentIds.length > 0) {
			const existingApplied = systemFlags?.appliedDamage;
			if (existingApplied && typeof existingApplied === 'object') {
				updates[`flags.${systemId}.appliedDamage.persistent`] = [
					...(Array.isArray(existingApplied.persistent) ? existingApplied.persistent : []),
					...persistentIds,
				];
			} else if (ctx.actorUuid) {
				updates[`flags.${systemId}.appliedDamage`] = {
					uuid: ctx.actorUuid,
					isHealing: false,
					shield: null,
					persistent: persistentIds,
					updates: [],
				};
			}
		}
	}

	if (content !== message.content) {
		updates.content = content;
	}
	if (Object.keys(updates).length > 0 && typeof message.updateSource === 'function') {
		message.updateSource(updates);
	}
}

async function applyErrataResistanceDamage(wrapped, ...callArgs) {
	const [args] = callArgs;
	if (
		!isFeatureEnabled() ||
		!args ||
		args.final ||
		args.skipIWR ||
		typeof args.damage === 'number' ||
		!Array.isArray(args.damage?.instances) ||
		this?.isDead ||
		!isSystemIWREnabled() ||
		getRollTotal(args.damage) < 0
	) {
		return wrapped.apply(this, callArgs);
	}

	const roll = args.damage;
	const rollOptions = args.rollOptions instanceof Set
		? args.rollOptions
		: new Set(Array.isArray(args.rollOptions) ? args.rollOptions : []);
	const errataResult = applyErrataIWR(this, roll, rollOptions);
	const persistentCreated = await createPersistentDamageConditions(this, errataResult.persistent, roll, rollOptions);

	const hasInternalTotal = Object.prototype.hasOwnProperty.call(roll, '_total');
	const originalInternalTotal = roll._total;
	const hasOwnTotal = Object.prototype.hasOwnProperty.call(roll, 'total');
	const originalOwnTotal = roll.total;

	const pendingContext = {
		actorUuid: this?.uuid ?? null,
		systemId: getSystemId(),
		applications: errataResult.applications,
		persistentCreated,
		visibility: this?.hasPlayerOwner ? 'all' : 'gm',
	};
	pendingDamageContexts.push(pendingContext);

	try {
		if (hasInternalTotal || !hasOwnTotal) {
			roll._total = errataResult.finalDamage;
		}
		if (hasOwnTotal) {
			roll.total = errataResult.finalDamage;
		}
		const forwardedArgs = { ...args, skipIWR: true };
		return await wrapped.call(this, forwardedArgs, ...callArgs.slice(1));
	} finally {
		if (hasInternalTotal) {
			roll._total = originalInternalTotal;
		} else if (!hasOwnTotal) {
			delete roll._total;
		}
		if (hasOwnTotal) {
			roll.total = originalOwnTotal;
		}
		const idx = pendingDamageContexts.indexOf(pendingContext);
		if (idx !== -1) pendingDamageContexts.splice(idx, 1);
	}
}

function registerApplyDamageHandler(id, priority, handler) {
	const prototype = CONFIG.Actor?.documentClass?.prototype;
	if (!prototype || typeof prototype.applyDamage !== 'function') return;

	let handlers = prototype[APPLY_DAMAGE_HANDLERS];
	if (!handlers) {
		handlers = [];
		Object.defineProperty(prototype, APPLY_DAMAGE_HANDLERS, { value: handlers });
		const dispatch = function (wrapped, ...callArgs) {
			const run = (index, args) => {
				if (index >= handlers.length) return wrapped.apply(this, args);
				return handlers[index].handler.call(this, (...nextArgs) => run(index + 1, nextArgs), ...args);
			};
			return run(0, callArgs);
		};
		if (globalThis.libWrapper?.register) {
			globalThis.libWrapper.register(MODULE_ID, APPLY_DAMAGE_TARGET, dispatch, 'WRAPPER');
		} else {
			const original = prototype.applyDamage;
			prototype.applyDamage = function (...callArgs) {
				return dispatch.call(this, original, ...callArgs);
			};
		}
	}

	if (handlers.some((entry) => entry.id === id)) return;
	handlers.push({ id, priority, handler });
	handlers.sort((a, b) => a.priority - b.priority);
}

function installErrataResistance() {
	if (!isPf2FamilySystem()) return;
	registerApplyDamageHandler('errata-resistance', 20, applyErrataResistanceDamage);
}

Hooks.once('ready', installErrataResistance);
Hooks.on('preCreateChatMessage', onPreCreateChatMessage);

export {
	applyErrataIWR,
	solveMaximumWeightMatching,
	injectApplicationsIntoDamageContent,
	injectPersistentIntoDamageContent,
};
