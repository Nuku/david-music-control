import { MODULE_ID } from './settings.js';

const BOSS_FLAG_KEY = 'boss';
const DESPERATION_EFFECT_SLUG = 'boss-desperate';
const SOCKET_EVENT = `module.${MODULE_ID}`;
const BOSS_STAGE_EFFECT_SOCKET_TYPE = 'bossStageEffect';
const MAX_STAGES = 3;
const REQUIRED_LEVEL_OVER_PARTY = 2;
const TRANSITION_GUARD_WINDOW_MS = 2000;
const POST_TRANSITION_CLEANUP_DELAY_MS = 500;

const STAGE_EFFECT_TIERS = {
	1: {
		tier: 1,
		durationMs: 2600,
		particleCount: 30,
		ringCount: 1,
		shakePx: 4,
		shakeMs: 360,
		colors: ['#ff6b4a', '#e63946', '#f4a261', '#ffd166'],
		subtitle: 'Stage 2 of 3',
		tagline: 'Refuses to Fall',
	},
	2: {
		tier: 2,
		durationMs: 3400,
		particleCount: 68,
		ringCount: 2,
		shakePx: 9,
		shakeMs: 560,
		colors: ['#ff3b30', '#ff9f1c', '#ffd166', '#fff1c1', '#c1121f'],
		subtitle: 'Final Stage — 3 of 3',
		tagline: 'Unleashes Everything',
	},
	3: {
		tier: 3,
		durationMs: 4200,
		particleCount: 120,
		ringCount: 3,
		shakePx: 12,
		shakeMs: 650,
		colors: ['#ffffff', '#fff3b0', '#ffd166', '#f4a261', '#e63946'],
		subtitle: 'All 3 Stages Complete',
		tagline: 'Victory',
	},
};

let activeEffectCleanup = null;

const ZERO_HP_CONDITIONS = new Set(['prone', 'wounded', 'dying', 'dead']);
const ALWAYS_REMOVE_CONDITIONS = new Set(['prone', 'wounded', 'dying', 'dead', 'persistent-damage']);
const REMOVE_STATUS_EFFECTS = new Set(['prone', 'wounded', 'dying', 'dead']);
const NEGATIVE_CONDITIONS = new Set([
	'blinded',
	'broken',
	'clumsy',
	'confused',
	'controlled',
	'dazzled',
	'deafened',
	'doomed',
	'drained',
	'dying',
	'encumbered',
	'enfeebled',
	'fascinated',
	'fatigued',
	'flat-footed',
	'fleeing',
	'frightened',
	'grabbed',
	'immobilized',
	'off-guard',
	'paralyzed',
	'persistent-damage',
	'petrified',
	'prone',
	'restrained',
	'sickened',
	'slowed',
	'stunned',
	'stupefied',
	'unconscious',
	'wounded',
]);

const pendingTransitions = new Map();
const recentStageTransitions = new Map();
const postTransitionTimers = new Map();

function supportsBossStages() {
	return ['pf2e', 'sf2e'].includes(game.system?.id);
}

function isFeatureEnabled() {
	return supportsBossStages() && Boolean(game.settings?.get?.(MODULE_ID, 'enableBossStages'));
}

function isActiveGM() {
	if (!game.user?.isGM) return false;
	const activeGM = game.users?.activeGM;
	return !activeGM || activeGM.id === game.user.id;
}

function escapeHTML(value) {
	return String(value ?? '').replace(/[&<>"']/g, (character) => ({
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		"'": '&#39;',
	}[character]));
}

function getActorLevel(actor) {
	const raw = actor?.system?.details?.level?.value ?? actor?.level;
	const level = Number(raw);
	return Number.isFinite(level) ? level : null;
}

function getPartyMembers() {
	const actors = [...(game.actors ?? [])];
	const activeParty = game.actors?.party
		?? actors.find((actor) => actor?.type === 'party' && actor.active)
		?? actors.find((actor) => actor?.type === 'party');

	const partyMembers = [...(activeParty?.members ?? [])].filter((member) => member?.type === 'character');
	if (partyMembers.length > 0) return partyMembers;

	return actors.filter((actor) => actor?.type === 'character' && actor.hasPlayerOwner);
}

function getPartyAverageLevel() {
	const members = getPartyMembers();
	const levels = members.map(getActorLevel).filter((level) => level !== null);
	if (!levels.length) return null;
	const total = levels.reduce((sum, level) => sum + level, 0);
	return total / levels.length;
}

function getBossState(actor) {
	const raw = actor?.getFlag?.(MODULE_ID, BOSS_FLAG_KEY) ?? actor?.flags?.[MODULE_ID]?.[BOSS_FLAG_KEY];
	if (!raw || typeof raw !== 'object' || !raw.active) return null;
	return {
		active: true,
		stage: Math.max(1, Math.min(MAX_STAGES, Number(raw.stage) || 1)),
		maxStages: Math.max(1, Number(raw.maxStages) || MAX_STAGES),
		drops: Math.max(0, Number(raw.drops) || 0),
		defeated: Boolean(raw.defeated),
		originalSourceMaxHp: Number.isFinite(Number(raw.originalSourceMaxHp)) ? Number(raw.originalSourceMaxHp) : null,
		bossMaxHp: Number.isFinite(Number(raw.bossMaxHp)) ? Number(raw.bossMaxHp) : null,
		dropHistory: Array.isArray(raw.dropHistory) ? raw.dropHistory.slice() : [],
	};
}

function isBossEligible(actor) {
	if (!actor || actor.type !== 'npc') return false;
	const monsterLevel = getActorLevel(actor);
	const partyAverage = getPartyAverageLevel();
	if (monsterLevel === null || partyAverage === null) return false;
	return monsterLevel >= partyAverage + REQUIRED_LEVEL_OVER_PARTY;
}

function formatAverageLevel(average) {
	if (!Number.isFinite(average)) return '?';
	return Number.isInteger(average) ? String(average) : average.toFixed(1);
}

function getItemSlug(item) {
	return String(item?.slug ?? item?.system?.slug ?? '').trim().toLowerCase();
}

function isPersistentDamageCondition(item) {
	if (item?.type !== 'condition') return false;
	const slug = getItemSlug(item);
	const systemSlug = String(item?.system?.slug ?? '').trim().toLowerCase();
	return slug === 'persistent-damage'
		|| slug.startsWith('persistent-damage-')
		|| systemSlug === 'persistent-damage'
		|| systemSlug.startsWith('persistent-damage-')
		|| Boolean(item?.system?.persistent);
}

