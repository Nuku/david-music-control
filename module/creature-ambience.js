import { MODULE_ID } from './settings.js';
import { appendRandomDoorLockSetting } from './randomly-locked-doors.js';

const SOCKET_EVENT = `module.${MODULE_ID}`;
const SOCKET_TYPE = 'creatureAmbiencePlay';
const SCENE_FLAG = 'enablePassiveCreatureSounds';
const CREATURE_SOUNDS_MODULE_ID = 'pf2e-creature-sounds';

function getSystemFlags(actor) {
	return actor?.flags?.[game.system?.id ?? 'pf2e'] ?? {};
}
const WAYFINDER_MODULE_ID = 'wayfinder';
const CREATURE_SOUNDS_SETTINGS = {
	CREATURE_SOUNDS: 'creatureSounds_enable',
	CREATURE_ATTACK_SOUNDS: 'creatureSounds_attack_enable',
	CREATURE_HURT_SOUNDS: 'creatureSounds_hurt_enable',
	CUSTOM_SOUND_SETS: 'custom_sound_sets',
};
const CREATURE_SOUND_NONE = 'none';
const ATTACK_WEIGHT = 0.7;
const NEARBY_SOURCE_WEIGHT = 0.65;
const BASE_VOLUME = 0.65;
const DOOR_ATTENUATION = 0.5;
const DISTANCE_ATTENUATION = 0.99;
const MIN_AUDIBLE_VOLUME = 0.1;
const PLAYBACK_VOLUME_EXPONENT = 2;
const SHORT_RETRY_MIN_SECONDS = 1;
const SHORT_RETRY_MAX_SECONDS = 10;
const NORMAL_RETRY_MIN_SECONDS = 31;
const NORMAL_RETRY_MAX_SECONDS = 60;
const KEYWORD_NAME_SCORE = 5;
const KEYWORD_BLURB_SCORE = 4;
const OPEN_DOOR_STATE = 1;

let ambienceTimerId = null;
let ambienceCycleToken = 0;
let builtinSoundDatabasePromise = null;

function logDebug(...args) {
	if (!game.settings.get(MODULE_ID, 'creatureAmbienceDebug')) return;
	console.log('[PF2 Director: Creature Ambience]', ...args);
}

function isFeatureEnabled() {
	return game.settings.get(MODULE_ID, 'enableCreatureAmbience');
}

function isSceneCreatureAmbienceEnabled(scene = canvas?.scene) {
	return scene?.getFlag?.(MODULE_ID, SCENE_FLAG) !== false;
}

function isForceLocalDebugEnabled() {
	return game.settings.get(MODULE_ID, 'creatureAmbienceForceLocalDebug');
}

function isCombatActive() {
	return !!game.combat?.started;
}

function isEndCreditsActive() {
	try {
		return !!game.settings.get(MODULE_ID, 'endCreditsActive');
	} catch (_error) {
		return false;
	}
}

function isCreatureSoundsEnabled() {
	const module = game.modules.get(CREATURE_SOUNDS_MODULE_ID);
	if (!module?.active) return false;
	return !!game.settings.get(CREATURE_SOUNDS_MODULE_ID, CREATURE_SOUNDS_SETTINGS.CREATURE_SOUNDS);
}

function randomIntInclusive(min, max) {
	return Math.floor(Math.random() * (max - min + 1)) + min;
}

function rollRetrySeconds(kind) {
	if (kind === 'short') return randomIntInclusive(SHORT_RETRY_MIN_SECONDS, SHORT_RETRY_MAX_SECONDS);
	return randomIntInclusive(NORMAL_RETRY_MIN_SECONDS, NORMAL_RETRY_MAX_SECONDS);
}

function clearAmbienceTimer() {
	if (ambienceTimerId !== null) window.clearTimeout(ambienceTimerId);
	ambienceTimerId = null;
}

function scheduleNextCycle(kind = 'normal') {
	clearAmbienceTimer();
	if (!game.user.isGM || !isFeatureEnabled() || !isSceneCreatureAmbienceEnabled()) return;
	if (isEndCreditsActive()) {
		logDebug('Creature ambience is quiet while end credits are active.');
		return;
	}
	const seconds = rollRetrySeconds(kind);
	const token = ambienceCycleToken;
	logDebug(`Scheduling next ${kind} creature ambience check in ${seconds}s.`);
	ambienceTimerId = window.setTimeout(() => {
		if (token !== ambienceCycleToken) return;
		void runCreatureAmbienceCycle();
	}, seconds * 1000);
}

function getConnectedPlayers() {
	return game.users.filter((user) => user.active && !user.isGM);
}

function getConnectedGMs() {
	return game.users.filter((user) => user.active && user.isGM);
}

function actorIsPlayerObserved(actor) {
	if (!actor) return true;
	const observerLevel = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2;
	return game.users.some((user) => !user.isGM && actor.testUserPermission?.(user, observerLevel));
}

function actorCanMakeAmbientSound(actor) {
	if (!actor) return false;
	if (actor.type === 'loot') return false;
	const hpValue = Number(actor.system?.attributes?.hp?.value);
	if (Number.isFinite(hpValue) && hpValue <= 0) return false;
	return true;
}

function tokenIsPartyAllied(token) {
	const alliance = String(
		token?.alliance ??
			token?.document?.alliance ??
			token?.actor?.alliance ??
			token?.actor?.system?.details?.alliance ??
			''
	).trim().toLowerCase();
	return alliance === 'party';
}

function getTokenCenter(tokenDocument) {
	const tokenObject = tokenDocument?.object;
	if (tokenObject?.center) return tokenObject.center;
	const size = canvas.dimensions?.size ?? canvas.grid?.size ?? 100;
	if (typeof tokenDocument?.x !== 'number' || typeof tokenDocument?.y !== 'number') return null;
	const width = (Number(tokenDocument.width) || 1) * size;
	const height = (Number(tokenDocument.height) || 1) * size;
	return {
		x: tokenDocument.x + width / 2,
		y: tokenDocument.y + height / 2,
	};
}

