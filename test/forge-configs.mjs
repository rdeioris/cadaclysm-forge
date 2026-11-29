// Configurations (forge-commands.js's `config` command, and `params` while one is active): the
// kernel's own configurations -- a name and parameter overrides, the document's `configurations`
// list and its active `configuration` -- added, renamed, deleted, switched and reset in one
// commit each; a parameter's value typed while one is active is that configuration's override;
// every read of the parameters is the configured one.
//
// Run: node test/forge-configs.mjs   (after npm run setup)
import assert from "node:assert";
import { loadWasm } from "./package.mjs";
import { Model, UNITS, openDocument } from "../forge-model.js";
import { command, commandOps, readItem, Draft, configsOf } from "../forge-commands.js";
import { docPicks } from "../forge-picks.js";

const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";

function fresh(text = undefined) {
    const doc = text === undefined ? wasm[K + "document_new"](UNITS) : openDocument(wasm, text);
    const model = new Model(wasm, doc);
    const run = (cmd) => {
        wasm[K + "document_evaluate"](doc, false);
        return command(wasm, model, doc, cmd);
    };
    const raw = (op) => model.refresh(wasm[K + "document_apply"](doc, JSON.stringify(op), undefined), op);
    const node = (id) => JSON.parse(wasm[K + "document_nodes"](doc, null)).find((n) => n.id === id);
    const item = (n) => readItem(new Draft(model), n);
    const revision = () => wasm[K + "document_revision"](doc);
    const base = () => JSON.parse(wasm[K + "document_params"](doc));
    const configured = () => JSON.parse(wasm[K + "document_configuration"](doc));
    const configs = () => JSON.parse(wasm[K + "document_configurations"](doc));
    const undo = () => model.refresh(wasm[K + "document_undo"](doc));
    const redo = () => model.refresh(wasm[K + "document_redo"](doc));
    const refusal = (cmd) => {
        try {
            commandOps(model, cmd, { kernel: wasm, picks: docPicks(wasm, doc, model) });
        } catch (e) {
            return e.message;
        }
        return undefined;
    };
    return { doc, model, run, raw, node, item, revision, base, configured, configs, undo, redo, refusal, free: () => wasm[K + "document_free"](doc) };
}
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
function width(t, id) {
    wasm[K + "document_evaluate"](t.doc, false);
    const s = wasm[K + "document_result_solid"](t.doc, id);
    try {
        const b = Array.from(wasm[K + "bounds64"](s, 0.01));
        return b[3] - b[0];
    } finally {
        wasm[K + "solid_free"]?.(s);
    }
}