function resolveActorByUuid(uuid) {
	if (typeof uuid !== 'string' || !uuid) return null;
	if (typeof fromUuidSync === 'function') {
		try {
			const doc = fromUuidSync(uuid);
			if (doc?.documentName === 'Actor' || doc?.type) return doc;
			if (doc?.actor) return doc.actor;
		} catch (_error) {
			// Fall through to collection lookup.
		}
	}

	const actors = [...(game.actors ?? [])];
	const direct = actors.find((candidate) => candidate?.uuid === uuid);
	if (direct) return direct;

	const match = uuid.match(/Actor\.([^.]+)$/);
	if (match) return game.actors?.get?.(match[1]) ?? actors.find((candidate) => candidate?.id === match[1]) ?? null;
	return null;
}

function getGrantorItem(item, hostActor) {
	if (item?.grantedBy && typeof item.grantedBy === 'object') return item.grantedBy;
	const systemId = game.system?.id ?? 'pf2e';
	const grantorId = item?.flags?.[systemId]?.grantedBy?.id
		?? item?.flags?.pf2e?.grantedBy?.id
		?? item?.flags?.sf2e?.grantedBy?.id;
	if (!grantorId) return null;
	return hostActor?.items?.get?.(grantorId)
		?? [...(hostActor?.items ?? [])].find((candidate) => candidate?.id === grantorId)
		?? null;
}

function resolveOriginActor(item, hostActor, seen = new Set()) {
	if (!item || seen.has(item)) return null;
	seen.add(item);

	if (item.origin && typeof item.origin === 'object' && (item.origin.type || item.origin.uuid)) {
		return item.origin;
	}

	const systemId = game.system?.id ?? 'pf2e';
	const originUuid = item.system?.context?.origin?.actor
		?? item.flags?.[systemId]?.origin?.actor
		?? item.flags?.pf2e?.origin?.actor
		?? item.flags?.sf2e?.origin?.actor
		?? (typeof item.origin === 'string' ? item.origin : null);

	if (originUuid) {
		const resolved = resolveActorByUuid(originUuid);
		if (resolved) return resolved;
	}

	const grantor = getGrantorItem(item, hostActor);
	if (grantor) return resolveOriginActor(grantor, hostActor, seen);

	return null;
}

function isOtherPCActor(originActor, hostActor) {
	if (!originActor) return false;
	if (originActor === hostActor) return false;
	if (originActor.uuid && hostActor?.uuid && originActor.uuid === hostActor.uuid) return false;
	if (!originActor.uuid && originActor.id && hostActor?.id && originActor.id === hostActor.id) return false;
	return originActor.type === 'character'
		|| originActor.hasPlayerOwner === true
		|| originActor.alliance === 'party';
}

function isBossDesperationEffect(item) {
	return item?.type === 'effect' && item.flags?.[MODULE_ID]?.bossDesperation === true;
}

function isBossDesperate(actor) {
	if (!actor || actor.type !== 'npc') return false;
	const boss = getBossState(actor);
	if (!boss || boss.defeated) return false;
	return boss.stage >= boss.maxStages
		|| [...(actor.items ?? [])].some(isBossDesperationEffect);
}

function getActorFromChatMessage(message) {
	if (message?.actor) return message.actor;
	const speaker = message?.speaker;
	if (!speaker) return null;
	const scene = speaker.scene ? game.scenes?.get?.(speaker.scene) : game.scenes?.current;
	if (speaker.token) {
		const tokenDoc = scene?.tokens?.get?.(speaker.token)
			?? globalThis.canvas?.tokens?.placeables?.find((placeable) => placeable.document?.id === speaker.token)?.document;
		if (tokenDoc?.actor) return tokenDoc.actor;
	}
	return speaker.actor ? game.actors?.get?.(speaker.actor) ?? null : null;
}

function isSpellOriginMessage(message) {
	if (message?.item?.type === 'spell') return true;
	const systemId = game.system?.id ?? 'pf2e';
	const originType = message?.flags?.[systemId]?.origin?.type
		?? message?.flags?.pf2e?.origin?.type
		?? message?.flags?.sf2e?.origin?.type;
	return originType === 'spell';
}

function bumpInlineCheckDCsInContent(content, delta = 1) {
	if (typeof content !== 'string' || !content || !delta) return content;

	let updated = content;

	// 1. Raw PF2e/SF2e inline @Check[...] tags with static integer DCs (skip resolve(...) dynamic DCs).
	updated = updated.replace(/@Check\[([^\]]+)\]/gi, (fullMatch, params) => {
		const nextParams = params.replace(/(\bdc\s*:\s*)(\d+)\b/gi, (_dcMatch, prefix, value) => {
			return `${prefix}${Number(value) + delta}`;
		});
		return nextParams === params ? fullMatch : `@Check[${nextParams}]`;
	});

	// 2. Already-enriched <a ... data-pf2-dc="28" ...>...</a> inline check buttons.
	updated = updated.replace(/<a\b([^>]*\bdata-pf2-dc\s*=\s*["'](\d+)["'][^>]*)>([\s\S]*?)<\/a>/gi, (fullMatch, attrs, dcStr, inner) => {
		if (/data-dmc-desperate-dc\s*=/i.test(attrs)) return fullMatch;
		const oldDc = Number(dcStr);
		if (!Number.isFinite(oldDc)) return fullMatch;
		const newDc = oldDc + delta;
		const nextAttrs = `${attrs.replace(/(\bdata-pf2-dc\s*=\s*["'])\d+(["'])/i, `$1${newDc}$2`)} data-dmc-desperate-dc="1"`;
		const nextInner = inner.replace(new RegExp(`(\\bDC\\s*)${oldDc}\\b`, 'g'), `$1${newDc}`);
		return `<a${nextAttrs}>${nextInner}</a>`;
	});

	return updated;
}

function applyDesperateSheetDCs(actor, root) {
	if (!root?.querySelectorAll || !isBossDesperate(actor)) return;

	const links = root.querySelectorAll('a.inline-check[data-pf2-dc], a[data-pf2-dc]');
	for (const link of links) {
		if (link.dataset?.dmcDesperateDc === '1') continue;
		// Skip spellcasting section: spell DCs already receive +1 from the spell-dc FlatModifier.
		if (link.closest?.('.spellcasting, .spellcasting-entry, [data-tab="spells"]')) continue;

		const oldDc = Number(link.dataset?.pf2Dc ?? link.getAttribute?.('data-pf2-dc'));
		if (!Number.isFinite(oldDc)) continue;
		const newDc = oldDc + 1;

		if (link.dataset) {
			link.dataset.pf2Dc = String(newDc);
			link.dataset.dmcDesperateDc = '1';
		} else {
			link.setAttribute?.('data-pf2-dc', String(newDc));
			link.setAttribute?.('data-dmc-desperate-dc', '1');
		}

		const dcRegex = new RegExp(`(\\bDC\\s*)${oldDc}\\b`, 'g');
		const labelEl = link.querySelector?.('.label') ?? link;
		if (typeof labelEl.innerHTML === 'string' && dcRegex.test(labelEl.innerHTML)) {
			labelEl.innerHTML = labelEl.innerHTML.replace(dcRegex, `$1${newDc}`);
		}
	}
}