function getActiveSceneTokens() {
	if (!canvas?.ready || !canvas.scene || !canvas.tokens?.placeables) return [];
	return canvas.tokens.placeables.filter((token) => token?.document?.parent === canvas.scene);
}

function getEligibleSourceTokens() {
	return getActiveSceneTokens().filter(
		(token) => token.actor && actorCanMakeAmbientSound(token.actor) && !actorIsPlayerObserved(token.actor) && !tokenIsPartyAllied(token)
	);
}

function getControlledPlayerTokens() {
	if (!canvas?.tokens?.controlled?.length) return [];
	return canvas.tokens.controlled.filter((token) => token.actor && actorIsPlayerObserved(token.actor));
}

function getPlacedPlayerObservedTokens(sourceToken = null) {
	return getActiveSceneTokens().filter((token) => {
		if (!token.actor) return false;
		if (sourceToken && token.document.id === sourceToken.document.id) return false;
		return actorIsPlayerObserved(token.actor);
	});
}

function getEligibleListenerTokensForUser(user, sourceToken) {
	const observerLevel = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2;
	return getActiveSceneTokens().filter((token) => {
		if (!token.actor) return false;
		if (token.document.id === sourceToken.document.id) return false;
		return token.actor.testUserPermission?.(user, observerLevel);
	});
}

function chooseSourceToken() {
	const candidates = getEligibleSourceTokens();
	if (!candidates.length) return null;
	const controlledPlayerTokens = getControlledPlayerTokens();
	if (controlledPlayerTokens.length && Math.random() < NEARBY_SOURCE_WEIGHT) {
		let bestCandidate = null;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (const sourceToken of candidates) {
			const sourceCenter = getTokenCenter(sourceToken.document);
			if (!sourceCenter) continue;
			for (const playerToken of controlledPlayerTokens) {
				const playerCenter = getTokenCenter(playerToken.document);
				if (!playerCenter) continue;
				const distance = Math.hypot(sourceCenter.x - playerCenter.x, sourceCenter.y - playerCenter.y);
				if (distance < bestDistance) {
					bestDistance = distance;
					bestCandidate = sourceToken;
				}
			}
		}
		if (bestCandidate) {
			logDebug(`Biased source pick chose nearby creature ${bestCandidate.name} at distance ${bestDistance.toFixed(2)}.`);
			return bestCandidate;
		}
	}
	return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
}

function chooseSoundType() {
	return Math.random() < ATTACK_WEIGHT ? 'attack' : 'hurt';
}

function getActorName(actor) {
	return actor?.flags?.babele?.originalName || actor?.name || '';
}

function getHashCode(str) {
	let hash = 0;
	if (!str.length) return hash;
	for (let index = 0; index < str.length; index += 1) {
		const char = str.charCodeAt(index);
		hash = (hash << 5) - hash + char;
		hash &= hash;
	}
	return hash;
}

async function loadBuiltinCreatureSoundDatabase() {
	if (builtinSoundDatabasePromise) return builtinSoundDatabasePromise;
	builtinSoundDatabasePromise = (async () => {
		let parsed = null;
		// The installed Creature Sounds release embeds its database in the bundle.
		try {
			const response = await fetch(`modules/${CREATURE_SOUNDS_MODULE_ID}/dist/pf2e-creature-sounds.js`);
			if (response.ok) parsed = extractCreatureSoundDatabase(await response.text());
		} catch (error) {
			logDebug('Could not read the Creature Sounds bundle.', error);
		}

		if (!isCreatureSoundDatabase(parsed)) {
			const response = await fetch(`modules/${CREATURE_SOUNDS_MODULE_ID}/databases/creature_sounds_db.json`);
			if (response.ok) parsed = await response.json();
		}

		if (!isCreatureSoundDatabase(parsed)) {
			throw new Error(`Unable to parse ${CREATURE_SOUNDS_MODULE_ID} database.`);
		}
		logDebug(`Loaded ${Object.keys(parsed).length} built-in Creature Sounds sound sets.`);
		return Object.fromEntries(
			Object.entries(parsed).map(([key, value]) => [
				key,
				{
					...value,
					id: key,
				},
			])
		);
	})().catch((error) => {
		console.warn('[PF2 Director] Could not load built-in Creature Sounds sound sets.', error);
		return {};
	});
	return builtinSoundDatabasePromise;
}

function extractCreatureSoundDatabase(source) {
	// Vite 5 emits individual sound sets and a default object that references
	// them. Keys that cannot be identifiers can also have inline sound sets.
	const soundSets = new Map();
	const assignment = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g;
	let match;
	while ((match = assignment.exec(source))) {
		const objectText = extractBalancedObject(source, assignment.lastIndex - 1);
		if (!objectText) continue;
		try {
			const candidate = parseBundledSoundObject(objectText);
			if (isCreatureSoundSet(candidate)) {
				soundSets.set(match[1], candidate);
				continue;
			}
			const database = Object.fromEntries(Object.entries(candidate).map(([key, value]) => [
				key,
				typeof value === 'string' ? soundSets.get(value) : value,
			]));
			if (isCreatureSoundDatabase(database)) return database;
		} catch (_error) {
			// Ignore declarations outside the JSON-derived data.
		}
	}
	return null;
}