// add / params while active / switch / reset / rename / delete: each one commit, one undo.
{
    const t = fresh();
    t.run({ op: "params", set: { w: 30, h: 10 } });
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [30, 10, 10] });
    t.run({ op: "set", id: 1, exprs: { "dims.0": "=w" } });
    assert.ok(close(width(t, "i1"), 30));
    assert.deepStrictEqual(configsOf(wasm, t.doc), { list: [], active: null });

    // add from the document as written: no overrides, and it becomes the active one
    let rev = t.revision();
    const { op: added } = t.run({ op: "config", action: "add", name: "Long" });
    assert.strictEqual(t.revision(), rev + 1, "one commit");
    assert.deepStrictEqual(added.ops, [{ op: "configurations", configurations: [{ name: "Long", params: {} }] }, { op: "configuration", name: "Long" }]);
    assert.strictEqual(added.message, "forge: config");
    assert.deepStrictEqual(configsOf(wasm, t.doc), { list: [{ name: "Long", params: {} }], active: "Long" });

    // a value typed while it is active: its override; the base stays
    t.run({ op: "params", set: { w: 45 }, values: [{ id: 1, key: "dims.0", value: 45 }] });
    assert.deepStrictEqual(t.base(), { h: 10, w: 30 });
    assert.deepStrictEqual(t.configs(), [{ name: "Long", params: { w: 45 } }]);
    assert.deepStrictEqual(t.configured().params, { h: 10, w: 45 });
    assert.deepStrictEqual([t.item(1).dims[0], t.node("i1").x], [45, "=w"]);
    assert.ok(close(width(t, "i1"), 45));
    // the Draft reads the configured parameters
    assert.deepStrictEqual(new Draft(t.model, { kernel: wasm }).params(), { h: 10, w: 45 });
    // a new parameter goes into the base
    t.run({ op: "params", set: { d: 3 } });
    assert.deepStrictEqual([t.base().d, t.configs()[0].params], [3, { w: 45 }]);
    // an expression typed is the override too
    t.run({ op: "params", set: { h: "=w / 3" } });
    assert.deepStrictEqual([t.base().h, t.configs()[0].params], [10, { h: "=w / 3", w: 45 }]);
    t.undo();
    t.undo();
    assert.deepStrictEqual([t.base(), t.configs()[0].params], [{ h: 10, w: 30 }, { w: 45 }]);

    // switch to the document as written: the page's rows move the fields back; one undo
    rev = t.revision();
    t.run({ op: "config", action: "switch", name: null, values: [{ id: 1, key: "dims.0", value: 30 }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([configsOf(wasm, t.doc).active, t.item(1).dims[0]], [null, 30]);
    assert.ok(close(width(t, "i1"), 30));
    // a value typed with none active is the base's, as ever
    t.run({ op: "params", set: { h: 12 } });
    assert.deepStrictEqual([t.base().h, t.configs()[0].params], [12, { w: 45 }]);
    t.undo();
    t.undo();
    assert.deepStrictEqual([configsOf(wasm, t.doc).active, t.item(1).dims[0]], ["Long", 45]);
    assert.ok(close(width(t, "i1"), 45));

    // add while one is active: its overrides copied, the new one active
    t.run({ op: "config", action: "add", name: "Long 2" });
    assert.deepStrictEqual(configsOf(wasm, t.doc), { list: [{ name: "Long", params: { w: 45 } }, { name: "Long 2", params: { w: 45 } }], active: "Long 2" });
    t.undo();

    // reset: the override dropped, the field back at the base value
    t.run({ op: "config", action: "reset", param: "w", values: [{ id: 1, key: "dims.0", value: 30 }] });
    assert.deepStrictEqual([t.configs(), t.item(1).dims[0]], [[{ name: "Long", params: {} }], 30]);
    assert.ok(close(width(t, "i1"), 30));
    t.undo();
    assert.deepStrictEqual(t.configs(), [{ name: "Long", params: { w: 45 } }]);

    // rename the active one: the list and the active name follow, one commit
    rev = t.revision();
    t.run({ op: "config", action: "rename", name: "Long", to: "Extra long" });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual(configsOf(wasm, t.doc), { list: [{ name: "Extra long", params: { w: 45 } }], active: "Extra long" });
    // undo and redo take it back and forth (each op names a configuration there is)
    t.undo();
    assert.deepStrictEqual(configsOf(wasm, t.doc), { list: [{ name: "Long", params: { w: 45 } }], active: "Long" });
    t.redo();
    assert.deepStrictEqual(configsOf(wasm, t.doc).active, "Extra long");

    // a parameter renamed while it is active: the override renamed with it (the kernel's
    // param_rename), the field's expression too
    t.run({ op: "params", rename: { from: "w", to: "width" } });
    assert.deepStrictEqual([t.base(), t.configs()[0].params, t.item(1).exprs], [{ h: 10, width: 30 }, { width: 45 }, { "dims.0": "=width" }]);
    t.undo();

    // a parameter an override names, deleted: the overrides go with it (no user left)
    t.run({ op: "set", id: 1, exprs: { "dims.0": null } });
    t.run({ op: "params", set: { w: null } });
    assert.deepStrictEqual([t.base(), t.configs()[0].params], [{ h: 10 }, {}]);
    t.undo();
    t.undo();

    // delete the active one: the document as written again, the rows moving the fields
    t.run({ op: "config", action: "delete", name: "Extra long", values: [{ id: 1, key: "dims.0", value: 30 }] });
    assert.deepStrictEqual([configsOf(wasm, t.doc), t.item(1).dims[0]], [{ list: [], active: null }, 30]);
    assert.ok(close(width(t, "i1"), 30));
    t.undo();
    assert.deepStrictEqual(configsOf(wasm, t.doc).active, "Extra long");

    // refusals, in the forge's words
    assert.strictEqual(t.refusal({ op: "config", action: "add", name: "Extra long" }), "config: there is a configuration called Extra long");
    assert.strictEqual(t.refusal({ op: "config", action: "add", name: "  " }), "config: a configuration needs a name");
    assert.strictEqual(t.refusal({ op: "config", action: "rename", name: "Extra long", to: "" }), "config: a configuration needs a name");
    assert.strictEqual(t.refusal({ op: "config", action: "rename", name: "Nope", to: "X" }), "config: no configuration Nope");
    assert.strictEqual(t.refusal({ op: "config", action: "switch", name: "Nope" }), "config: no configuration Nope");
    assert.strictEqual(t.refusal({ op: "config", action: "delete", name: "Nope" }), "config: no configuration Nope");
    assert.strictEqual(t.refusal({ op: "config", action: "reset", param: "h" }), "config: Extra long does not change h");
    assert.strictEqual(t.refusal({ op: "config", action: "spin" }), "config: no action `spin`");
    t.run({ op: "config", action: "switch", name: null, values: [{ id: 1, key: "dims.0", value: 30 }] });
    assert.strictEqual(t.refusal({ op: "config", action: "reset", param: "w" }), "config: no configuration is active");

    // saved and opened again: the kernel's own form, on the configuration it was saved in
    t.run({ op: "config", action: "switch", name: "Extra long", values: [{ id: 1, key: "dims.0", value: 45 }] });
    const text = wasm[K + "document_save"](t.doc);
    const saved = JSON.parse(text);
    assert.deepStrictEqual([saved.configurations, saved.configuration], [[{ name: "Extra long", params: { w: 45 } }], "Extra long"]);
    const u = fresh(text);
    assert.deepStrictEqual([configsOf(wasm, u.doc).active, u.item(1).dims[0]], ["Extra long", 45]);
    assert.ok(close(width(u, "i1"), 45));
    u.free();
    t.free();
}

// What the forge does not edit -- another reader's suppressed and hidden maps and carried keys
// (label, material) -- is kept through every action.
{
    const t = fresh();
    t.run({ op: "params", set: { w: 30 } });
    const other = { name: "Shop", params: { w: 20 }, suppressed: { i9: true }, hidden: { i8: false }, label: "for the shop", material: "steel" };
    t.raw({ op: "configurations", configurations: [other] });
    t.run({ op: "config", action: "switch", name: "Shop" });
    t.run({ op: "params", set: { w: 25 } });
    t.run({ op: "config", action: "rename", name: "Shop", to: "Workshop" });
    t.run({ op: "config", action: "add", name: "Copy" });
    assert.deepStrictEqual(t.configs(), [
        { ...other, name: "Workshop", params: { w: 25 } },
        { name: "Copy", params: { w: 25 }, suppressed: { i9: true }, hidden: { i8: false } },
    ]);
    t.free();
}

// A live polygon's sides follow a switch as they follow a parameter (`followSides`): the
// command moves them, the page sends no row for them.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 5 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 } });
    t.run({ op: "set", id: 2, exprs: { sides: "=n" } });
    assert.strictEqual(t.item(2).shape.sides, 5);
    t.run({ op: "config", action: "add", name: "Eight" });
    t.run({ op: "params", set: { n: 8 } });
    assert.deepStrictEqual([t.item(2).shape.sides, t.base().n], [8, 5]);
    t.run({ op: "config", action: "switch", name: null });
    assert.strictEqual(t.item(2).shape.sides, 5);
    t.run({ op: "config", action: "switch", name: "Eight" });
    assert.strictEqual(t.item(2).shape.sides, 8);
    t.run({ op: "config", action: "reset", param: "n" });
    assert.strictEqual(t.item(2).shape.sides, 5);
    t.undo();
    t.run({ op: "config", action: "delete", name: "Eight" });
    assert.strictEqual(t.item(2).shape.sides, 5);
    t.free();
}

console.log("forge-configs: ok");