function createDesperationEffect() {
	return {
		name: 'Desperate (Final Stage)',
		type: 'effect',
		img: 'icons/svg/blood.svg',
		flags: { [MODULE_ID]: { bossDesperation: true } },
		system: {
			slug: DESPERATION_EFFECT_SLUG,
			description: {
				value: '<p>Cornered in its final stage, the boss fights with reckless desperation: <strong>-2 to AC and all saving throws</strong>, and <strong>+1 to attack rolls and DCs</strong>.</p>',
			},
			duration: { value: -1, unit: 'unlimited', sustained: false, expiry: null },
			rules: [
				{ key: 'FlatModifier', selector: 'ac', value: -2, label: 'Desperate' },
				{ key: 'FlatModifier', selector: 'saving-throw', value: -2, label: 'Desperate' },
				{ key: 'FlatModifier', selector: 'attack-roll', value: 1, label: 'Desperate' },
				{ key: 'FlatModifier', selector: 'spell-dc', value: 1, label: 'Desperate' },
				{ key: 'FlatModifier', selector: 'class-dc', value: 1, label: 'Desperate' },
			],
		},
	};
}

async function applyDesperationEffect(actor) {
	const existing = [...(actor?.items ?? [])].filter(isBossDesperationEffect);
	if (existing.length > 0 || typeof actor?.createEmbeddedDocuments !== 'function') return false;
	await actor.createEmbeddedDocuments('Item', [createDesperationEffect()]);
	return true;
}

async function removeDesperationEffect(actor) {
	const existing = [...(actor?.items ?? [])].filter(isBossDesperationEffect);
	if (!existing.length || typeof actor?.deleteEmbeddedDocuments !== 'function') return false;
	await actor.deleteEmbeddedDocuments('Item', existing.map((item) => item.id).filter(Boolean));
	return true;
}

function collectItemsToClear(actor) {
	const items = [...(actor?.items ?? [])];
	const effectIds = new Set();
	const idsToDelete = [];
	const removedNames = [];

	// First pass: negative effects originating from other PCs.
	for (const item of items) {
		if (item?.type !== 'effect' || isBossDesperationEffect(item)) continue;
		const originActor = resolveOriginActor(item, actor);
		if (!isOtherPCActor(originActor, actor)) continue;
		if (item.id) {
			effectIds.add(item.id);
			idsToDelete.push(item.id);
			removedNames.push(item.name || getItemSlug(item) || 'Effect');
		}
	}

	// Second pass: prone/wounded/dying/dead, persistent damage, PC-originated conditions, and standalone negative conditions.
	for (const item of items) {
		if (item?.type !== 'condition') continue;
		const slug = getItemSlug(item);
		const isPersistent = isPersistentDamageCondition(item);
		const grantor = getGrantorItem(item, actor);
		const grantorRemoved = Boolean(grantor?.id && effectIds.has(grantor.id));

		// Locked conditions granted by an effect we are already deleting are cleaned up with that effect.
		if (item.isLocked && grantorRemoved) continue;
		// If persistent damage is locked by an effect item (not a passive ability), delete the granting effect.
		if (item.isLocked) {
			if (isPersistent && grantor?.type === 'effect' && !isBossDesperationEffect(grantor) && grantor.id) {
				effectIds.add(grantor.id);
				idsToDelete.push(grantor.id);
				removedNames.push(grantor.name || item.name || slug || 'Persistent Damage');
			}
			continue;
		}

		const originActor = resolveOriginActor(item, actor);
		const shouldRemove = ALWAYS_REMOVE_CONDITIONS.has(slug)
			|| isPersistent
			|| isOtherPCActor(originActor, actor)
			|| (!originActor && NEGATIVE_CONDITIONS.has(slug));

		if (shouldRemove && item.id) {
			idsToDelete.push(item.id);
			removedNames.push(item.name || slug);
		}
	}

	return { idsToDelete, removedNames };
}

function collectZeroHpConditionIds(actor) {
	const ids = [];
	for (const item of [...(actor?.items ?? [])]) {
		if (item?.type !== 'condition' || !item.id || item.isLocked) continue;
		const slug = getItemSlug(item);
		const systemSlug = String(item?.system?.slug ?? '').trim().toLowerCase();
		if (ZERO_HP_CONDITIONS.has(slug) || ZERO_HP_CONDITIONS.has(systemSlug)) {
			ids.push(item.id);
		}
	}
	return ids;
}

async function stripZeroHpConditions(actor) {
	if (!actor || typeof actor.deleteEmbeddedDocuments !== 'function') return;

	const firstPassIds = collectZeroHpConditionIds(actor);
	if (firstPassIds.length) {
		await actor.deleteEmbeddedDocuments('Item', firstPassIds);
	}

	// Removing Dying in PF2e/SF2e can automatically add or increment Wounded;
	// check once more so any newly-added Wounded/Prone/Dying/Dead is stripped too.
	const secondPassIds = collectZeroHpConditionIds(actor);
	if (secondPassIds.length) {
		await actor.deleteEmbeddedDocuments('Item', secondPassIds);
	}
}

function collectStatusActiveEffectsToClear(actor) {
	const effects = [...(actor?.effects ?? [])];
	const ids = [];
	for (const effect of effects) {
		if (!effect?.id) continue;
		const statuses = effect.statuses && typeof effect.statuses[Symbol.iterator] === 'function'
			? [...effect.statuses]
			: [];
		const coreStatusId = String(effect.flags?.core?.statusId ?? '').trim().toLowerCase();
		const effectName = String(effect.name ?? '').trim().toLowerCase();
		const matchesStatus = statuses.some((status) => REMOVE_STATUS_EFFECTS.has(String(status).toLowerCase()))
			|| REMOVE_STATUS_EFFECTS.has(coreStatusId)
			|| REMOVE_STATUS_EFFECTS.has(effectName);
		if (matchesStatus) {
			ids.push(effect.id);
		}
	}
	return ids;
}

function getMatchingCombatants(actor) {
	const combats = game.combats && typeof game.combats[Symbol.iterator] === 'function'
		? [...game.combats]
		: (game.combat ? [game.combat] : []);
	const seen = new Set();
	const matches = [];
	for (const combat of combats) {
		for (const combatant of [...(combat?.combatants ?? [])]) {
			if (!combatant || seen.has(combatant)) continue;
			let isMatch = false;
			if (combatant.actor === actor) isMatch = true;
			else if (actor.uuid && combatant.actor?.uuid === actor.uuid) isMatch = true;
			else if (actor.isToken && actor.token?.id && combatant.tokenId === actor.token.id) {
				isMatch = !actor.token.parent?.id || !combatant.sceneId || combatant.sceneId === actor.token.parent.id;
			}
			if (isMatch) {
				seen.add(combatant);
				matches.push(combatant);
			}
		}
	}
	return matches;
}