function parseBundledSoundObject(source) {
	// Preserve quoted strings while converting bare keys, shorthand
	// properties, references, and trailing commas to JSON.
	const tokens = /"(?:\\.|[^"\\])*"|([,{]\s*)([A-Za-z_$][\w$]*)(?=\s*[,}])|(:\s*)([A-Za-z_$][\w$]*)(?=\s*[,}])|([A-Za-z_$][\w$]*)(?=\s*:)|,(?=\s*[}\]])/g;
	const json = source.replace(tokens, (token, shorthandPrefix, shorthand, valuePrefix, reference, key) => {
		if (shorthand) return shorthandPrefix + JSON.stringify(shorthand) + ':' + JSON.stringify(shorthand);
		if (reference && !['true', 'false', 'null'].includes(reference)) return valuePrefix + JSON.stringify(reference);
		if (key) return JSON.stringify(key);
		return token === ',' ? '' : token;
	});
	return JSON.parse(json);
}

function isCreatureSoundSet(value) {
	return typeof value?.display_name === 'string'
		&& Array.isArray(value.attack_sounds) && Array.isArray(value.hurt_sounds);
}

function isCreatureSoundDatabase(candidate) {
	if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
	const values = Object.values(candidate);
	return values.length > 0 && values.every(isCreatureSoundSet);
}

function extractBalancedObject(source, start) {
	let depth = 0;
	let quote = null;
	let escaped = false;
	for (let index = start; index < source.length; index += 1) {
		const character = source[index];
		if (quote) {
			if (escaped) escaped = false;
			else if (character === '\\') escaped = true;
			else if (character === quote) quote = null;
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			continue;
		}
		if (character === '{') depth += 1;
		else if (character === '}' && --depth === 0) return source.slice(start, index + 1);
	}
	return null;
}

function getCustomSoundDatabase() {
	const raw = game.settings.get(CREATURE_SOUNDS_MODULE_ID, CREATURE_SOUNDS_SETTINGS.CUSTOM_SOUND_SETS);
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
	return {};
}

function extractTraits(actor) {
	const rollOptions = getSystemFlags(actor).rollOptions?.all ?? {};
	const traits = [];
	for (const key of Object.keys(rollOptions)) {
		if (!key.startsWith('self:trait:') && !key.startsWith('origin:trait:')) continue;
		traits.push(key.slice(key.lastIndexOf(':') + 1));
	}
	const gender = actor?.type === 'character' ? getGenderFromPronouns(actor) : getGenderFromBlurb(actor);
	if (gender) traits.push(gender);
	return traits;
}

function getGenderFromPronouns(actor) {
	const pronouns = actor?.system?.details?.gender?.value;
	if (!pronouns) return null;
	if (/\b(she|her)\b/i.test(pronouns)) return 'female';
	if (/\b(he|him)\b/i.test(pronouns)) return 'male';
	return null;
}

function getGenderFromBlurb(actor) {
	const blurb = actor?.system?.details?.blurb;
	if (!blurb) return null;
	if (/\bfemale\b/i.test(blurb)) return 'female';
	if (/\bmale\b/i.test(blurb)) return 'male';
	return null;
}

function extractSize(actor) {
	const rollOptions = getSystemFlags(actor).rollOptions?.all ?? {};
	for (const key of Object.keys(rollOptions)) {
		const match = key.match(/^(self|origin):size:(\d+)$/);
		if (!match) continue;
		const size = Number.parseInt(match[2], 10);
		if (Number.isFinite(size)) return size;
	}
	return -1;
}

function getMatchingSoundSetByName(soundDatabase, creatureName) {
	for (const soundSet of Object.values(soundDatabase)) {
		if (soundSet?.creatures?.some?.((name) => String(name).toLowerCase() === String(creatureName).toLowerCase())) return soundSet;
	}
	return null;
}

function scoreSoundSets(soundDatabase, actor) {
	const scores = new Map();
	const traits = extractTraits(actor);
	const creatureSize = extractSize(actor);
	const blurb = actor?.type === 'npc' ? actor?.system?.details?.blurb : null;
	for (const soundSet of Object.values(soundDatabase)) {
		let score = 0;
		for (const keyword of soundSet.keywords ?? []) {
			const regex = new RegExp(`\\b${keyword}\\b`, 'i');
			if (regex.test(getActorName(actor))) score += KEYWORD_NAME_SCORE;
			if (blurb && regex.test(blurb)) score += KEYWORD_BLURB_SCORE;
		}
		let traitWeight = 0;
		for (const trait of soundSet.traits ?? []) {
			if (Array.isArray(trait)) {
				if (trait.every((requiredTrait) => traits.includes(requiredTrait))) traitWeight += 1 + (trait.length - 1) * 0.1;
			} else if (traits.includes(trait)) {
				traitWeight += trait === 'male' || trait === 'female' ? 0.5 : 1;
			}
		}
		if (traitWeight > 0) score += Math.min(1.9, 0.9 + 0.1 * traitWeight);
		if (score > 0 && soundSet.size !== -1 && creatureSize !== -1) {
			score += (2 - Math.abs(creatureSize - soundSet.size)) / 10;
		}
		scores.set(soundSet, score);
	}
	return scores;
}

function getMatchingSoundSetByScore(soundDatabase, actor) {
	const scores = scoreSoundSets(soundDatabase, actor);
	let highestScore = 1;
	let candidates = [];
	for (const [soundSet, score] of scores.entries()) {
		if (score > highestScore) {
			highestScore = score;
			candidates = [soundSet];
		} else if (score === highestScore) {
			candidates.push(soundSet);
		}
	}
	if (!candidates.length) return null;
	const hash = Math.abs(getHashCode(getActorName(actor)));
	return candidates[hash % candidates.length] ?? null;
}

