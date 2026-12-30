export const MODULE_ID = 'pf2-david-music-control';
import { exportMusicConfig, importMusicConfig } from './transfer.js';

class VictoryFireworksImageConfig extends FormApplication {
	static get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: 'dmc-victory-fireworks-image-config',
			title: 'Victory Fireworks Image',
			template: 'modules/pf2-david-music-control/templates/victory-fireworks-image-config.hbs',
			width: 520,
			height: 'auto',
			closeOnSubmit: true,
		});
	}

	getData() {
		return {
			victoryFireworksTexture: game.settings.get(MODULE_ID, 'victoryFireworksTexture') ?? '',
		};
	}

	activateListeners(html) {
		super.activateListeners(html);
		html.find('[data-action="clear-image"]').on('click', () => {
			html.find('[name="victoryFireworksTexture"]').val('');
		});
	}

	async _updateObject(_event, formData) {
		await game.settings.set(MODULE_ID, 'victoryFireworksTexture', formData.victoryFireworksTexture ?? '');
		ui.notifications.info('Victory fireworks image saved.');
	}
}

class DetectedTokenImageConfig extends FormApplication {
	static get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: 'dmc-detected-token-image-config',
			title: 'Detected Token Image',
			template: 'modules/pf2-david-music-control/templates/detected-token-image-config.hbs',
			width: 520,
			height: 'auto',
			closeOnSubmit: true,
		});
	}

	getData() {
		return { detectedTokenImage: game.settings.get(MODULE_ID, 'detectedTokenImage') ?? '' };
	}

	activateListeners(html) {
		super.activateListeners(html);
		html.find('[data-action="clear-image"]').on('click', () => html.find('[name="detectedTokenImage"]').val(''));
	}

	async _updateObject(_event, formData) {
		await game.settings.set(MODULE_ID, 'detectedTokenImage', formData.detectedTokenImage ?? '');
		ui.notifications.info('Detected token image saved.');
	}
}

class VillainPointDreadSoundConfig extends FormApplication {
	static get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: 'dmc-villain-point-dread-sound-config',
			title: 'Villain Point Dread Sound',
			template: 'modules/pf2-david-music-control/templates/villain-point-dread-sound-config.hbs',
			width: 520,
			height: 'auto',
			closeOnSubmit: true,
		});
	}

	getData() {
		const volume = Number(game.settings.get(MODULE_ID, 'villainPointNoticeVolume') ?? 0.7);
		return {
			villainPointNoticeSound: game.settings.get(MODULE_ID, 'villainPointNoticeSound') ?? '',
			villainPointNoticeVolume: volume,
			volumePct: Math.round(volume * 100),
		};
	}

	activateListeners(html) {
		super.activateListeners(html);

		html.find('[data-action="clear-audio"]').on('click', () => {
			html.find('[name="villainPointNoticeSound"]').val('');
		});

		html.find('[data-action="test-audio"]').on('click', () => {
			const src = String(html.find('[name="villainPointNoticeSound"]').val() ?? '').trim();
			if (!src) return;
			const volume = parseFloat(html.find('[name="villainPointNoticeVolume"]').val()) || 0.7;
			try {
				getAudioHelper()?.play?.({ src, volume, autoplay: true, loop: false }, false);
			} catch (error) {
				console.warn('[PF2 Director] Could not play villain point dread preview:', error);
			}
		});

		html.find('[name="villainPointNoticeVolume"]').on('input', (event) => {
			html.find('.dmc-volume-label').text(`${Math.round(Number(event.target.value || 0) * 100)}%`);
		});
	}

	async _updateObject(_event, formData) {
		const selectedSound = String(this.element?.find?.('[name="villainPointNoticeSound"]').val?.() ?? formData.villainPointNoticeSound ?? '').trim();
		await game.settings.set(MODULE_ID, 'villainPointNoticeSound', selectedSound);
		await game.settings.set(
			MODULE_ID,
			'villainPointNoticeVolume',
			Math.max(0, Math.min(1, parseFloat(formData.villainPointNoticeVolume) || 0.7))
		);
		ui.notifications.info('Villain point dread sound saved.');
	}
}

function getAudioHelper() {
	return globalThis.AudioHelper ?? foundry?.audio?.AudioHelper ?? null;
}