async function clearDefeatedState(actor) {
	const combatants = getMatchingCombatants(actor);
	for (const combatant of combatants) {
		if (combatant.defeated && typeof combatant.update === 'function') {
			await combatant.update({ defeated: false });
		}
	}

	if (typeof actor.toggleStatusEffect === 'function') {
		const activeStatuses = actor.statuses && typeof actor.statuses[Symbol.iterator] === 'function'
			? new Set([...actor.statuses].map((status) => String(status).toLowerCase()))
			: new Set();
		const effectStatuses = new Set();
		for (const effect of [...(actor.effects ?? [])]) {
			if (effect?.statuses && typeof effect.statuses[Symbol.iterator] === 'function') {
				for (const status of effect.statuses) effectStatuses.add(String(status).toLowerCase());
			}
		}
		for (const status of REMOVE_STATUS_EFFECTS) {
			if (activeStatuses.has(status) || effectStatuses.has(status) || (status === 'dead' && actor.isDead)) {
				try {
					await actor.toggleStatusEffect(status, { active: false });
				} catch (_error) {
					// Fall back to direct ActiveEffect deletion below.
				}
			}
		}
	}

	const statusEffectIds = collectStatusActiveEffectsToClear(actor);
	if (statusEffectIds.length && typeof actor.deleteEmbeddedDocuments === 'function') {
		await actor.deleteEmbeddedDocuments('ActiveEffect', statusEffectIds);
	}
}

async function clearZeroHpEffects(actor) {
	await stripZeroHpConditions(actor);
	await clearDefeatedState(actor);
}

function cancelPostTransitionCleanup(actor) {
	const key = actor?.uuid ?? actor?.id;
	if (!key) return;
	const timerId = postTransitionTimers.get(key);
	if (timerId !== undefined) {
		const cancelFn = globalThis.clearTimeout ?? globalThis.window?.clearTimeout;
		cancelFn?.(timerId);
		postTransitionTimers.delete(key);
	}
}

function schedulePostTransitionCleanup(actor, stage) {
	if (!actor || (stage !== 2 && stage !== 3)) return;
	const key = actor.uuid ?? actor.id;
	if (!key) return;

	cancelPostTransitionCleanup(actor);

	const scheduleFn = globalThis.setTimeout ?? globalThis.window?.setTimeout;
	if (typeof scheduleFn !== 'function') return;

	const timerId = scheduleFn(() => {
		if (postTransitionTimers.get(key) === timerId) {
			postTransitionTimers.delete(key);
		}
		if (!isFeatureEnabled() || !isActiveGM()) return;
		const boss = getBossState(actor);
		if (!boss || boss.defeated || boss.stage < 2) return;
		const currentHp = Number(actor.system?.attributes?.hp?.value ?? 0);
		if (!Number.isFinite(currentHp) || currentHp <= 0) return;

		void clearZeroHpEffects(actor).catch((error) => {
			console.error(`${MODULE_ID} | Delayed boss stage cleanup failed for ${actor?.name}`, error);
		});
	}, POST_TRANSITION_CLEANUP_DELAY_MS);

	postTransitionTimers.set(key, timerId);
}

async function makeBoss(actor) {
	if (!actor || actor.type !== 'npc' || !game.user?.isGM) return false;
	if (!isFeatureEnabled()) return false;
	if (getBossState(actor)) return false;
	if (!isBossEligible(actor)) {
		ui.notifications?.warn?.(`${actor.name} must be at least +${REQUIRED_LEVEL_OVER_PARTY} levels above the party average to become a Boss.`);
		return false;
	}

	const currentMax = Number(actor.system?.attributes?.hp?.max ?? 0);
	const sourceMax = Number(actor._source?.system?.attributes?.hp?.max ?? currentMax);
	const currentHp = Number(actor.system?.attributes?.hp?.value ?? currentMax);
	if (!Number.isFinite(currentMax) || currentMax <= 0) return false;

	const bossMaxHp = Math.max(1, Math.floor(currentMax / 2));
	const modifierDelta = currentMax - sourceMax;
	const newSourceMax = Math.max(1, bossMaxHp - modifierDelta);
	const newCurrentHp = currentHp >= currentMax ? bossMaxHp : Math.max(1, Math.min(currentHp, bossMaxHp));

	await actor.update(
		{
			'system.attributes.hp.max': newSourceMax,
			'system.attributes.hp.value': newCurrentHp,
			[`flags.${MODULE_ID}.${BOSS_FLAG_KEY}`]: {
				active: true,
				stage: 1,
				maxStages: MAX_STAGES,
				drops: 0,
				defeated: false,
				originalSourceMaxHp: sourceMax,
				bossMaxHp,
				dropHistory: [],
			},
		},
		{ pf2DirectorBossTransition: true }
	);

	ui.notifications?.info?.(`${actor.name} is now a 3-stage Boss (Stage 1/${MAX_STAGES}, ${bossMaxHp} HP per stage).`);
	return true;
}

async function removeBoss(actor) {
	if (!actor || !game.user?.isGM) return false;
	const boss = getBossState(actor);
	if (!boss) return false;

	const currentMax = Number(actor.system?.attributes?.hp?.max ?? 0);
	const sourceMax = Number(actor._source?.system?.attributes?.hp?.max ?? currentMax);
	const currentHp = Number(actor.system?.attributes?.hp?.value ?? 0);
	const modifierDelta = currentMax - sourceMax;

	const updates = {
		[`flags.${MODULE_ID}.-=${BOSS_FLAG_KEY}`]: null,
	};

	if (Number.isFinite(boss.originalSourceMaxHp) && boss.originalSourceMaxHp > 0) {
		const restoredPreparedMax = Math.max(1, boss.originalSourceMaxHp + modifierDelta);
		updates['system.attributes.hp.max'] = boss.originalSourceMaxHp;
		if (currentHp >= currentMax && currentMax > 0) {
			updates['system.attributes.hp.value'] = restoredPreparedMax;
		} else {
			updates['system.attributes.hp.value'] = Math.max(0, Math.min(currentHp, restoredPreparedMax));
		}
	}

	cancelPostTransitionCleanup(actor);
	await actor.update(updates, { pf2DirectorBossTransition: true });
	await removeDesperationEffect(actor);
	ui.notifications?.info?.(`${actor.name} is no longer a Boss.`);
	return true;
}

function getBossEffectTier(dropNumber, maxStages = MAX_STAGES, defeated = false) {
	if (defeated || dropNumber >= maxStages) return 3;
	if (dropNumber >= maxStages - 1) return 2;
	return 1;
}