async function findCreatureSoundSet(actor) {
	const chosenSoundSet = actor?.flags?.[CREATURE_SOUNDS_MODULE_ID]?.soundset;
	if (chosenSoundSet === CREATURE_SOUND_NONE) return null;
	const builtinSoundDatabase = await loadBuiltinCreatureSoundDatabase();
	if (chosenSoundSet) {
		if (Object.hasOwn(builtinSoundDatabase, chosenSoundSet)) return builtinSoundDatabase[chosenSoundSet];
		const customSoundDatabase = getCustomSoundDatabase();
		if (Object.hasOwn(customSoundDatabase, chosenSoundSet)) return customSoundDatabase[chosenSoundSet];
	}
	if (actor.type === 'character' && /\b(they|them)\b/i.test(actor.system?.details?.gender?.value ?? '')) return null;
	return getMatchingSoundSetByName(builtinSoundDatabase, getActorName(actor)) ?? getMatchingSoundSetByScore(builtinSoundDatabase, actor);
}

function getSoundsOfType(soundSet, soundType) {
	if (soundType === 'attack') return soundSet.attack_sounds ?? [];
	if (soundType === 'hurt') return soundSet.hurt_sounds ?? [];
	return [];
}

async function resolveCreatureSound(actor, soundType) {
	if (!actor?.system?.attributes?.emitsSound) return null;
	const typeSetting =
		soundType === 'attack'
			? CREATURE_SOUNDS_SETTINGS.CREATURE_ATTACK_SOUNDS
			: CREATURE_SOUNDS_SETTINGS.CREATURE_HURT_SOUNDS;
	if (!game.settings.get(CREATURE_SOUNDS_MODULE_ID, typeSetting)) return null;
	const soundSet = await findCreatureSoundSet(actor);
	if (!soundSet) return null;
	const sounds = getSoundsOfType(soundSet, soundType).filter((entry) => typeof entry === 'string' && entry.trim());
	if (!sounds.length) return null;
	return sounds[Math.floor(Math.random() * sounds.length)] ?? null;
}

function getSceneGridMetrics() {
	const sceneRect = canvas.dimensions?.sceneRect;
	const size = canvas.grid?.size ?? canvas.dimensions?.size ?? 0;
	if (!sceneRect || !size) return null;
	return {
		sceneRect,
		size,
		columns: Math.max(1, Math.floor(sceneRect.width / size)),
		rows: Math.max(1, Math.floor(sceneRect.height / size)),
	};
}

function snapPointToGridNode(point, metrics) {
	const col = Math.max(0, Math.min(metrics.columns - 1, Math.floor((point.x - metrics.sceneRect.x) / metrics.size)));
	const row = Math.max(0, Math.min(metrics.rows - 1, Math.floor((point.y - metrics.sceneRect.y) / metrics.size)));
	return { col, row };
}

function gridNodeCenter(node, metrics) {
	return {
		x: metrics.sceneRect.x + node.col * metrics.size + metrics.size / 2,
		y: metrics.sceneRect.y + node.row * metrics.size + metrics.size / 2,
	};
}

function nodeKey(node) {
	return `${node.col},${node.row}`;
}

const DIRECTION_OFFSETS = [
	{ dc: -1, dr: -1, cost: Math.SQRT2 },
	{ dc: 0, dr: -1, cost: 1 },
	{ dc: 1, dr: -1, cost: Math.SQRT2 },
	{ dc: -1, dr: 0, cost: 1 },
	{ dc: 1, dr: 0, cost: 1 },
	{ dc: -1, dr: 1, cost: Math.SQRT2 },
	{ dc: 0, dr: 1, cost: 1 },
	{ dc: 1, dr: 1, cost: Math.SQRT2 },
];
const MAX_PATH_SQUARES = 300;
const WALL_BUCKET_CELLS = 4;

function getSoundBlockingWalls(levelId) {
	const rawWalls = canvas.scene?.walls?.contents ?? [];
	const segments = [];
	for (let i = 0; i < rawWalls.length; i += 1) {
		const wall = rawWalls[i];
		if (Number(wall.sound ?? wall.document?.sound ?? 0) === 0) continue;
		// Foundry v14 stores walls for every scene level in the same collection.
		const levels = wall._source?.levels;
		if (levelId && levels?.length && !levels.includes(levelId)) continue;
		const coords = wall.c ?? wall.document?.c;
		if (!coords || coords.length < 4) continue;
		const x1 = coords[0];
		const y1 = coords[1];
		const x2 = coords[2];
		const y2 = coords[3];
		if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
		const doorType = Number(wall.door ?? wall.document?.door ?? 0);
		const isDoor = doorType > 0;
		const isClosedDoor = isDoor && Number(wall.ds ?? wall.document?.ds ?? 0) !== OPEN_DOOR_STATE;
		if (isDoor && !isClosedDoor) continue;
		segments.push({
			x1,
			y1,
			x2,
			y2,
			minX: x1 < x2 ? x1 : x2,
			maxX: x1 > x2 ? x1 : x2,
			minY: y1 < y2 ? y1 : y2,
			maxY: y1 > y2 ? y1 : y2,
			isClosedDoor,
		});
	}
	return segments;
}

function buildWallSpatialIndex(segments, metrics) {
	const bucketSize = metrics.size * WALL_BUCKET_CELLS;
	const buckets = new Map();
	for (let i = 0; i < segments.length; i += 1) {
		const seg = segments[i];
		const minBx = Math.floor((seg.minX - metrics.sceneRect.x) / bucketSize);
		const maxBx = Math.floor((seg.maxX - metrics.sceneRect.x) / bucketSize);
		const minBy = Math.floor((seg.minY - metrics.sceneRect.y) / bucketSize);
		const maxBy = Math.floor((seg.maxY - metrics.sceneRect.y) / bucketSize);
		for (let by = minBy; by <= maxBy; by += 1) {
			for (let bx = minBx; bx <= maxBx; bx += 1) {
				const key = by * 65536 + bx;
				let list = buckets.get(key);
				if (!list) {
					list = [];
					buckets.set(key, list);
				}
				list.push(i);
			}
		}
	}
	return { segments, buckets, bucketSize, originX: metrics.sceneRect.x, originY: metrics.sceneRect.y };
}

