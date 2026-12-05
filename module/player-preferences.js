import { MODULE_ID, getSetting, setSetting } from './settings.js';

const SETTING = 'playerPreferences';
const ENABLED_SETTING = 'enablePlayerPreferences';
const TOOL = 'pf2-director-player-preferences';
const OVERVIEW = 'pf2-director-player-preferences-overview';
const TAB_CONFIG = { navSelector: '.tabs', contentSelector: '.preferences-tabs', initial: 'difficulty' };
const EXPORT_FORMAT = 'pf2-director-player-preferences';
const EXPORT_VERSION = 3;
const ENJOYMENT_SCALE = ['Very little enjoyment', 'Some enjoyment', 'Moderate enjoyment', 'High enjoyment', 'A lot of enjoyment'];
const BOUNDARY_CHOICES = {
	okay: 'Okay to include',
	discuss: 'Check with me first',
	offscreen: 'Fade to black',
	omit: 'Leave out',
};
const ORIGINAL_FIELDS = new Set(['combatDifficulty', 'roleplay', 'combat', 'exploration', 'characterDeath']);
const TABS = [
	{
		id: 'difficulty',
		label: 'Difficulty',
		fields: [
			{ key: 'combatDifficulty', label: 'Combat Difficulty',
				scale: ['Easy encounters', 'Mild challenge', 'Moderate challenge', 'Hard encounters', 'Very challenging encounters'] },
			{ key: 'tacticalComplexity', label: 'Tactical Complexity',
				scale: ['Straightforward fights', 'Light tactics', 'Moderate tactics', 'Tactical teamwork', 'Complex positioning and teamwork'] },
			{ key: 'puzzleDifficulty', label: 'Puzzle Difficulty',
				scale: ['Clear clues and quick solves', 'Easy puzzles', 'Moderate puzzles', 'Hard puzzles', 'Challenging puzzles with subtle clues'] },
		],
	},
	{
		id: 'activities',
		label: 'Activities',
		hint: 'Rate how much you enjoy each activity.',
		fields: [
			{ key: 'roleplay', label: 'Roleplay' },
			{ key: 'combat', label: 'Combat' },
			{ key: 'exploration', label: 'Exploration' },
			{ key: 'investigation', label: 'Mysteries and Investigation' },
			{ key: 'puzzles', label: 'Puzzles and Riddles' },
			{ key: 'intrigue', label: 'Social and Political Intrigue' },
			{ key: 'downtime', label: 'Downtime and Crafting' },
		].map((field) => ({ ...field, scale: ENJOYMENT_SCALE })),
	},
	{
		id: 'character-death',
		label: 'Character Death',
		fields: [
			{ key: 'characterDeath', label: 'Character Death',
				scale: ['Strongly prefer to avoid death', 'Prefer a chance to prevent it', 'Accept death if stakes are clear', 'Usually let the dice decide', 'Let the dice decide'] },
			{ key: 'deathCheckIn', label: 'Check In Before a Death Is Final', choices: {
				always: 'Always check with me',
				surprise: 'Check if the death is unexpected',
				unneeded: 'I’m okay without a check-in',
			} },
			{ key: 'returnFromDeath', label: 'Returning From Death', choices: {
				available: 'Make a return readily available',
				quest: 'Make a return rare or a quest',
				final: 'Prefer death to be permanent',
			} },
		],
	},
	{
		id: 'story',
		label: 'Story & Tone',
		fields: [
			{ key: 'campaignTone', label: 'Campaign Tone',
				scale: ['Lighthearted', 'Mostly light with serious moments', 'A mix of light and serious', 'Mostly serious', 'Grim and serious'] },
			{ key: 'campaignDirection', label: 'Campaign Direction',
				scale: ['Guided by clear story hooks', 'Mostly guided, with room to choose', 'Mix of guided and player-led play', 'Mostly player-led, with some hooks', 'Player-led sandbox'] },
			{ key: 'storyPace', label: 'Story Pace',
				scale: ['Slow burn with room to linger', 'Unhurried', 'Moderate pace', 'Brisk pace', 'Fast-moving story'] },
			{ key: 'backstoryFocus', label: 'Character Backstory',
				scale: ['Stays in the background', 'Occasional callbacks', 'Regular ties to the plot', 'Shapes some story arcs', 'Drives major story arcs'] },
		],
	},
	{
		id: 'table-style',
		label: 'Table Style',
		fields: [
			{ key: 'rulesStyle', label: 'Rules and Rulings',
				scale: ['Flexible rulings', 'Favor flexible rulings', 'Balance rules and rulings', 'Usually follow written rules', 'Closely follow written rules'] },
			{ key: 'roleplayStyle', label: 'Roleplay Delivery',
				scale: ['Describe what I do', 'Mostly describe my actions', 'Mix description and dialogue', 'Mostly speak in character', 'Speak and act in character'] },
			{ key: 'spotlight', label: 'Character Spotlight',
				scale: ['Mostly shared scenes', 'Occasional moments of focus', 'Mix of group and solo focus', 'Frequent moments of focus', 'Regular scenes focused on me'] },
			{ key: 'feedback', label: 'Campaign Check-ins', choices: {
				private: 'One-on-one',
				group: 'As a group',
				either: 'Either works for me',
			} },
		],
	},
	{
		id: 'boundaries',
		label: 'Boundaries',
		hint: 'Choose how each topic should be handled. Your export includes these choices.',
		fields: [
			{ key: 'horrorBoundary', label: 'Horror and Dread' },
			{ key: 'violenceBoundary', label: 'Graphic Violence' },
			{ key: 'pcFlirtingBoundary', label: 'Another PC Flirting With My Character', since: 3 },
			{ key: 'pcRomanceBoundary', label: 'Romance With Another PC', legacyKey: 'romanceBoundary' },
			{ key: 'npcFlirtingBoundary', label: 'An NPC Flirting With My Character', since: 3 },
			{ key: 'npcRomanceBoundary', label: 'Romance With an NPC', legacyKey: 'romanceBoundary' },
			{ key: 'partyConflictBoundary', label: 'Conflict Between Player Characters' },
			{ key: 'lossOfControlBoundary', label: 'Magical Control of My Character' },
		].map((field) => ({ ...field, choices: BOUNDARY_CHOICES })),
	},
];
const FIELDS = TABS.flatMap(({ fields }) => fields);