function getBossEffectOrigin({ bossUuid, tokenId, sceneId } = {}) {
	const width = globalThis.window?.innerWidth ?? 1280;
	const height = globalThis.window?.innerHeight ?? 720;
	const fallback = { x: width / 2, y: height / 2 };

	const canvasObj = globalThis.canvas;
	if (!canvasObj?.ready || !canvasObj.tokens?.placeables) return fallback;
	if (sceneId && canvasObj.scene?.id && canvasObj.scene.id !== sceneId) return fallback;

	const placeable = canvasObj.tokens.placeables.find((token) =>
		(tokenId && token.document?.id === tokenId)
		|| (bossUuid && token.actor?.uuid === bossUuid)
	);
	if (!placeable?.center || !canvasObj.stage?.worldTransform?.apply) return fallback;

	try {
		const screenPoint = canvasObj.stage.worldTransform.apply(placeable.center);
		const x = Number(screenPoint?.x);
		const y = Number(screenPoint?.y);
		if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= width && y >= 0 && y <= height) {
			return { x, y };
		}
	} catch (_error) {
		// Fall back to viewport center.
	}
	return fallback;
}

function playBossStageAudio(tier) {
	const AudioCtx = globalThis.window?.AudioContext ?? globalThis.window?.webkitAudioContext;
	if (typeof AudioCtx !== 'function') return;

	try {
		const ctx = new AudioCtx();
		const now = ctx.currentTime;
		const master = ctx.createGain();
		master.gain.setValueAtTime(0.001, now);
		master.gain.exponentialRampToValueAtTime(tier === 3 ? 0.24 : tier === 2 ? 0.2 : 0.15, now + 0.03);
		master.gain.exponentialRampToValueAtTime(0.0008, now + (tier === 3 ? 2.4 : tier === 2 ? 1.7 : 1.2));
		master.connect(ctx.destination);

		// Sub-bass impact boom
		const bass = ctx.createOscillator();
		const bassGain = ctx.createGain();
		bass.type = 'sine';
		bass.frequency.setValueAtTime(tier === 3 ? 110 : tier === 2 ? 96 : 84, now);
		bass.frequency.exponentialRampToValueAtTime(32, now + (tier === 3 ? 0.9 : 0.6));
		bassGain.gain.setValueAtTime(0.9, now);
		bassGain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
		bass.connect(bassGain);
		bassGain.connect(master);
		bass.start(now);
		bass.stop(now + 1.0);

		// Escalating harmonic chord
		const notes = tier === 3
			? [261.63, 329.63, 392.0, 523.25, 659.25] // Radiant C major triumph
			: tier === 2
				? [146.83, 220.0, 277.18, 293.66] // Tense rising D power/dramatic swell
				: [130.81, 196.0]; // Ominous low fifth

		const chordDuration = tier === 3 ? 2.3 : tier === 2 ? 1.55 : 1.05;
		for (let i = 0; i < notes.length; i += 1) {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = tier === 3 ? 'triangle' : 'sawtooth';
			const startAt = now + i * (tier === 3 ? 0.05 : 0.035);
			osc.frequency.setValueAtTime(notes[i], startAt);
			if (tier === 2) {
				osc.frequency.exponentialRampToValueAtTime(notes[i] * 1.06, startAt + chordDuration);
			}

			const filter = ctx.createBiquadFilter();
			filter.type = 'lowpass';
			filter.frequency.setValueAtTime(tier === 3 ? 2600 : tier === 2 ? 1400 : 750, startAt);

			gain.gain.setValueAtTime(0.001, startAt);
			gain.gain.exponentialRampToValueAtTime(0.28 / Math.sqrt(notes.length), startAt + 0.08);
			gain.gain.exponentialRampToValueAtTime(0.0008, startAt + chordDuration);

			osc.connect(filter);
			filter.connect(gain);
			gain.connect(master);
			osc.start(startAt);
			osc.stop(startAt + chordDuration + 0.05);
		}

		globalThis.window?.setTimeout?.(() => {
			void ctx.close?.().catch?.(() => {});
		}, Math.ceil((chordDuration + 0.4) * 1000));
	} catch (_error) {
		// Ignore autoplay / AudioContext restrictions.
	}
}

function buildEffectStagePips(dropNumber, maxStages, defeated) {
	let html = '<div class="dmc-boss-fx-pips">';
	for (let index = 1; index <= maxStages; index += 1) {
		const isShattered = defeated || index <= dropNumber;
		const isCurrent = !defeated && index === dropNumber + 1;
		const cls = isShattered ? 'is-shattered' : isCurrent ? 'is-active' : 'is-pending';
		html += `<span class="dmc-boss-fx-pip ${cls}"></span>`;
	}
	html += '</div>';
	return html;
}

