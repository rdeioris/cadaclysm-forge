// The sketch checks (sketch-checks.mjs) over private models: the documents in the folder the
// variable FORGE_PRIVATE_MODELS names (a local path outside every repository). Each is
// censused, then, upgraded, each number parameter is moved ×0.9 and ×1.1 in one jump against
// ten steps (`sameBranch`). Only counts are printed: files, sketches, parameters, refusals,
// failures -- never a path, a name or a figure of a model. Without the variable it skips.
//
// Run: FORGE_PRIVATE_MODELS=<folder> node test/private-models.mjs   (after npm run setup)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWasm } from "./package.mjs";
import { Model } from "../forge-model.js";
import { command, sketchesToUpgrade } from "../forge-commands.js";
import { census, sameBranch, sketchesWithRecords } from "./sketch-checks.mjs";

const folder = process.env.FORGE_PRIVATE_MODELS;
if (!folder || !existsSync(folder)) {
    console.log("skip - private models: FORGE_PRIVATE_MODELS not set");
    process.exit(0);
}
const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";
let files = 0, sketches = 0, parameters = 0, refused = 0, failures = 0;
for (const f of readdirSync(folder).filter((x) => x.endsWith(".json")).sort()) {
    const text = readFileSync(join(folder, f), "utf8").replace(/\r\n/g, "\n");
    if (!text.includes("\"cadaclysm-blacksmith\"")) continue;
    files++;
    const got = census(wasm, text);
    sketches += got.sketches;
    failures += got.failures.length;
    // upgraded, each number parameter one jump ×0.9 and ×1.1 against ten steps
    let doc;
    try {
        doc = wasm[K + "document_load"](text);
    } catch {
        failures++;
        continue;
    }
    try {
        const model = new Model(wasm, doc);
        if (sketchesToUpgrade(model).length) {
            wasm[K + "document_evaluate"](doc, false);
            command(wasm, model, doc, { op: "upgrade_sketches" });
        }
        if (!sketchesWithRecords(model).length) continue;
        const params = JSON.parse(wasm[K + "document_params"](doc));
        for (const [name, value] of Object.entries(params)) {
            if (typeof value !== "number") continue;
            parameters++;
            for (const by of [0.9, 1.1]) {
                // a change the sketches cannot take is refused: counted apart
                const probe = wasm[K + "document_load"](wasm[K + "document_save"](doc));
                let takes = true;
                try {
                    wasm[K + "document_evaluate"](probe, false);
                    command(wasm, new Model(wasm, probe), probe, { op: "params", set: { [name]: value * by } });
                } catch {
                    takes = false;
                } finally {
                    wasm[K + "document_free"](probe);
                }
                if (!takes) { refused++; continue; }
                const { failures: f2, jump } = sameBranch(wasm, doc, { [name]: value * by }, 10);
                jump.free();
                failures += f2.length;
            }
        }
    } catch {
        failures++;
    } finally {
        wasm[K + "document_free"](doc);
    }
}
console.log(`private models: ${files} files, ${sketches} sketches, ${parameters} parameters, ${refused} refused, ${failures} failures`);
if (failures) process.exit(1);
