import { MODULE_ID } from './settings.js';

const textureCache = new Map();
const tokenTextureStates = new WeakMap();
let cachedEnabled = false;
let cachedImageSrc = '';

function syncDetectedTokenSettings() {
	try {
		cachedEnabled = Boolean(game.settings.get(MODULE_ID, 'useDetectedTokenImage'));
		cachedImageSrc = String(game.settings.get(MODULE_ID, 'detectedTokenImage') ?? '').trim();
	} catch (_error) {
		cachedEnabled = false;
		cachedImageSrc = '';
	}
}

function getReplacementImage(token) {
	if (!cachedEnabled || !cachedImageSrc) return '';
	return token.detectionFilter?.constructor?.name === 'OutlineOverlayFilter' ? cachedImageSrc : '';
}

function loadTexture(src) {
	if (!textureCache.has(src)) {
		textureCache.set(src, globalThis.loadTexture(src).catch((error) => {
			textureCache.delete(src);
			console.warn(`PF2 Director | Could not load detected token image: ${src}`, error);
			return null;
		}));
	}
	return textureCache.get(src);
}

function refreshTokenScale(token, scaleX, scaleY) {
	const texture = token.document.texture;
	const originalScaleX = texture.scaleX;
	const originalScaleY = texture.scaleY;
	try {
		texture.scaleX = scaleX;
		texture.scaleY = scaleY;
		token._refreshMeshSizeAndScale?.();
	} finally {
		texture.scaleX = originalScaleX;
		texture.scaleY = originalScaleY;
	}
}

function refreshTokenTexture(token) {
	const mesh = token?.mesh;
	if (!mesh) return;

	const replacement = getReplacementImage(token);
	let state = tokenTextureStates.get(token);
	if (!replacement && !state) return;

	if (!state || state.mesh !== mesh) {
		state = { mesh, originalTexture: mesh.texture, appliedTexture: null, requestedSrc: null };
		tokenTextureStates.set(token, state);
	} else if (state.appliedTexture && mesh.texture !== state.appliedTexture) {
		// Foundry refreshed the token's own art while our replacement was active.
		state.originalTexture = mesh.texture;
		state.appliedTexture = null;
		state.requestedSrc = null;
	}

	if (!replacement) {
		// Invalidate any pending load and restore the per-token texture when this
		// viewer can see the token normally again.
		state.requestedSrc = null;
		if (state.appliedTexture && mesh.texture === state.appliedTexture) {
			mesh.texture = state.originalTexture;
			refreshTokenScale(token, token.document.texture.scaleX, token.document.texture.scaleY);
		}
		state.appliedTexture = null;
		return;
	}

	if (state.requestedSrc === replacement) return;
	state.requestedSrc = replacement;
	loadTexture(replacement).then((texture) => {
		if (!texture || tokenTextureStates.get(token) !== state || state.mesh !== token.mesh || state.requestedSrc !== replacement) return;

		if (getReplacementImage(token) !== replacement) return;

		if (mesh.texture !== state.appliedTexture) state.originalTexture = mesh.texture;
		mesh.texture = texture;
		state.appliedTexture = texture;
		refreshTokenScale(token, 1.0, 1.0);
	});
}

function refreshAllDetectedTokenImages() {
	for (const token of canvas?.tokens?.placeables ?? []) refreshTokenTexture(token);
}

Hooks.once('ready', () => {
	syncDetectedTokenSettings();
	refreshAllDetectedTokenImages();
});

Hooks.on('canvasReady', refreshAllDetectedTokenImages);
Hooks.on('sightRefresh', refreshAllDetectedTokenImages);
Hooks.on('refreshToken', refreshTokenTexture);
Hooks.on('updateSetting', (setting) => {
	if (setting?.key !== `${MODULE_ID}.useDetectedTokenImage` && setting?.key !== `${MODULE_ID}.detectedTokenImage`) return;
	syncDetectedTokenSettings();
	refreshAllDetectedTokenImages();
});