function playBossStageEffect(payload = {}) {
	const doc = globalThis.document;
	const win = globalThis.window;
	if (!doc?.body || !win) return;

	if (typeof activeEffectCleanup === 'function') {
		activeEffectCleanup();
		activeEffectCleanup = null;
	}

	const maxStages = Math.max(1, Number(payload.maxStages) || MAX_STAGES);
	const dropNumber = Math.max(1, Number(payload.dropNumber) || 1);
	const defeated = Boolean(payload.defeated);
	const tier = Math.max(1, Math.min(3, Number(payload.tier) || getBossEffectTier(dropNumber, maxStages, defeated)));
	const config = STAGE_EFFECT_TIERS[tier] ?? STAGE_EFFECT_TIERS[1];
	const reducedMotion = Boolean(win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

	const bossName = escapeHTML(payload.bossName || 'Boss');
	const subtitle = defeated
		? `All ${maxStages} Stages Complete`
		: payload.stage >= maxStages
			? `Final Stage — ${payload.stage} of ${maxStages}`
			: `Stage ${payload.stage ?? dropNumber + 1} of ${maxStages}`;
	const title = defeated ? `${bossName} Defeated` : bossName;
	const tagline = config.tagline;

	const overlay = doc.createElement('div');
	overlay.id = 'dmc-boss-stage-fx-overlay';
	overlay.className = `dmc-boss-fx is-tier-${tier}${reducedMotion ? ' is-reduced-motion' : ''}`;

	const ringsHtml = Array.from({ length: config.ringCount }, (_, idx) =>
		`<div class="dmc-boss-fx-ring dmc-boss-fx-ring-${idx + 1}"></div>`
	).join('');

	overlay.innerHTML = `
		<div class="dmc-boss-fx-flash"></div>
		<div class="dmc-boss-fx-vignette"></div>
		<canvas class="dmc-boss-fx-canvas"></canvas>
		<div class="dmc-boss-fx-rings">${ringsHtml}</div>
		<div class="dmc-boss-fx-banner">
			<div class="dmc-boss-fx-emblem"><i class="fas ${defeated ? 'fa-trophy' : tier === 2 ? 'fa-fire' : 'fa-crown'}"></i></div>
			<div class="dmc-boss-fx-subtitle">${escapeHTML(subtitle)}</div>
			<div class="dmc-boss-fx-title">${title}</div>
			<div class="dmc-boss-fx-tagline">${escapeHTML(tagline)}</div>
			${buildEffectStagePips(dropNumber, maxStages, defeated)}
		</div>
	`;

	const origin = getBossEffectOrigin(payload);
	const ringsWrap = overlay.querySelector('.dmc-boss-fx-rings');
	if (ringsWrap) {
		ringsWrap.style.left = `${origin.x}px`;
		ringsWrap.style.top = `${origin.y}px`;
	}

	doc.body.appendChild(overlay);
	playBossStageAudio(tier);

	// Screen shake on the Foundry board/viewport (skipped for reduced motion).
	const shakeTarget = doc.getElementById('board') ?? doc.body;
	const shakeClass = `dmc-boss-fx-shake-${tier}`;
	let shakeTimer = null;
	if (!reducedMotion && shakeTarget) {
		shakeTarget.classList.remove('dmc-boss-fx-shake-1', 'dmc-boss-fx-shake-2', 'dmc-boss-fx-shake-3');
		void shakeTarget.offsetWidth;
		shakeTarget.classList.add(shakeClass);
		shakeTimer = win.setTimeout(() => shakeTarget.classList.remove(shakeClass), config.shakeMs + 80);
	}

	// Canvas2D particle burst
	let rafId = null;
	const fxCanvas = overlay.querySelector('.dmc-boss-fx-canvas');
	const ctx = fxCanvas?.getContext?.('2d');
	if (fxCanvas && ctx) {
		const width = win.innerWidth || 1280;
		const height = win.innerHeight || 720;
		const dpr = Math.min(2, win.devicePixelRatio || 1);
		fxCanvas.width = Math.floor(width * dpr);
		fxCanvas.height = Math.floor(height * dpr);
		fxCanvas.style.width = `${width}px`;
		fxCanvas.style.height = `${height}px`;
		ctx.scale(dpr, dpr);

		const count = reducedMotion ? Math.ceil(config.particleCount * 0.3) : config.particleCount;
		const particles = Array.from({ length: count }, (_, idx) => {
			const angle = (Math.PI * 2 * idx) / count + (Math.random() - 0.5) * 0.35;
			const speedBase = tier === 3 ? 280 : tier === 2 ? 210 : 140;
			const speed = speedBase * (0.45 + Math.random() * 1.15) * (reducedMotion ? 0.35 : 1);
			const isShard = tier === 3 && idx % 4 === 0;
			return {
				x: origin.x + (Math.random() - 0.5) * 16,
				y: origin.y + (Math.random() - 0.5) * 16,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - (tier === 3 ? 55 : 25),
				size: isShard ? 4 + Math.random() * 6 : (tier === 3 ? 2.5 : 2) + Math.random() * (tier + 2.5),
				color: config.colors[idx % config.colors.length],
				life: 0.65 + Math.random() * 0.35,
				drag: isShard ? 0.965 : 0.955,
				gravity: isShard ? 140 : tier === 3 ? 85 : 35,
				rotation: Math.random() * Math.PI * 2,
				spin: (Math.random() - 0.5) * 9,
				isShard,
			};
		});

		// Pre-render one glowing sprite per color so we never trigger software shadowBlur per particle.
		const spriteSize = tier === 3 ? 40 : 30;
		const halfSprite = spriteSize / 2;
		const glowSprites = new Map();
		for (const color of config.colors) {
			if (glowSprites.has(color)) continue;
			const offscreen = doc.createElement('canvas');
			offscreen.width = spriteSize;
			offscreen.height = spriteSize;
			const sctx = offscreen.getContext('2d');
			if (sctx) {
				const grad = sctx.createRadialGradient(halfSprite, halfSprite, 0, halfSprite, halfSprite, halfSprite);
				grad.addColorStop(0, '#ffffff');
				grad.addColorStop(0.28, color);
				grad.addColorStop(0.65, `${color}66`);
				grad.addColorStop(1, 'rgba(0,0,0,0)');
				sctx.fillStyle = grad;
				sctx.fillRect(0, 0, spriteSize, spriteSize);
				glowSprites.set(color, offscreen);
			}
		}

		const startTime = win.performance?.now?.() ?? Date.now();
		const totalSec = config.durationMs / 1000;
		let lastTime = startTime;

		const renderFrame = (now) => {
			const elapsed = (now - startTime) / 1000;
			const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
			lastTime = now;

			ctx.clearRect(0, 0, width, height);
			const dt60 = dt * 60;
			const shardDrag = Math.pow(0.965, dt60);
			const sparkDrag = Math.pow(0.955, dt60);

			for (const p of particles) {
				const progress = elapsed / (totalSec * p.life);
				if (progress >= 1) continue;
				const alpha = Math.max(0, 1 - progress * progress);
				const dragFactor = p.isShard ? shardDrag : sparkDrag;

				p.vx *= dragFactor;
				p.vy = p.vy * dragFactor + p.gravity * dt;
				p.x += p.vx * dt;
				p.y += p.vy * dt;
				p.rotation += p.spin * dt;

				ctx.globalAlpha = alpha;
				if (p.isShard) {
					ctx.save();
					ctx.translate(p.x, p.y);
					ctx.rotate(p.rotation);
					ctx.fillStyle = p.color;
					ctx.beginPath();
					ctx.moveTo(0, -p.size);
					ctx.lineTo(p.size * 0.65, 0);
					ctx.lineTo(0, p.size);
					ctx.lineTo(-p.size * 0.65, 0);
					ctx.closePath();
					ctx.fill();
					ctx.restore();
				} else {
					const sprite = glowSprites.get(p.color);
					const radius = p.size * (1 - progress * 0.4);
					if (sprite) {
						const drawSize = radius * 4.2;
						ctx.drawImage(sprite, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);
					} else {
						ctx.fillStyle = p.color;
						ctx.beginPath();
						ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
						ctx.fill();
					}
				}
			}
			ctx.globalAlpha = 1;

			if (elapsed < totalSec) {
				rafId = win.requestAnimationFrame(renderFrame);
			}
		};

		rafId = win.requestAnimationFrame(renderFrame);
	}

	const fadeTimer = win.setTimeout(() => overlay.classList.add('is-fading'), Math.max(400, config.durationMs - 650));
	const removeTimer = win.setTimeout(() => {
		if (typeof activeEffectCleanup === 'function') {
			activeEffectCleanup();
			activeEffectCleanup = null;
		}
	}, config.durationMs + 80);

	win.requestAnimationFrame(() => overlay.classList.add('is-visible'));

	activeEffectCleanup = () => {
		if (rafId !== null) win.cancelAnimationFrame?.(rafId);
		if (shakeTimer !== null) win.clearTimeout(shakeTimer);
		win.clearTimeout(fadeTimer);
		win.clearTimeout(removeTimer);
		shakeTarget?.classList?.remove('dmc-boss-fx-shake-1', 'dmc-boss-fx-shake-2', 'dmc-boss-fx-shake-3');
		overlay.remove();
	};
}

function broadcastBossStageEffect(actor, { dropNumber, stage, maxStages, defeated }) {
	const tier = getBossEffectTier(dropNumber, maxStages, defeated);
	const payload = {
		type: BOSS_STAGE_EFFECT_SOCKET_TYPE,
		bossName: actor?.name ?? 'Boss',
		bossUuid: actor?.uuid ?? null,
		tokenId: actor?.token?.id ?? null,
		sceneId: actor?.token?.parent?.id ?? globalThis.canvas?.scene?.id ?? null,
		dropNumber,
		stage,
		maxStages,
		defeated: Boolean(defeated),
		tier,
	};

	game.socket?.emit?.(SOCKET_EVENT, payload);
	playBossStageEffect(payload);
	return payload;
}

async function postStageTransitionMessage(actor, { stage, maxStages, fullHp, removedNames, defeated }) {
	if (typeof ChatMessage?.create !== 'function') return;
	const speaker = ChatMessage.getSpeaker?.({ actor }) ?? { alias: actor.name };
	const safeName = escapeHTML(actor.name);

	if (defeated) {
		await ChatMessage.create({
			speaker,
			content: `
				<div class="dmc-boss-chat-card dmc-boss-chat-defeated">
					<h4><i class="fas fa-skull"></i> Boss Defeated</h4>
					<p><strong>${safeName}</strong> has fallen after completing all ${maxStages} stages.</p>
				</div>
			`,
		});
		return;
	}

	const uniqueRemoved = [...new Set(removedNames)].map(escapeHTML);
	const clearedHtml = uniqueRemoved.length
		? `<p class="dmc-boss-chat-cleared"><strong>Cleared:</strong> ${uniqueRemoved.join(', ')}</p>`
		: '';
	const isFinalStage = stage === maxStages;
	const finalNote = isFinalStage ? ' <em>(Final Stage — Desperate)</em>' : '';
	const desperateHtml = isFinalStage
		? '<p class="dmc-boss-chat-desperate"><strong>Desperate:</strong> -2 AC &amp; all saves, +1 attack rolls &amp; DCs.</p>'
		: '';

	await ChatMessage.create({
		speaker,
		content: `
			<div class="dmc-boss-chat-card">
				<h4><i class="fas fa-crown"></i> Boss Stage ${stage} / ${maxStages}${finalNote}</h4>
				<p><strong>${safeName}</strong> refuses to fall! HP snaps back to <strong>${fullHp}</strong>.</p>
				${desperateHtml}
				${clearedHtml}
			</div>
		`,
	});
}

async function handleBossDrop(actor) {
	if (!actor || !isFeatureEnabled() || !isActiveGM()) return;
	const boss = getBossState(actor);
	if (!boss || boss.defeated) return;

	const currentHp = Number(actor.system?.attributes?.hp?.value ?? 0);
	if (!Number.isFinite(currentHp) || currentHp > 0) return;

	const nextDrops = boss.drops + 1;
	const dropEntry = {
		stageCompleted: boss.stage,
		dropNumber: nextDrops,
		timestamp: Date.now(),
	};
	const dropHistory = [...boss.dropHistory, dropEntry];

	// Final stage completed -> boss is defeated!
	if (boss.stage >= boss.maxStages) {
		cancelPostTransitionCleanup(actor);
		await actor.update(
			{
				[`flags.${MODULE_ID}.${BOSS_FLAG_KEY}`]: {
					...boss,
					drops: nextDrops,
					defeated: true,
					dropHistory,
				},
			},
			{ pf2DirectorBossTransition: true }
		);
		await removeDesperationEffect(actor);
		broadcastBossStageEffect(actor, {
			dropNumber: nextDrops,
			stage: boss.stage,
			maxStages: boss.maxStages,
			defeated: true,
		});
		await postStageTransitionMessage(actor, {
			stage: boss.stage,
			maxStages: boss.maxStages,
			fullHp: 0,
			removedNames: [],
			defeated: true,
		});
		return;
	}

	// Transition to the next stage: snap HP to full, clear negative effects/conditions & prone/wounded/dying.
	const nextStage = boss.stage + 1;
	const fullHp = Math.max(1, Number(actor.system?.attributes?.hp?.max ?? boss.bossMaxHp ?? 1));
	const actorKey = actor.uuid ?? actor.id;
	if (actorKey) recentStageTransitions.set(actorKey, Date.now());

	const { idsToDelete, removedNames } = collectItemsToClear(actor);

	await actor.update(
		{
			'system.attributes.hp.value': fullHp,
			[`flags.${MODULE_ID}.${BOSS_FLAG_KEY}`]: {
				...boss,
				stage: nextStage,
				drops: nextDrops,
				defeated: false,
				dropHistory,
			},
		},
		{ pf2DirectorBossTransition: true }
	);

	if (idsToDelete.length && typeof actor.deleteEmbeddedDocuments === 'function') {
		await actor.deleteEmbeddedDocuments('Item', idsToDelete);
	}

	if (nextStage >= boss.maxStages) {
		await applyDesperationEffect(actor);
	}

	await clearDefeatedState(actor);
	schedulePostTransitionCleanup(actor, nextStage);

	broadcastBossStageEffect(actor, {
		dropNumber: nextDrops,
		stage: nextStage,
		maxStages: boss.maxStages,
		defeated: false,
	});

	await postStageTransitionMessage(actor, {
		stage: nextStage,
		maxStages: boss.maxStages,
		fullHp,
		removedNames,
		defeated: false,
	});
}

function queueBossDrop(actor) {
	const key = actor?.uuid ?? actor?.id;
	if (!key) return Promise.resolve();
	const previous = pendingTransitions.get(key) ?? Promise.resolve();
	const task = previous
		.then(() => handleBossDrop(actor))
		.catch((error) => {
			console.error(`${MODULE_ID} | Boss stage transition failed for ${actor?.name}`, error);
		});
	pendingTransitions.set(key, task);
	void task.then(() => {
		if (pendingTransitions.get(key) === task) pendingTransitions.delete(key);
	});
	return task;
}

function hasHpValueChange(changes) {
	if (!changes || typeof changes !== 'object') return false;
	if (typeof globalThis.foundry?.utils?.hasProperty === 'function') {
		return globalThis.foundry.utils.hasProperty(changes, 'system.attributes.hp.value');
	}
	return changes?.system?.attributes?.hp?.value !== undefined
		|| Object.prototype.hasOwnProperty.call(changes, 'system.attributes.hp.value');
}

function getChangedHpValue(changes) {
	if (typeof globalThis.foundry?.utils?.getProperty === 'function') {
		return Number(globalThis.foundry.utils.getProperty(changes, 'system.attributes.hp.value'));
	}
	if (changes?.system?.attributes?.hp?.value !== undefined) {
		return Number(changes.system.attributes.hp.value);
	}
	return Number(changes?.['system.attributes.hp.value']);
}

function buildStagePips(boss) {
	let html = '<span class="dmc-boss-pips" aria-label="Boss stage progress">';
	for (let index = 1; index <= boss.maxStages; index += 1) {
		const isDone = boss.defeated || index < boss.stage;
		const isCurrent = !boss.defeated && index === boss.stage;
		const stateClass = isDone ? 'is-complete' : isCurrent ? 'is-current' : 'is-upcoming';
		html += `<span class="dmc-boss-pip ${stateClass}" title="Stage ${index}"></span>`;
	}
	html += '</span>';
	return html;
}

function injectBossSheetControls(app, html) {
	const actor = app?.actor ?? app?.document;
	const root = html instanceof HTMLElement ? html : html?.[0];
	if (!actor || actor.type !== 'npc' || !root?.querySelector) return;

	const windowRoot = root.closest?.('.window-app, .application') ?? root;
	windowRoot.querySelectorAll('.dmc-boss-bar').forEach((node) => node.remove());

	if (!game.user?.isGM || !isFeatureEnabled()) return;

	const boss = getBossState(actor);
	const eligible = isBossEligible(actor);
	if (!boss && !eligible) return;

	const bar = document.createElement('div');
	bar.className = `dmc-boss-bar ${boss ? (boss.defeated ? 'is-defeated' : 'is-active') : 'is-eligible'}`;

	if (boss) {
		const statusLabel = boss.defeated
			? `Boss Defeated (${boss.maxStages}/${boss.maxStages} Stages)`
			: boss.stage >= boss.maxStages
				? `Boss — Stage ${boss.stage}/${boss.maxStages} (Desperate: -2 AC/Saves, +1 Atk/DC)`
				: `Boss — Stage ${boss.stage}/${boss.maxStages}`;
		bar.innerHTML = `
			<div class="dmc-boss-bar-info">
				<i class="fas ${boss.defeated ? 'fa-skull' : 'fa-crown'}"></i>
				<span class="dmc-boss-bar-label">${statusLabel}</span>
				${buildStagePips(boss)}
			</div>
			<button type="button" class="dmc-boss-toggle-btn is-remove" title="Remove Boss status and restore original maximum HP">
				<i class="fas fa-times"></i> Remove Boss
			</button>
		`;
		bar.querySelector('.dmc-boss-toggle-btn')?.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void removeBoss(actor);
		});
	} else {
		const monsterLevel = getActorLevel(actor);
		const partyAverage = getPartyAverageLevel();
		bar.innerHTML = `
			<div class="dmc-boss-bar-info">
				<i class="fas fa-crown"></i>
				<span class="dmc-boss-bar-label">Boss Eligible (Lvl ${monsterLevel} vs Party Avg ${formatAverageLevel(partyAverage)})</span>
			</div>
			<button type="button" class="dmc-boss-toggle-btn is-activate" title="Convert into a 3-stage Boss with 50% max HP per stage">
				<i class="fas fa-crown"></i> Make Boss
			</button>
		`;
		bar.querySelector('.dmc-boss-toggle-btn')?.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void makeBoss(actor);
		});
	}

	// Place directly after .window-header inside the outer vertical-flex window
	// so it spans full width and never disrupts PF2e's multi-column .window-content.
	const windowHeader = windowRoot.querySelector('.window-header');
	if (windowHeader?.parentElement) {
		windowHeader.after(bar);
	} else {
		const container = root.querySelector('.sheet-body')
			?? root.querySelector('form')
			?? root;
		container.prepend(bar);
	}
	applyDesperateSheetDCs(actor, root);
}