function isRating(value) {
	return Number.isInteger(value) && value >= 1 && value <= 5;
}

function getAnswerOptions(field) {
	return field.choices ?? Object.fromEntries(field.scale.map((label, index) => [index + 1, `${index + 1} — ${label}`]));
}

function isValidPreference({ choices }, value) {
	if (value === null) return true;
	if (choices) return typeof value === 'string' && Object.hasOwn(choices, value);
	return isRating(value);
}

function collectPreferences(formData) {
	return Object.fromEntries(FIELDS.map((field) => {
		const raw = formData[field.key];
		const value = field.choices ? raw : Number(raw);
		return [field.key, isValidPreference(field, value) ? value : null];
	}));
}

function stringifyPreferences(preferences) {
	return JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, preferences }, null, 2);
}

function readPreference(preferences, { key, legacyKey }) {
	if (legacyKey && preferences && !Object.hasOwn(preferences, key)) return preferences[legacyKey];
	return preferences?.[key];
}

function parsePreferences(text) {
	const data = JSON.parse(text);
	if (data?.format !== EXPORT_FORMAT || ![1, 2, EXPORT_VERSION].includes(data.version)) {
		throw new Error('Invalid player preferences export.');
	}

	const { version } = data;
	const values = version === 1 ? data.ratings : data.preferences;
	const preferences = {};
	for (const field of FIELDS) {
		if (version === 1 && !ORIGINAL_FIELDS.has(field.key)) continue;
		if ((field.since ?? 1) > version) continue;
		const sourceKey = version === 2 ? field.legacyKey ?? field.key : field.key;
		const value = values?.[sourceKey];
		if (!isValidPreference(field, value)) throw new Error('Invalid player preferences export.');
		preferences[field.key] = value;
	}
	return preferences;
}

function summarizeQuestion(field, players) {
	const options = getAnswerOptions(field);
	const answers = [];
	const counts = new Map();
	const ratings = [];

	for (const { name, preferences } of players) {
		const value = readPreference(preferences, field);
		if (value == null || !isValidPreference(field, value)) continue;

		answers.push({ name, answer: options[value] });
		counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
		if (field.scale) ratings.push(value);
	}

	const breakdown = Object.entries(options)
		.filter(([value]) => counts.has(value))
		.map(([value, label]) => ({ label, count: counts.get(value) }));
	ratings.sort((a, b) => a - b);
	const middle = (ratings.length - 1) / 2;
	const median = ratings.length ? (ratings[Math.floor(middle)] + ratings[Math.ceil(middle)]) / 2 : null;
	const mean = ratings.length ? ratings.reduce((sum, value) => sum + value, 0) / ratings.length : null;
	return {
		...field,
		answers,
		count: answers.length,
		breakdown,
		average: mean?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? null,
		averageMeaning: Number.isInteger(mean) ? field.scale[mean - 1] : null,
		median: median?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? null,
		medianMeaning: Number.isInteger(median) ? field.scale[median - 1] : null,
		scaleGuide: field.scale ? `${options[1]} · ${options[5]}` : null,
	};
}