const settings = {
	enablePlayerPreferences: {
		name: 'Enable Player Preferences',
		hint: 'Add a Player Preferences button to the Token Controls for everyone in this world.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
		requiresReload: true,
	},
	playerPreferences: {
		scope: 'user',
		config: false,
		type: Object,
		default: {},
	},
	defaultPlaylist: {
		name: 'Default Playlist',
		hint: 'Select the default playlist, otherwise one will be selected at random. Reload to update the list.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	pauseAmbience: {
		name: 'Pause Ambience Sounds',
		hint: 'When combat starts, all ambience sound is paused. It resumes once combat finishes.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: true,
	},
	combatComingMusic: {
		name: 'Combat Is Coming Music',
		hint: 'Play this playlist while a combat encounter is prepared but initiative has not started.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	playSceneMusic: {
		name: 'Play Scene Music',
		hint: 'When entering a scene, if nothing is playing, look for a playlist matching the scene name and play it.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	dragonColorRandomization: {
		name: 'Dragon Color Randomization',
		hint: 'When a GM places a dragon token, keep it invisible while choosing another dragon name and token art. The token and actor sheet portrait change; the actor name and stats stay unchanged.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	randomlyLockedDoors: {
		name: 'Randomly Locked Doors',
		hint: 'On a player’s first attempt to open each door in a scene, there is a chance it is found locked.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	randomlyLockedDoorsChance: {
		name: 'Random Door Lock Chance (%)',
		hint: 'Chance that a door is found locked the first time a player tries to open it.',
		scope: 'world',
		config: true,
		type: Number,
		range: { min: 0, max: 100, step: 1 },
		default: 20,
	},
	randomlyTrappedDoorsChance: {
		name: 'Random Door Trap Chance (%)',
		hint: 'Independently determine whether a door has a trap the first time a player tries to open it.',
		scope: 'world',
		config: true,
		type: Number,
		range: { min: 0, max: 100, step: 1 },
		default: 20,
	},
	autoTokenLevel: {
		name: 'Automatically Update Token Level from Elevation',
		hint: 'When a token elevation changes, assign it to the scene level whose elevation range contains it. Players must confirm level transitions; declining leaves the token in place.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	fireGlows: {
		name: 'Fire Glows',
		hint: 'Actors with persistent fire damage gain a torch-animated light effect (15 feet bright, 30 feet dim, 360 degrees). The effect is removed when all persistent fire damage ends.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enhancedVision: {
		name: 'Enhanced Vision',
		hint: 'Calculate each token\'s vision from all four corners of its footprint instead of only from its center. This increases perception work, especially with many tokens. Reload the scene after changing this setting if the current view does not update immediately.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
		onChange: () => canvas?.perception?.update?.({ initializeVision: true, refreshVision: true }),
	},
	useDetectedTokenImage: {
		name: 'Use Custom Image for Detected Tokens',
		hint: 'When PF2e or SF2e obscures a token with a detection effect, show the selected image beneath the normal tint, fade, and rings.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
		onChange: refreshDetectedTokenImages,
	},
	detectedTokenImage: {
		name: 'Detected Token Image',
		hint: 'Image shown beneath PF2e or SF2e detection effects when the custom image option is enabled.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
		onChange: refreshDetectedTokenImages,
	},
	enhancedVisionDebug: {
		name: 'Enhanced Vision Debug',
		hint: 'Draw and log Enhanced Vision centers, corners, wall collisions, and final viewpoints for troubleshooting. Disable after testing.',
		scope: 'client',
		config: true,
		type: Boolean,
		default: false,
		onChange: () => canvas?.perception?.update?.({ initializeVision: true, refreshVision: true }),
	},
	enableCreatureAmbience: {
		name: 'Enable Creature Ambience',
		hint: 'Periodically plays PF2e Creature Sounds creature noises for players who have a path from the source creature to that player\'s nearest placed Observer-or-owner token, with closed doors and distance muffling the result.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enableCultSystem: {
		name: 'Enable Cult System',
		hint: 'Adds a Cult tab to PF2e and SF2e party sheets for tracking cult statistics, phase notes, and level checks.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enableFullRest: {
		name: 'Enable Full Rest',
		hint: 'Adds a Recover button to PF2e and SF2e party sheets that fully restores party members and removes Wounded.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enableBossStages: {
		name: 'Enable Multi-Stage Bosses',
		hint: 'Allows the GM to make monsters at least 2 levels above the party average into a 3-stage Boss on their sheet (50% max HP per stage; dropping to 0 HP restores full HP, clears PC-originated negative effects and prone/wounded/dying, and advances through 3 stages before defeat).',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enablePartyStashMerchant: {
		name: 'Enable Item Piles Party Stash Merchant',
		hint: 'Adds a Use Party Stash button inside Item Piles merchant windows so purchases and sales use the party actor.',
		scope: 'world',
		config: true,
		type: Boolean,
		// Item Piles is not available yet when this settings object is imported.
		// The setup hook supplies the runtime-dependent default below.
		default: false,
		onChange: () => globalThis.PF2DirectorPartyStash?.sync?.(),
	},
	enableAtWillRecharge: {
		name: 'Enable At-Will Recharge',
		hint: 'Automatically restores uses for PF2e and SF2e items named with "(at will)" immediately after they are used.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: true,
	},
	enableUntypedRollRetyping: {
		name: 'Enable Roll Retyping',
		hint: 'Allows GMs and eligible players to reinterpret non-d20 roll chat cards as typed damage or healing and create a derived follow-up card.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enableHalfDamageButton: {
		name: 'Enable Half Damage Button',
		hint: 'Adds a Half button to PF2e and SF2e damage chat cards and creates a follow-up damage card that preserves the original context as closely as possible.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	autoApplyDamage: {
		name: 'Apply Damage Automatically',
		hint: 'For PF2e and SF2e damage cards, automatically click compatible target-aware damage-application buttons for only NPC targets or all targets.',
		scope: 'world',
		config: true,
		type: String,
		choices: {
			none: 'None',
			npc: 'Only to NPCs',
			always: 'Always',
		},
		default: 'none',
	},
	autoRollToolbeltSaves: {
		name: 'Roll Toolbelt Saves Automatically',
		hint: 'For PF2e Toolbelt save cards, automatically roll saves for NPC targets, everyone, or nobody.',
		scope: 'world',
		config: true,
		type: String,
		choices: {
			none: 'Never',
			npc: 'For NPCs',
			always: 'For Everyone',
		},
		default: 'none',
	},
	downgradeSaveCritUpgrades: {
		name: 'Downgrade Feature Save Crit Successes',
		hint: 'Downgrade PF2e/SF2e class feature and feat save upgrades (Success to Critical Success) back to Success while keeping natural Critical Successes. On PF2e Toolbelt basic damage saves, downgraded successes take quarter (0.25x) damage.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	enableErrataResistance: {
		name: 'Errata Resistance',
		hint: 'Use the PF2e Player Core p. 408 errata rules for Immunities, Weaknesses, and Resistances: each weakness and resistance applies at most once per single effect, multiple weaknesses (e.g., damage type and material) can apply together, and multi-type resistances (such as physical, spells, or all damage) apply once to the most beneficial damage type.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	creatureAmbienceDebug: {
		name: 'Creature Ambience Debug Logging',
		hint: 'Log creature ambience scheduling, pathfinding, and per-user playback decisions to the browser console.',
		scope: 'client',
		config: true,
		type: Boolean,
		default: false,
	},
	creatureAmbienceForceLocalDebug: {
		name: 'Force Local Creature Ambience Debug',
		hint: 'Debug only. If no non-GM players are connected, allow the local GM client to test creature ambience using controlled player-facing tokens as listener anchors.',
		scope: 'client',
		config: true,
		type: Boolean,
		default: false,
	},
	enableVillainPoints: {
		name: 'Enable Villain Points',
		hint: 'Tracks spent hero points from character sheets, grants 1 villain point for every 2 hero point uses, and lets the GM spend villain points on chat rerolls.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	villainPointHeroPointRate: {
		name: 'Hero Points Per Villain Point',
		hint: 'How many hero point uses are required before the GM gains 1 villain point.',
		scope: 'world',
		config: true,
		type: Number,
		range: { min: 1, max: 10, step: 1 },
		default: 2,
	},
	pauseTrack: {
		name: 'Pause Tracks',
		hint: 'When switching tracks, pause old tracks instead of stopping them, unless they are a playlist.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: true,
	},
	fireworksOnVictory: {
		name: 'Fireworks on Victory',
		hint: 'On Foundry V14+, show colorful victory fireworks based on encounter XP when combat ends.',
		scope: 'world',
		config: true,
		type: Boolean,
		default: false,
	},
	victoryFireworksTexture: {
		name: 'Victory Fireworks Image',
		hint: 'Stored custom particle image for victory fireworks.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	traitRules: {
		name: 'Trait Music Rules',
		hint: 'Stored trait-based music rules.',
		scope: 'world',
		config: false,
		type: String,
		default: '[]',
	},
	villainPointNoticeSound: {
		name: 'Villain Point Dread Sound',
		hint: 'Optional audio file to play for all connected users whenever the GM gains a villain point.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	villainPointNoticeVolume: {
		name: 'Villain Point Dread Volume',
		hint: 'How loud the villain-point dread sound should be for connected users.',
		scope: 'world',
		config: false,
		type: Number,
		range: { min: 0, max: 1, step: 0.05 },
		default: 0.7,
	},
	villainPointState: {
		name: 'Villain Point State',
		hint: 'Stored villain point counters and reset markers.',
		scope: 'world',
		config: false,
		type: String,
		default: '{}',
	},
	villainPointWidgetPosition: {
		name: 'Villain Point Widget Position',
		hint: 'Stored client position for the floating GM villain point widget.',
		scope: 'client',
		config: false,
		type: String,
		default: '',
	},
	migrated: {
		name: 'Migrated',
		hint: 'Internal migration marker.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	partyStashItemPilesBackup: {
		name: 'Party Stash Item Piles Backup',
		hint: 'Internal party stash integration state.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	partyStashItemPilesManaged: {
		name: 'Party Stash Item Piles Managed',
		hint: 'Internal party stash integration state.',
		scope: 'world',
		config: false,
		type: Boolean,
		default: false,
	},
	victoryMusicGeneric: {
		name: 'Victory Music (Generic)',
		hint: 'Stored generic victory music selection.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	victoryMusicTrivial: {
		name: 'Victory Music (Trivial)',
		hint: 'Stored trivial victory music selection.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	victoryMusicBoss: {
		name: 'Victory Music (Boss)',
		hint: 'Stored boss victory music selection.',
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
};

export function getSetting(name) {
	const value = game.settings.get(MODULE_ID, name);
	if (name !== 'traitRules') return value;
	if (Array.isArray(value)) return value;
	if (typeof value !== 'string' || !value) return [];
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed : [];
	} catch (_error) {
		return [];
	}
}

export function setSetting(name, value) {
	if (name === 'traitRules') {
		return game.settings.set(MODULE_ID, name, JSON.stringify(value ?? []));
	}
	return game.settings.set(MODULE_ID, name, value);
}

Hooks.once('setup', () => {
	for (const [key, setting] of Object.entries(settings)) {
		try {
			const settingData = key === 'enablePartyStashMerchant'
				? { ...setting, default: !!game.modules.get('item-piles')?.active }
				: setting;
			game.settings.register(MODULE_ID, key, settingData);
		} catch (error) {
			console.error(`PF2 Director | Failed to register setting ${key}`, error);
		}
	}

	try {
		game.settings.registerMenu(MODULE_ID, 'victoryFireworksImageMenu', {
			name: 'Victory Fireworks Image',
			label: 'Configure Image',
			hint: 'Choose an optional custom particle image for victory fireworks. Keep the image small for performance.',
			icon: 'fas fa-image',
			type: VictoryFireworksImageConfig,
			restricted: true,
		});
	} catch (error) {
		console.error('PF2 Director | Failed to register menu victoryFireworksImageMenu', error);
	}

	try {
		game.settings.registerMenu(MODULE_ID, 'detectedTokenImageMenu', {
			name: 'Detected Token Image',
			label: 'Choose Image',
			hint: 'Choose the image displayed under PF2e or SF2e detection effects when enabled.',
			icon: 'fas fa-eye',
			type: DetectedTokenImageConfig,
			restricted: true,
		});
	} catch (error) {
		console.error('PF2 Director | Failed to register menu detectedTokenImageMenu', error);
	}

	try {
		game.settings.registerMenu(MODULE_ID, 'villainPointDreadSoundMenu', {
			name: 'Villain Point Dread Sound',
			label: 'Configure Sound',
			hint: 'Choose an optional audio cue and volume for villain point dread moments.',
			icon: 'fas fa-skull',
			type: VillainPointDreadSoundConfig,
			restricted: true,
		});
	} catch (error) {
		console.error('PF2 Director | Failed to register menu villainPointDreadSoundMenu', error);
	}
});

function findSettingsRow(root, key) {
	const field = root.querySelector(`[name="${MODULE_ID}.${key}"]`);
	if (field) return field.closest('.form-group') ?? field.closest('div');
	const button = root.querySelector(`button[data-key="${MODULE_ID}.${key}"]`);
	return button?.closest('.form-group') ?? button?.closest('div') ?? null;
}

function refreshDetectedTokenImages() {
	for (const token of canvas?.tokens?.placeables ?? []) {
		token.renderFlags?.set?.({ refreshVisibility: true });
	}
}

function createSection(title, description = '') {
	const section = document.createElement('section');
	section.className = 'dmc-settings-section';
	section.innerHTML = `
		<header class="dmc-settings-header">
			<h3>${title}</h3>
			${description ? `<p>${description}</p>` : ''}
		</header>
		<div class="dmc-settings-section-body"></div>
	`;
	return section;
}

function buildTransferRow() {
	const wrapper = document.createElement('div');
	wrapper.className = 'form-group cmm-transfer-row';
	wrapper.innerHTML = `
		<label>Music Config</label>
		<div class="form-fields" style="gap: 0.5rem;">
			<button type="button" id="cmm-export-btn" style="flex:1">
				<i class="fas fa-file-export"></i> Export
			</button>
			<button type="button" id="cmm-import-btn" style="flex:1">
				<i class="fas fa-file-import"></i> Import
			</button>
		</div>
		<p class="hint">Export or import combat playlists and trait rules as a JSON file.</p>
	`;

	wrapper.querySelector('#cmm-export-btn').addEventListener('click', () => {
		exportMusicConfig();
	});

	wrapper.querySelector('#cmm-import-btn').addEventListener('click', () => {
		importMusicConfig();
	});

	return wrapper;
}

function appendRows(root, container, keys) {
	for (const key of keys) {
		const row = findSettingsRow(root, key);
		if (row) container.appendChild(row);
	}
}

// Group module settings and inject Export/Import buttons into the settings UI.
Hooks.on('renderSettingsConfig', (_app, html) => {
	const root = html instanceof HTMLElement ? html : html[0];
	if (!root) return;
	const isPf2Family = ['pf2e', 'sf2e'].includes(game.system?.id);
	const existingModuleContainer = root.querySelector('.dmc-settings-section .dmc-settings-section-body')?.closest('.dmc-settings-section')?.parentElement;

	root.querySelectorAll('.dmc-settings-section').forEach((section) => {
		const body = section.querySelector('.dmc-settings-section-body');
		if (!body) return;
		while (body.firstChild) (existingModuleContainer ?? root).appendChild(body.firstChild);
		section.remove();
	});
	root.querySelectorAll('.dmc-settings-header').forEach((header) => {
		if (!header.closest('.dmc-settings-section')) header.remove();
	});
	root.querySelectorAll('.cmm-transfer-row').forEach((row) => row.remove());
	if (!isPf2Family) {
		for (const key of [
			'traitMusicMenu', 'enableCreatureAmbience', 'enableCultSystem', 'enableFullRest', 'enableBossStages',
			'enablePartyStashMerchant', 'enableAtWillRecharge', 'enableUntypedRollRetyping',
			'enableHalfDamageButton', 'autoApplyDamage', 'autoRollToolbeltSaves', 'downgradeSaveCritUpgrades', 'enableErrataResistance',
			'creatureAmbienceDebug', 'creatureAmbienceForceLocalDebug', 'fireGlows',
			'useDetectedTokenImage', 'detectedTokenImageMenu', 'randomlyLockedDoors',
			'randomlyLockedDoorsChance', 'randomlyTrappedDoorsChance', 'enableVillainPoints', 'villainPointHeroPointRate',
			'villainPointDreadSoundMenu',
		]) findSettingsRow(root, key)?.remove();
	}

	const sectionConfigs = [
		{
			title: 'Player Preferences',
			keys: ['enablePlayerPreferences'],
			gmOnly: true,
		},
		{
			title: 'Music',
			description: 'Combat playlists, scene matching, and victory audio behavior.',
			keys: isPf2Family
				? ['combatMusicMenu', 'traitMusicMenu', 'victoryMusicMenu', 'pauseAmbience', 'playSceneMusic', 'enableCreatureAmbience', 'pauseTrack', 'fireworksOnVictory', 'victoryFireworksImageMenu']
				: ['combatMusicMenu', 'victoryMusicMenu', 'pauseAmbience', 'playSceneMusic', 'pauseTrack', 'fireworksOnVictory', 'victoryFireworksImageMenu'],
			gmOnly: true,
			extraRow: game.user.isGM ? buildTransferRow() : null,
		},
		...(isPf2Family ? [{
			title: 'PF2e / SF2e Tools',
			description: 'Optional PF2e and SF2e utilities for party management, chat workflows, and creature presentation.',
			keys: ['dragonColorRandomization', 'enableBossStages', 'enableCultSystem', 'enableFullRest', 'enablePartyStashMerchant', 'enableAtWillRecharge', 'enableUntypedRollRetyping', 'enableHalfDamageButton', 'autoApplyDamage', 'autoRollToolbeltSaves', 'downgradeSaveCritUpgrades', 'enableErrataResistance', 'creatureAmbienceDebug', 'creatureAmbienceForceLocalDebug'],
			gmOnlyKeys: ['autoApplyDamage', 'autoRollToolbeltSaves', 'downgradeSaveCritUpgrades', 'enableErrataResistance'],
		}] : []),
		{
			title: 'Vision',
			description: 'Optional token vision enhancements.',
			keys: isPf2Family
				? ['enhancedVision', 'enhancedVisionDebug', 'fireGlows', 'useDetectedTokenImage', 'detectedTokenImageMenu']
				: ['enhancedVision', 'enhancedVisionDebug'],
			gmOnlyKeys: ['fireGlows', 'useDetectedTokenImage', 'detectedTokenImageMenu'],
		},
		...(isPf2Family ? [{
			title: 'Doors',
			description: 'Set independent lock and trap chances for doors opened by players.',
			keys: ['randomlyLockedDoors', 'randomlyLockedDoorsChance', 'randomlyTrappedDoorsChance'],
			gmOnly: true,
		}, {
			title: 'Villain Points',
			description: 'Hero-point conversion, rerolls, and synchronized dread cues for the table.',
			keys: ['enableVillainPoints', 'villainPointHeroPointRate', 'villainPointDreadSoundMenu'],
			gmOnly: true,
		}] : []),
		{
			title: 'Dramatic Health Display',
			description: 'Overlay position, visibility rules, and per-user sound feedback for HP changes.',
			keys: ['dramaticHealthBarPosition', 'dramaticHealthShowAlways', 'dramaticHealthMinChangePercent', 'dramaticHealthDebugMode'],
		},
		{
			title: 'End Credits',
			description: 'Credits music, background media, memoriam source, and live start or stop control.',
			keys: ['endCreditsMusicConfig', 'endCreditsImageConfig', 'endCreditsMemoriamFolder', 'endCreditsToggle'],
			gmOnly: true,
		},
	];

	const firstRow = sectionConfigs.flatMap((section) => section.keys).map((key) => findSettingsRow(root, key)).find(Boolean);
	if (!firstRow) return;
	const moduleContainer = firstRow.parentElement;
	if (!moduleContainer) return;

	const fragment = document.createDocumentFragment();
	for (const config of sectionConfigs) {
		if (config.gmOnly && !game.user.isGM) continue;
		const section = createSection(config.title, config.description);
		const body = section.querySelector('.dmc-settings-section-body');
		appendRows(root, body, config.keys);
		if (!game.user.isGM && config.gmOnlyKeys?.length) {
			for (const key of config.gmOnlyKeys) {
				findSettingsRow(body, key)?.remove();
			}
		}
		if (config.extraRow) body.appendChild(config.extraRow);
		if (body.childElementCount) fragment.appendChild(section);
	}

	moduleContainer.prepend(fragment);
});