function rerenderOpenNpcSheets() {
	const windows = Object.values(ui?.windows ?? {});
	const v2Instances = globalThis.foundry?.applications?.instances ? [...globalThis.foundry.applications.instances.values()] : [];
	const seen = new Set();
	for (const app of [...windows, ...v2Instances]) {
		if (!app || seen.has(app)) continue;
		seen.add(app);
		const actor = app.actor ?? app.document;
		if (actor?.type === 'npc' && typeof app.render === 'function') {
			app.render(false);
		}
	}
}

Hooks.on('updateActor', (actor, changes, options) => {
	if (options?.pf2DirectorBossTransition) return;
	if (!isFeatureEnabled() || !isActiveGM()) return;
	if (actor?.type !== 'npc') return;
	if (!hasHpValueChange(changes)) return;

	const newHp = getChangedHpValue(changes);
	if (!Number.isFinite(newHp) || newHp > 0) return;

	const boss = getBossState(actor);
	if (!boss || boss.defeated) return;

	void queueBossDrop(actor);
});

Hooks.on('updateCombatant', (combatant, changes) => {
	if (!changes?.defeated || !isFeatureEnabled() || !isActiveGM()) return;
	const actor = combatant?.actor;
	if (!actor) return;
	const key = actor.uuid ?? actor.id;
	const lastTransition = recentStageTransitions.get(key);
	if (!lastTransition || Date.now() - lastTransition > TRANSITION_GUARD_WINDOW_MS) return;

	const boss = getBossState(actor);
	const currentHp = Number(actor.system?.attributes?.hp?.value ?? 0);
	if (boss && !boss.defeated && currentHp > 0) {
		void clearDefeatedState(actor);
	}
});