async function getPlayerResponses() {
	const Setting = foundry.documents.Setting;
	const key = `${MODULE_ID}.${SETTING}`;
	const records = await Setting.database.get(Setting, {
		action: 'get',
		documentName: Setting.documentName,
		query: { key },
	});
	const players = [];
	for (const record of records) {
		const { user: userId, value } = record.toObject();
		const user = game.users.get(userId);
		if (!user || user.isGM) continue;

		let preferences;
		try {
			preferences = typeof value === 'string' ? JSON.parse(value) : value;
		} catch {
			continue;
		}
		players.push({ name: user.name, preferences });
	}
	return players.sort((a, b) => a.name.localeCompare(b.name));
}

class PlayerPreferencesOverview extends foundry.appv1.api.Application {
	static get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: OVERVIEW,
			title: 'Player Preferences Overview',
			template: `modules/${MODULE_ID}/templates/player-preferences-overview.hbs`,
			width: 680,
			height: 'auto',
			top: 75,
			tabs: [{ ...TAB_CONFIG }],
		});
	}

	async getData() {
		if (!game.user.isGM) return { tabs: [] };
		try {
			const players = await getPlayerResponses();
			return {
				tabs: TABS.map((tab) => ({
					...tab,
					fields: tab.fields.map((field) => summarizeQuestion(field, players)),
				})),
			};
		} catch (error) {
			console.error('PF2 Director | Failed to load player preferences.', error);
			return { loadFailed: true };
		}
	}
}

class PlayerPreferences extends FormApplication {
	static get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: TOOL,
			title: 'Player Preferences',
			template: `modules/${MODULE_ID}/templates/player-preferences.hbs`,
			width: 480,
			height: 'auto',
			closeOnSubmit: true,
			tabs: [{ ...TAB_CONFIG }],
		});
	}

	getData() {
		const preferences = getSetting(SETTING);
		return {
			tabs: TABS.map((tab) => ({
				...tab,
				fields: tab.fields.map((field) => ({
					...field,
					options: getAnswerOptions(field),
					blank: field.choices ? 'No answer' : 'Unrated',
					value: readPreference(preferences, field) ?? '',
				})),
			})),
		};
	}

	activateListeners(html) {
		super.activateListeners(html);
		const fileInput = this.form.querySelector('[data-preferences-file]');
		html.find('[data-action="export-preferences"]').on('click', () => {
			const preferences = collectPreferences(Object.fromEntries(new FormData(this.form)));
			const json = stringifyPreferences(preferences);
			saveDataToFile(json, 'application/json', 'pf2-director-player-preferences.json');
		});
		html.find('[data-action="import-preferences"]').on('click', () => fileInput.click());
		fileInput.addEventListener('change', async () => {
			const [file] = fileInput.files;
			fileInput.value = '';
			if (!file) return;

			const form = fileInput.form;
			let preferences;
			try {
				preferences = parsePreferences(await file.text());
			} catch {
				ui.notifications.error('Choose a valid PF2 Director player preferences JSON export.');
				return;
			}
			if (!form?.isConnected) return;
			for (const [key, value] of Object.entries(preferences)) form.elements.namedItem(key).value = value ?? '';
			ui.notifications.info('Preferences loaded. Review your answers and click Save Preferences to apply them.');
		});
	}

	async _updateObject(_event, formData) {
		await setSetting(SETTING, collectPreferences(formData));
		ui.notifications.info('Player preferences saved.');
	}
}

let preferencesApp;
let preferencesOverview;
for (const hook of ['createSetting', 'updateSetting', 'deleteSetting']) {
	Hooks.on(hook, (setting) => {
		if (game.user.isGM && preferencesOverview?.rendered && setting.key === `${MODULE_ID}.${SETTING}`) {
			preferencesOverview.render();
		}
	});
}

Hooks.on('getSceneControlButtons', (controls) => {
	if (!getSetting(ENABLED_SETTING)) return;
	const tools = controls.tokens?.tools;
	if (!tools) return;
	tools[TOOL] = {
		name: TOOL,
		title: 'Player Preferences',
		icon: 'fa-solid fa-sliders',
		order: Math.max(0, ...Object.values(tools).map((tool) => tool.order ?? 0)) + 1,
		button: true,
		onChange: () => {
			if (game.user.isGM) {
				preferencesOverview ??= new PlayerPreferencesOverview();
				if (preferencesOverview.rendered) preferencesOverview.bringToTop();
				preferencesOverview.render(true);
				return;
			}
			preferencesApp ??= new PlayerPreferences();
			if (preferencesApp.rendered) preferencesApp.bringToTop();
			else preferencesApp.render(true);
		},
	};
});