function orientation(ax, ay, bx, by, cx, cy) {
	return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(ax, ay, bx, by, cx, cy) {
	return (
		(ax < bx ? ax : bx) - 1e-6 <= cx &&
		cx <= (ax > bx ? ax : bx) + 1e-6 &&
		(ay < by ? ay : by) - 1e-6 <= cy &&
		cy <= (ay > by ? ay : by) + 1e-6
	);
}

function segmentsIntersectCoords(ax, ay, bx, by, cx, cy, dx, dy) {
	const o1 = orientation(ax, ay, bx, by, cx, cy);
	const o2 = orientation(ax, ay, bx, by, dx, dy);
	const o3 = orientation(cx, cy, dx, dy, ax, ay);
	const o4 = orientation(cx, cy, dx, dy, bx, by);
	if (Math.abs(o1) < 1e-6 && onSegment(ax, ay, bx, by, cx, cy)) return true;
	if (Math.abs(o2) < 1e-6 && onSegment(ax, ay, bx, by, dx, dy)) return true;
	if (Math.abs(o3) < 1e-6 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
	if (Math.abs(o4) < 1e-6 && onSegment(cx, cy, dx, dy, bx, by)) return true;
	return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

// Returns -1 when blocked by a solid wall, or the number of closed doors crossed.
function evaluateStepWalls(ax, ay, bx, by, wallIndex, seenMarks, stamp) {
	const { segments, buckets, bucketSize, originX, originY } = wallIndex;
	if (!segments.length) return 0;
	const minX = ax < bx ? ax : bx;
	const maxX = ax > bx ? ax : bx;
	const minY = ay < by ? ay : by;
	const maxY = ay > by ? ay : by;
	const minBx = Math.floor((minX - originX) / bucketSize);
	const maxBx = Math.floor((maxX - originX) / bucketSize);
	const minBy = Math.floor((minY - originY) / bucketSize);
	const maxBy = Math.floor((maxY - originY) / bucketSize);
	let closedDoors = 0;

	for (let byCell = minBy; byCell <= maxBy; byCell += 1) {
		for (let bxCell = minBx; bxCell <= maxBx; bxCell += 1) {
			const bucket = buckets.get(byCell * 65536 + bxCell);
			if (!bucket) continue;
			for (let j = 0; j < bucket.length; j += 1) {
				const segIdx = bucket[j];
				if (seenMarks[segIdx] === stamp) continue;
				seenMarks[segIdx] = stamp;
				const seg = segments[segIdx];
				if (seg.maxX < minX - 1e-6 || seg.minX > maxX + 1e-6 || seg.maxY < minY - 1e-6 || seg.minY > maxY + 1e-6) {
					continue;
				}
				if (!segmentsIntersectCoords(ax, ay, bx, by, seg.x1, seg.y1, seg.x2, seg.y2)) continue;
				if (seg.isClosedDoor) {
					closedDoors += 1;
					continue;
				}
				return -1;
			}
		}
	}
	return closedDoors;
}

function heapPush(heap, key, f) {
	heap.push({ key, f });
	let i = heap.length - 1;
	while (i > 0) {
		const parent = (i - 1) >> 1;
		if (heap[parent].f <= heap[i].f) break;
		const tmp = heap[parent];
		heap[parent] = heap[i];
		heap[i] = tmp;
		i = parent;
	}
}

function heapPop(heap) {
	const top = heap[0];
	const last = heap.pop();
	if (heap.length > 0) {
		heap[0] = last;
		let i = 0;
		const len = heap.length;
		while (true) {
			const left = (i << 1) + 1;
			const right = left + 1;
			let smallest = i;
			if (left < len && heap[left].f < heap[smallest].f) smallest = left;
			if (right < len && heap[right].f < heap[smallest].f) smallest = right;
			if (smallest === i) break;
			const tmp = heap[smallest];
			heap[smallest] = heap[i];
			heap[i] = tmp;
			i = smallest;
		}
	}
	return top;
}

function findPathBetweenPoints(startPoint, endPoint, levelId, sharedWallContext = null) {
	const metrics = sharedWallContext?.metrics ?? getSceneGridMetrics();
	if (!metrics) return null;
	if (canvas.grid?.isGridless) return null;
	const start = snapPointToGridNode(startPoint, metrics);
	const goal = snapPointToGridNode(endPoint, metrics);
	const directDist = Math.hypot(goal.col - start.col, goal.row - start.row);
	if (directDist > MAX_PATH_SQUARES) return null;

	const cols = metrics.columns;
	const rows = metrics.rows;
	const wallIndex = sharedWallContext?.wallIndex ?? buildWallSpatialIndex(getSoundBlockingWalls(levelId), metrics);
	const seenMarks = sharedWallContext?.seenMarks ?? new Int32Array(wallIndex.segments.length);
	let stamp = sharedWallContext ? sharedWallContext.stamp : 0;

	const startKey = start.row * cols + start.col;
	const goalKey = goal.row * cols + goal.col;
	const heap = [];
	const closed = new Set();
	const cameFrom = new Map();
	const gScore = new Map([[startKey, 0]]);
	const doorCounts = new Map([[startKey, 0]]);
	heapPush(heap, startKey, directDist);

	let safety = 0;
	while (heap.length) {
		const popped = heapPop(heap);
		const currentKey = popped.key;
		if (closed.has(currentKey)) continue;
		if (popped.f > MAX_PATH_SQUARES) break;
		closed.add(currentKey);

		safety += 1;
		if (safety > 200000) break;

		const currentCol = currentKey % cols;
		const currentRow = (currentKey - currentCol) / cols;

		if (currentKey === goalKey) {
			const path = [];
			let traceKey = currentKey;
			while (traceKey !== undefined) {
				const c = traceKey % cols;
				const r = (traceKey - c) / cols;
				path.push({ col: c, row: r });
				traceKey = cameFrom.get(traceKey);
			}
			path.reverse();
			if (sharedWallContext) sharedWallContext.stamp = stamp;
			return {
				nodes: path,
				squares: gScore.get(currentKey) ?? 0,
				closedDoors: doorCounts.get(currentKey) ?? 0,
			};
		}

		const currentX = metrics.sceneRect.x + currentCol * metrics.size + metrics.size / 2;
		const currentY = metrics.sceneRect.y + currentRow * metrics.size + metrics.size / 2;
		const currentG = gScore.get(currentKey) ?? Number.POSITIVE_INFINITY;
		const currentDoors = doorCounts.get(currentKey) ?? 0;

		for (let d = 0; d < DIRECTION_OFFSETS.length; d += 1) {
			const dir = DIRECTION_OFFSETS[d];
			const nCol = currentCol + dir.dc;
			const nRow = currentRow + dir.dr;
			if (nCol < 0 || nRow < 0 || nCol >= cols || nRow >= rows) continue;
			const neighborKey = nRow * cols + nCol;
			if (closed.has(neighborKey)) continue;

			const tentativeScore = currentG + dir.cost;
			if (tentativeScore > MAX_PATH_SQUARES) continue;
			if (tentativeScore >= (gScore.get(neighborKey) ?? Number.POSITIVE_INFINITY)) continue;

			const neighborX = metrics.sceneRect.x + nCol * metrics.size + metrics.size / 2;
			const neighborY = metrics.sceneRect.y + nRow * metrics.size + metrics.size / 2;
			stamp += 1;
			const stepDoors = evaluateStepWalls(currentX, currentY, neighborX, neighborY, wallIndex, seenMarks, stamp);
			if (stepDoors < 0) continue;

			const f = tentativeScore + Math.hypot(goal.col - nCol, goal.row - nRow);
			if (f > MAX_PATH_SQUARES) continue;

			cameFrom.set(neighborKey, currentKey);
			gScore.set(neighborKey, tentativeScore);
			doorCounts.set(neighborKey, currentDoors + stepDoors);
			heapPush(heap, neighborKey, f);
		}
	}
	if (sharedWallContext) sharedWallContext.stamp = stamp;
	return null;
}

function createWallContextCache() {
	const metrics = getSceneGridMetrics();
	if (!metrics || canvas.grid?.isGridless) return null;
	const byLevel = new Map();
	return {
		get(levelId) {
			const cacheKey = levelId ?? '__all__';
			let ctx = byLevel.get(cacheKey);
			if (!ctx) {
				const wallIndex = buildWallSpatialIndex(getSoundBlockingWalls(levelId), metrics);
				ctx = {
					metrics,
					wallIndex,
					seenMarks: new Int32Array(wallIndex.segments.length),
					stamp: 0,
				};
				byLevel.set(cacheKey, ctx);
			}
			return ctx;
		},
	};
}

function computeAudibility(sourceToken, listenerToken, wallContextCache = null) {
	const sourceCenter = getTokenCenter(sourceToken.document);
	const listenerCenter = getTokenCenter(listenerToken.document);
	if (!sourceCenter || !listenerCenter) return null;
	const sourceLevel = sourceToken.document._source?.level;
	const listenerLevel = listenerToken.document._source?.level;
	const sharedLevel = sourceLevel === listenerLevel ? sourceLevel : undefined;
	const wallContext = wallContextCache?.get(sharedLevel) ?? null;
	const path = findPathBetweenPoints(sourceCenter, listenerCenter, sharedLevel, wallContext);
	if (!path) return null;
	return path;
}

function computeVolume(pathResult) {
	return BASE_VOLUME * Math.pow(DOOR_ATTENUATION, pathResult.closedDoors) * Math.pow(DISTANCE_ATTENUATION, pathResult.squares);
}

function computePlaybackVolume(volume) {
	const clamped = Math.max(0, Math.min(1, Number(volume) || 0));
	return Math.pow(clamped, PLAYBACK_VOLUME_EXPONENT);
}

async function triggerLocalSoundPlayback({ src, volume }) {
	try {
		if (isEndCreditsActive()) {
			logDebug(`Ignoring creature ambience playback for ${src} because end credits are active.`);
			return;
		}
		if (!isSceneCreatureAmbienceEnabled()) {
			logDebug(`Ignoring creature ambience playback for ${src} because passive creature sounds are disabled for this scene.`);
			return;
		}
		const playbackVolume = computePlaybackVolume(volume);
		logDebug(
			`Local playback requested for ${src} at computed volume ${Math.max(0, Math.min(1, volume)).toFixed(4)} and playback volume ${playbackVolume.toFixed(4)}.`
		);
		await foundry.audio.AudioHelper.play(
			{
				src,
				volume: playbackVolume,
				autoplay: true,
				loop: false,
			},
			false
		);
	} catch (error) {
		console.warn(`[PF2 Director] Failed to play creature ambience sound ${src}:`, error);
	}
}

function emitSoundToUser(userId, src, volume, sourceToken, listenerToken, pathResult) {
	const payload = {
		type: SOCKET_TYPE,
		userId,
		src,
		volume,
		sourceTokenId: sourceToken.document.id,
		listenerTokenId: listenerToken.document.id,
		closedDoors: pathResult.closedDoors,
		squares: pathResult.squares,
	};
	if (userId === game.user.id) {
		logDebug(
			`Direct local playback shortcut for source token ${payload.sourceTokenId} to listener ${payload.listenerTokenId} at volume ${Number(payload.volume ?? 0).toFixed(4)}.`
		);
		void triggerLocalSoundPlayback(payload);
		return;
	}
	game.socket?.emit(SOCKET_EVENT, payload);
}

async function findBestListenerResultForUser(user, sourceToken) {
	const listeners = getEligibleListenerTokensForUser(user, sourceToken);
	return findBestListenerResultAcrossTokens(sourceToken, listeners);
}

function getForcedLocalDebugUser(sourceToken) {
	if (!game.user?.isGM || !isForceLocalDebugEnabled()) return null;
	const controlledListeners = getControlledPlayerTokens().filter((token) => token.document.id !== sourceToken.document.id);
	const listeners = controlledListeners.length ? controlledListeners : getPlacedPlayerObservedTokens(sourceToken);
	if (!listeners.length) return null;
	return {
		user: game.user,
		listeners,
		forcedLocalDebug: true,
	};
}

function findBestListenerResultAcrossTokens(sourceToken, listeners, wallContextCache = null, audibilityCache = null) {
	if (!listeners.length) return null;
	let best = null;
	for (const listener of listeners) {
		const cacheKey = listener?.document?.id;
		let pathResult;
		if (audibilityCache && cacheKey && audibilityCache.has(cacheKey)) {
			pathResult = audibilityCache.get(cacheKey);
		} else {
			pathResult = computeAudibility(sourceToken, listener, wallContextCache);
			if (audibilityCache && cacheKey) audibilityCache.set(cacheKey, pathResult);
		}
		if (!pathResult) continue;
		if (!best || pathResult.squares < best.pathResult.squares) {
			best = { listener, pathResult };
		}
	}
	return best;
}

async function runCreatureAmbienceCycle() {
	clearAmbienceTimer();
	if (!game.user.isGM || !isFeatureEnabled() || !isSceneCreatureAmbienceEnabled()) return;
	if (isEndCreditsActive()) {
		logDebug('Skipping creature ambience because end credits are active.');
		return;
	}
	if (isCombatActive()) {
		logDebug('Skipping creature ambience because combat is active.');
		scheduleNextCycle('normal');
		return;
	}
	if (!isCreatureSoundsEnabled()) {
		logDebug('Skipping creature ambience because PF2e Creature Sounds is disabled.');
		scheduleNextCycle('normal');
		return;
	}
	if (!canvas?.ready || !canvas.scene) {
		logDebug('Skipping creature ambience because there is no active ready canvas.');
		scheduleNextCycle('short');
		return;
	}
	const sourceToken = chooseSourceToken();
	if (!sourceToken) {
		logDebug('No eligible non-player creature token was found.');
		scheduleNextCycle('short');
		return;
	}
	const cycleToken = ambienceCycleToken;
	const soundType = chooseSoundType();
	const src = await resolveCreatureSound(sourceToken.actor, soundType);
	if (cycleToken !== ambienceCycleToken) return;
	if (!src) {
		logDebug(`Source ${sourceToken.name} had no ${soundType} sound available.`);
		scheduleNextCycle('short');
		return;
	}
	const players = getConnectedPlayers();
	let anyListenerFound = false;
	const pendingPlayerPlaybacks = [];
	let loudestAudibleResult = null;
	let usedForcedLocalDebug = false;
	const listenerEntries = players.map((user) => ({
		user,
		listeners: getEligibleListenerTokensForUser(user, sourceToken),
		forcedLocalDebug: false,
	}));
	if (!listenerEntries.length) {
		const forcedLocalDebug = getForcedLocalDebugUser(sourceToken);
		if (forcedLocalDebug) {
			listenerEntries.push(forcedLocalDebug);
			usedForcedLocalDebug = true;
			logDebug(`No connected players were found; forcing local debug playback through GM ${game.user.name}.`);
		} else {
			logDebug('No connected players were found for creature ambience.');
			scheduleNextCycle('short');
			return;
		}
	}
	const wallContextCache = createWallContextCache();
	const audibilityCache = new Map();
	for (const entry of listenerEntries) {
		const bestResult = findBestListenerResultAcrossTokens(sourceToken, entry.listeners, wallContextCache, audibilityCache);
		if (!bestResult) {
			if (entry.listeners.length) anyListenerFound = true;
			continue;
		}
		anyListenerFound = true;
		const volume = computeVolume(bestResult.pathResult);
		if (volume <= 0) continue;
		pendingPlayerPlaybacks.push({
			user: entry.user,
			volume,
			listener: bestResult.listener,
			pathResult: bestResult.pathResult,
		});
		if (!loudestAudibleResult || volume > loudestAudibleResult.volume) {
			loudestAudibleResult = {
				volume,
				user: entry.user,
				listener: bestResult.listener,
				pathResult: bestResult.pathResult,
			};
		}
	}
	if (!anyListenerFound) {
		logDebug('No players had any eligible observed tokens on the active scene.');
		scheduleNextCycle('short');
		return;
	}
	if (!loudestAudibleResult) {
		logDebug(`No valid audible path was found for source ${sourceToken.name}.`);
		scheduleNextCycle('short');
		return;
	}
	if (loudestAudibleResult.volume < MIN_AUDIBLE_VOLUME) {
		logDebug(
			`Loudest player-heard ambience from ${sourceToken.name} was only ${loudestAudibleResult.volume.toFixed(4)}, below ${MIN_AUDIBLE_VOLUME.toFixed(1)}.`
		);
		scheduleNextCycle('short');
		return;
	}
	for (const playback of pendingPlayerPlaybacks) {
		logDebug(
			`Playing ${soundType} ambience from ${sourceToken.name} for ${playback.user.name}: ${playback.pathResult.squares.toFixed(2)} squares, ${playback.pathResult.closedDoors} closed doors, volume ${playback.volume.toFixed(4)}.`
		);
		emitSoundToUser(playback.user.id, src, playback.volume, sourceToken, playback.listener, playback.pathResult);
	}
	if (loudestAudibleResult && !usedForcedLocalDebug) {
		for (const gm of getConnectedGMs()) {
			logDebug(
				`Mirroring ${soundType} ambience from ${sourceToken.name} for GM ${gm.name} at player-max volume ${loudestAudibleResult.volume.toFixed(4)}.`
			);
			emitSoundToUser(
				gm.id,
				src,
				loudestAudibleResult.volume,
				sourceToken,
				loudestAudibleResult.listener,
				loudestAudibleResult.pathResult
			);
		}
	}
	scheduleNextCycle('normal');
}

function restartCreatureAmbience() {
	ambienceCycleToken += 1;
	clearAmbienceTimer();
	if (!game.user.isGM || !isFeatureEnabled()) return;
	if (isEndCreditsActive()) return;
	scheduleNextCycle('normal');
}

Hooks.once('ready', () => {
	game.socket?.on(SOCKET_EVENT, (data) => {
		if (data?.type !== SOCKET_TYPE) return;
		if (data.userId !== game.user.id) return;
		if (typeof data.src !== 'string' || !data.src.trim()) return;
		if (isEndCreditsActive()) {
			logDebug(`Ignoring creature ambience playback for ${data.src} because end credits are active.`);
			return;
		}
		logDebug(
			`Socket playback received for source token ${data.sourceTokenId ?? '?'} to listener ${data.listenerTokenId ?? '?'} at volume ${Number(data.volume ?? 0).toFixed(4)}.`
		);
		void triggerLocalSoundPlayback(data);
	});
	restartCreatureAmbience();
});

Hooks.on('canvasReady', () => {
	restartCreatureAmbience();
});

Hooks.on('combatStart', () => {
	restartCreatureAmbience();
});

Hooks.on('deleteCombat', () => {
	restartCreatureAmbience();
});

Hooks.on('updateCombat', (_combat, changes) => {
	if (changes && !Object.hasOwn(changes, 'round') && !Object.hasOwn(changes, 'active')) return;
	if (isCombatActive()) {
		clearAmbienceTimer();
		return;
	}
	restartCreatureAmbience();
});

Hooks.on('updateScene', (scene, changes) => {
	if (scene?.id !== canvas?.scene?.id) return;
	if (Object.prototype.hasOwnProperty.call(changes?.flags?.[MODULE_ID] ?? {}, SCENE_FLAG)) restartCreatureAmbience();
});

function createSceneCreatureSoundsGroup(scene) {
	const enabled = isSceneCreatureAmbienceEnabled(scene);
	const row = document.createElement('div');
	row.className = 'form-group';
	row.innerHTML = `
		<label>Passive Creature Sounds</label>
		<div class="form-fields">
			<input type="checkbox" name="flags.${MODULE_ID}.${SCENE_FLAG}" ${enabled ? 'checked' : ''} />
		</div>
		<p class="hint">Allow PF2 Director to play ambient creature sounds in this scene. Enabled by default.</p>
	`;
	return row;
}

function appendSceneCreatureSoundsSetting(rendered, scene) {
	const root = rendered?.[game.system?.id] ?? rendered?.main ?? Object.values(rendered ?? {})[0];
	if (!root || root.querySelector?.(`[name="flags.${MODULE_ID}.${SCENE_FLAG}"]`)) return rendered;
	root.appendChild(createSceneCreatureSoundsGroup(scene));
	return rendered;
}

function prepareSceneConfig() {
	const sheets = CONFIG.Scene?.sheetClasses?.base ?? {};
	const entry = Object.entries(sheets).find(([key, value]) => key.startsWith(`${game.system?.id}.`) && value.default)
		?? Object.entries(sheets).find(([key]) => key === 'pf2e.SceneConfigPF2e');
	const [key, registration] = entry ?? [];
	const target = `CONFIG.Scene.sheetClasses.base['${key}'].cls.prototype._renderHTML`;
	const sceneConfigClass = registration?.cls;
	if (!sceneConfigClass?.prototype?._renderHTML) {
		console.warn('[PF2 Director] Could not find the system Scene Configuration renderer.');
		return;
	}

	if (globalThis.libWrapper?.register) {
		globalThis.libWrapper.register(MODULE_ID, target, async function (wrapped, ...args) {
			const rendered = await wrapped(...args);
			return appendSceneCreatureSoundsSetting(appendRandomDoorLockSetting(rendered, this.document), this.document);
		}, 'WRAPPER');
		return;
	}

	const originalRenderHTML = sceneConfigClass.prototype._renderHTML;
	sceneConfigClass.prototype._renderHTML = async function (...args) {
		const rendered = await originalRenderHTML.apply(this, args);
		return appendSceneCreatureSoundsSetting(appendRandomDoorLockSetting(rendered, this.document), this.document);
	};
}

Hooks.once('ready', prepareSceneConfig);

// Classic SceneConfig fallback for runtimes that still emit this hook.
Hooks.on('renderSceneConfig', (_app, html) => {
	const root = html instanceof HTMLElement ? html : html?.[0];
	if (!root || root.querySelector(`[name="flags.${MODULE_ID}.${SCENE_FLAG}"]`)) return;
	const basicTab = root.querySelector('.tab[data-tab="basic"]');
	(basicTab ?? root.querySelector('form'))?.appendChild(createSceneCreatureSoundsGroup(_app?.object ?? _app?.document));
});

Hooks.on('updateSetting', (setting) => {
	if (
		!setting?.key?.startsWith(`${MODULE_ID}.enableCreatureAmbience`) &&
		!setting?.key?.startsWith(`${MODULE_ID}.creatureAmbienceDebug`) &&
		!setting?.key?.startsWith(`${MODULE_ID}.endCreditsActive`)
	) return;
	restartCreatureAmbience();
});
