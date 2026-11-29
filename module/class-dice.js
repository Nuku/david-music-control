import { classDice } from "./dice/classes/catalog.js";

const moduleId = "pf2-david-music-control";
const groups = { pf2e: "Pathfinder 2e Classes", sf2e: "Starfinder 2e Classes" };
const diceTypes = ["d2", "d4", "d6", "d8", "d10", "d12", "d20", "d100"];

Hooks.once("diceSoNiceReady", (dice3d) => {
    for (const [edition, classes] of Object.entries(classDice)) {
        const group = groups[edition];
        for (const { slug, name, base, accent } of classes) {
            const id = `${moduleId}-${edition}-${slug}`;
            dice3d.addColorset({
                name: id,
                description: name,
                foreground: accent,
                background: base,
                outline: base,
                texture: "none",
                material: "plastic",
                visibility: "hidden",
            });
            dice3d.addSystem({ id, name, group }, "default");
            for (const type of diceTypes) {
                dice3d.addDicePreset({
                    type,
                    system: id,
                    colorset: id,
                    labels: "",
                    modelFile: `modules/${moduleId}/module/dice/classes/${edition}/${slug}/${type}.glb`,
                });
            }
        }
    }
});