for (const hook of ['renderNPCSheetPF2e', 'renderNPCSheetSF2e', 'renderActorSheet', 'renderActorSheetV2']) {
	Hooks.on(hook, (app, html) => {
		injectBossSheetControls(app, html);
	});
}

Hooks.on('preCreateChatMessage', (message) => {
	if (!isFeatureEnabled()) return;
	const actor = getActorFromChatMessage(message);
	if (!isBossDesperate(actor)) return;
	if (isSpellOriginMessage(message)) return;

	const content = message?.content;
	if (typeof content !== 'string' || !content) return;
	const updated = bumpInlineCheckDCsInContent(content, 1);
	if (updated === content) return;

	if (typeof message.updateSource === 'function') {
		message.updateSource({ content: updated });
	} else {
		message.content = updated;
	}
});

Hooks.on('updateSetting', (setting) => {
	if (setting?.key === `${MODULE_ID}.enableBossStages`) {
		rerenderOpenNpcSheets();
	}
});

Hooks.once('ready', () => {
	game.socket?.on?.(SOCKET_EVENT, (payload) => {
		if (payload?.type === BOSS_STAGE_EFFECT_SOCKET_TYPE) {
			playBossStageEffect(payload);
		}
	});

	const module = game.modules?.get?.(MODULE_ID);
	if (!module) return;
	module.api = {
		...(module.api ?? {}),
		bossStages: {
			getPartyAverageLevel,
			isBossEligible,
			getBossState,
			isBossDesperate,
			getBossEffectTier,
			bumpInlineCheckDCsInContent,
			makeBoss,
			removeBoss,
			playBossStageEffect,
		},
	};
});
