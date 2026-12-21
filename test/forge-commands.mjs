// The page's sketch and curve commands as document batches (forge-commands.js) over the
// kernel's public exports: what each writes in the node layout (forge-model.js's header),
// the counters through the `forge` meta, the sketch fillet and trim through the kernel's
// profile calls (checked against the 0.14 layer's own answers, recorded in
// test/fixtures/layer-0.14-answers.json), the readers of what a
// command removes, and the stand-in for a node the kernel refuses.
//
// Run: node test/forge-commands.mjs   (after npm run setup)
import assert from "node:assert";
import { loadWasm } from "./package.mjs";
import { Model, UNITS, openDocument } from "../forge-model.js";
import { command, commandOps, readItem, Draft, sketchFillet, trimmedCurves, kernelTakes, pageItems, touchesPlane, inverseOfPlaced, sketchesToUpgrade, copiesToUpgrade } from "../forge-commands.js";
import { buildModel, freeModel, solveModel, writeBack, addConstraint, removeConstraint, dragModel, setValue } from "../forge-constraints.js";
import { isBody } from "../forge-model.js";
import { docPicks } from "../forge-picks.js";
import { readFileSync, readdirSync } from "node:fs";
import { sameBranch, census } from "./sketch-checks.mjs";
import { renameIn, evalAll, readsGeometry } from "../forge-exprs.js";

const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";
// A kernel whose curve split takes `along` (0.15.1 on): a trim runs along its curve's frame,
// no direction copied; before it, the direction as numbers, kept by the copies.
const ALONG = kernelTakes(wasm, "sheet.split_by_curve", "along");
// What the 0.14 layer answered for the same commands, recorded before it went.
const answers = JSON.parse(readFileSync(new URL("./fixtures/layer-0.14-answers.json", import.meta.url), "utf8")).commands;
/// Degrees -> radians: the 0.14 layer's answers hold its page angles in degrees.
const D = Math.PI / 180;
/// An item's page fields as the 0.14 layer answered them, its angles (a revolution's or a
/// polygon's `angle`, `tilt`, `taper`, a place's `turn`) in radians as the page holds them now.
function pageRadians(fields) {
    const f = structuredClone(fields);
    for (const k of ["angle", "tilt", "taper"]) if (typeof f[k] === "number") f[k] *= D;
    if (Array.isArray(f.place?.turn)) f.place.turn = f.place.turn.map((v) => v * D);
    return f;
}

// A new document, or the one file `text` opens.
function fresh(text = undefined) {
    const doc = text === undefined ? wasm[K + "document_new"](UNITS) : openDocument(wasm, text);
    const model = new Model(wasm, doc);
    const run = (cmd) => {
        wasm[K + "document_evaluate"](doc, false);
        return command(wasm, model, doc, cmd);
    };
    const raw = (op) => model.refresh(wasm[K + "document_apply"](doc, JSON.stringify(op), undefined), op);
    const nodes = () => JSON.parse(wasm[K + "document_nodes"](doc, null));
    const node = (id) => nodes().find((n) => n.id === id);
    const meta = () => JSON.parse(wasm[K + "document_meta"](doc, "forge") ?? "null");
    const item = (n) => readItem(new Draft(model), n);
    const revision = () => wasm[K + "document_revision"](doc);
    const statusOf = (id) => JSON.parse(wasm[K + "document_evaluate"](doc, false)).find((s) => s.id === id);
    return { doc, model, run, raw, nodes, node, meta, item, revision, statusOf, free: () => wasm[K + "document_free"](doc) };
}

// A body's solid: its kind, counts, volume, area and bounds.
function solidOf(doc, id) {
    const kind = wasm[K + "document_result_kind"](doc, id);
    if (kind !== "solid" && kind !== "sheet") return { kind };
    const s = wasm[K + "document_result_solid"](doc, id);
    try {
        const m = wasm[K + "mass_properties"](s, 1e-9);
        return { kind, faces: wasm[K + "face_count"](s), edges: wasm[K + "edge_count"](s), volume: m[0] ? m[6] : 0, area: m[4], bounds: Array.from(wasm[K + "bounds64"](s, 0.01)) };
    } finally {
        wasm[K + "solid_free"](s);
    }
}

// The same, the document evaluated first.
const solidNow = (t, id) => {
    wasm[K + "document_evaluate"](t.doc, false);
    return solidOf(t.doc, id);
};

const close = (a, b, tol = 1e-5) => {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => close(x, b[i], tol));
    if (a && b && typeof a === "object" && typeof b === "object") {
        const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
        return ka.length === kb.length && ka.every((k, i) => k === kb[i] && close(a[k], b[k], tol));
    }
    return a === b;
};

// add: the curve's head node, its name off the counters, the meta op in the same batch, the
// model kept by the changed set; the `{ changed, op }` the scene and the worker take.
{
    const t = fresh();
    const { changed, op } = t.run({ op: "add", id: 1, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    assert.deepStrictEqual(changed.added, ["i1"]);
    assert.deepStrictEqual(changed.meta, ["forge"]);
    assert.strictEqual(op.op, "batch");
    assert.strictEqual(op.message, "forge: add");
    assert.deepStrictEqual(op.ops.map((o) => o.op), ["add", "meta"]);
    assert.deepStrictEqual(t.node("i1"), { id: "i1", kind: "curve.line", name: "Line 1", meta: { forge: { kind: "line" } }, x0: 0, y0: 0, x1: 10, y1: 0, frame: "xy" });
    assert.deepStrictEqual(t.meta(), { counters: { line: 1 }, nextId: 2 });
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    assert.deepStrictEqual(t.model.items().map((i) => [i.id, i.kind, i.name]), [[1, "line", "Line 1"]]);
    assert.deepStrictEqual(t.item(1), { id: 1, name: "Line 1", kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 10, y1: 0 }, hidden: false });
    // A second line: the counter moves on; a set moves nothing, so no meta op.
    t.run({ op: "add", id: 2, kind: "line", plane: "front", shape: { x0: 0, y0: 0, x1: 0, y1: 5 } });
    assert.strictEqual(t.node("i2").name, "Line 2");
    assert.strictEqual(t.node("i2").frame, "xz");
    const set = t.run({ op: "set", id: 1, name: "a", cache: 3, dirty: true });
    assert.deepStrictEqual(set.op.ops, [{ op: "set", id: "i1", fields: { name: "a" } }]);
    // commandOps alone applies nothing.
    const rev = t.revision();
    const { ops, meta } = commandOps(t.model, { op: "add", id: 9, kind: "circle", plane: "top", shape: { cx: 0, cy: 0, r: 1 } });
    assert.strictEqual(t.revision(), rev);
    assert.deepStrictEqual(ops.map((o) => o.op), ["add"]);
    assert.deepStrictEqual(meta, { counters: { line: 2, circle: 1 }, nextId: 10 });
    // Undo takes the command and its counters back together.
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.deepStrictEqual(t.meta(), { counters: { line: 1 }, nextId: 2 });
    t.free();
}

// A sketch and what is on it; edits; a kind change replaces the node in its place.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5, constraints: [{ kind: "fixed" }] });
    assert.deepStrictEqual(t.node("i1_frame"), { id: "i1_frame", kind: "frame.offset", base: "xy", offset: 5 });
    assert.deepStrictEqual(t.node("i1"), { id: "i1", kind: "sketch", name: "Sketch 1", meta: { forge: { kind: "sketch", mode: "offset", hinge: null, path: null, face: null, mid: null, points: null } }, frame: "i1_frame", forge_constraints: [{ kind: "fixed" }] });
    const sk = t.item(1);
    assert.strictEqual(sk.base, "top");
    assert.strictEqual(sk.offset, 5);
    assert.deepStrictEqual(sk.constraints, [{ kind: "fixed" }]);
    t.run({ op: "add", id: 2, kind: "rect", plane: 1, shape: { x0: -10, y0: -10, x1: 10, y1: 10 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 4, y1: 4 } });
    assert.strictEqual(t.node("i2").frame, "i1");
    assert.strictEqual(t.item(2).plane, 1);
    // An offset edit is the frame node's; a look is the page's.
    t.run({ op: "set", id: 1, offset: 8, look: { colour: "#ff0000" } });
    assert.strictEqual(t.node("i1_frame").offset, 8);
    assert.deepStrictEqual(t.node("i1").meta.forge.look, { colour: "#ff0000" });
    // A shape edited, hidden through `edit` (runtime keys dropped at any depth).
    t.run({ op: "edit", items: [{ id: 3, hidden: true, dirty: true, shape: { x0: 1, y0: 1, x1: 4, y1: 4, sig: 7 } }] });
    assert.strictEqual(t.node("i3").hidden, true);
    assert.deepStrictEqual([t.node("i3").x0, t.node("i3").y0], [1, 1]);
    assert.strictEqual(t.node("i3").meta.forge.shape, undefined);
    // The line made a polyline: the same id at the same place, a curve.polyline.
    const at = t.nodes().findIndex((n) => n.id === "i3");
    t.run({ op: "set", id: 3, kind: "polyline", shape: { points: [[0, 0], [4, 4], [8, 0]], closed: false } });
    assert.strictEqual(t.nodes().findIndex((n) => n.id === "i3"), at);
    assert.strictEqual(t.node("i3").kind, "curve.polyline");
    assert.strictEqual(t.item(3).kind, "polyline");
    // The other sketch modes: a tilted plane on a hinge curve, one along a path.
    t.run({ op: "add", id: 7, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 4, y1: 0 } });
    t.run({ op: "sketch", id: 4, mode: "angle", hinge: 7, tilt: 30 * D, path: null, face: null, mid: null, points: null });
    assert.deepStrictEqual(t.node("i4_frame"), { id: "i4_frame", kind: "frame.tilted", hinge: "i7", tilt: 30 * D });
    t.run({ op: "sketch", id: 5, mode: "path", path: 3 });
    assert.deepStrictEqual(t.node("i5_frame"), { id: "i5_frame", kind: "frame.on_path", path: "i3" });
    assert.strictEqual(t.statusOf("i4_frame").state, "ok", JSON.stringify(t.statusOf("i4_frame")));
    // The constraints a structural command prunes, and the curves its red records moved.
    t.run({ op: "set", id: 2, hidden: false, sketchConstraints: [{ sketch: 1, constraints: [] }], sketchEdits: [{ id: 2, shape: { x0: -5, y0: -5, x1: 5, y1: 5 } }] });
    assert.deepStrictEqual(t.node("i1").forge_constraints, []);
    assert.strictEqual(t.node("i2").x1, 5);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// The sketch fillet through the kernel: one curve rounded into a polycurve, as the 0.14
// layer rounded it (its own f32 Béziers: the digits move in the sixth place).
for (const [k, c] of [
    { kind: "rect", shape: { x0: 0, y0: 0, x1: 20, y1: 10 } },
    { kind: "polygon", shape: { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 } },
    { kind: "polyline", shape: { points: [[0, 0], [10, 0], [10, 10], [20, 10]], closed: false } },
    { kind: "polyline", shape: { points: [[0, 0], [10, 0], [10, 10]], closed: true } },
    { kind: "polycurve", shape: { pieces: [{ kind: "line", shape: { x0: 0, y0: 0, x1: 10, y1: 0 } }, { kind: "arc", shape: { x0: 10, y0: 0, xm: 12, ym: 5, x1: 10, y1: 10 } }, { kind: "line", shape: { x0: 10, y0: 10, x1: 0, y1: 10 } }], closed: false } },
].entries()) {
    const t = fresh();
    t.run({ op: "add", id: 1, kind: c.kind, plane: "top", shape: c.shape });
    t.run({ op: "round", ids: [1], radius: 2 });
    const now = t.item(1);
    const was = answers.fillets[k];
    assert.strictEqual(now.kind, "polycurve", c.kind);
    assert.strictEqual(t.node("i1").kind, "curve.polycurve");
    assert.strictEqual(now.shape.pieces.length, was.pieces.length, `${c.kind}: pieces`);
    assert.ok(close(now.shape, was), `${c.kind}: ${JSON.stringify(now.shape)} != ${JSON.stringify(was)}`);
    assert.strictEqual(t.statusOf("i1").state, "ok");
    t.free();
}

// Two lines: each cut back to its tangent point, the arc a new curve right after the
// second, every profile loop through the corner taking it; a radius that does not fit is
// refused in the kernel's words, the document untouched.
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 2, kind: "line", plane: "top", shape: { x0: 10, y0: 0, x1: 10, y1: 10 } });
    t.run({ op: "add", id: 4, kind: "line", plane: "top", shape: { x0: 10, y0: 10, x1: 0, y1: 0 } });
    // A profile over the three, as a body's would be (its layout is the made bodies' group's).
    t.raw({ op: "add", node: { id: "i9_src", kind: "profile.from_curves", curves: ["i1", "i2", "i4"], per_loop: [3] } });
    const rev = t.revision();
    assert.throws(() => t.run({ op: "round", ids: [1, 2], radius: 30, arc: 3 }), /the radius does not fit/);
    assert.strictEqual(t.revision(), rev);
    t.run({ op: "round", ids: [1, 2], radius: 3, arc: 3 });
    const was = answers.twoLines;
    assert.ok(close(t.item(1).shape, { x0: 0, y0: 0, x1: 7, y1: 0 }));
    assert.ok(close({ x1: t.item(1).shape.x1, y1: t.item(1).shape.y1 }, was.a), JSON.stringify(was));
    assert.ok(close({ x0: t.item(2).shape.x0, y0: t.item(2).shape.y0 }, was.b));
    assert.ok(close(t.item(3).shape, was.arc));
    assert.deepStrictEqual([t.item(3).kind, t.item(3).name, t.item(3).plane], ["arc", "Arc 1", "top"]);
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i1", "i2", "i3", "i4", "i9_src"]);
    assert.deepStrictEqual(t.node("i9_src").curves, ["i1", "i3", "i2", "i4"]);
    assert.deepStrictEqual(t.node("i9_src").per_loop, [4]);
    assert.strictEqual(t.statusOf("i9_src").state, "ok");
    t.free();
}

// explode, snip (the page's items, or made here by the kernel), merge: the curves in the
// old one's place, the loops through it rewritten.
{
    const t = fresh();
    const pieces = [{ kind: "line", shape: { x0: 0, y0: 0, x1: 10, y1: 0 } }, { kind: "arc", shape: { x0: 10, y0: 0, xm: 12, ym: 5, x1: 10, y1: 10 } }];
    t.run({ op: "add", id: 1, kind: "polycurve", plane: "top", shape: { pieces, closed: false } });
    t.run({ op: "add", id: 2, kind: "line", plane: "top", shape: { x0: 10, y0: 10, x1: 0, y1: 0 } });
    t.raw({ op: "add", node: { id: "i9_src", kind: "profile.from_curves", curves: ["i1", "i2"] } });
    t.run({ op: "explode", id: 1, ids: [3, 4] });
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i3", "i4", "i2", "i9_src"]);
    assert.deepStrictEqual([t.item(3).kind, t.item(3).name, t.item(4).kind, t.item(4).name], ["line", "Line 2", "arc", "Arc 1"]);
    assert.deepStrictEqual(t.node("i9_src").curves, ["i3", "i4", "i2"]);
    assert.strictEqual(t.statusOf("i9_src").state, "ok");
    // merge them back into one polycurve where the first of them was.
    t.run({ op: "merge", id: 5, plane: "top", pieces, closed: false, ends: [[0, 0], [10, 10]], ids: [3, 4] });
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i5", "i2", "i9_src"]);
    assert.deepStrictEqual(t.node("i9_src").curves, ["i5", "i2"]);
    assert.deepStrictEqual(t.item(5).shape.ends, [[0, 0], [10, 10]]);
    assert.deepStrictEqual(t.node("i5").meta.forge, { kind: "polycurve", shape: { ends: [[0, 0], [10, 10]] } });
    // A sketch trim: a line crossed by another, its middle taken away.
    t.run({ op: "add", id: 6, kind: "line", plane: "top", shape: { x0: 0, y0: 5, x1: 20, y1: 5 } });
    t.run({ op: "add", id: 7, kind: "line", plane: "top", shape: { x0: 8, y0: -5, x1: 8, y1: 15 } });
    t.run({ op: "add", id: 8, kind: "line", plane: "top", shape: { x0: 12, y0: -5, x1: 12, y1: 15 } });
    const cut = trimmedCurves(wasm, t.item(6), [t.item(7), t.item(8)], 1);
    assert.ok(close(cut, [{ kind: "line", shape: { x0: 0, y0: 5, x1: 8, y1: 5 } }, { kind: "line", shape: { x0: 12, y0: 5, x1: 20, y1: 5 } }], 1e-9), JSON.stringify(cut));
    t.run({ op: "snip", id: 6, ids: [9, 10], piece: 1, cutters: [7, 8] });
    assert.ok(close([t.item(9).shape, t.item(10).shape], cut.map((c) => c.shape), 1e-12));
    // The page's own items: the same command, as the page sends it.
    t.run({ op: "snip", id: 9, ids: [11], items: [{ kind: "line", shape: { x0: 0, y0: 5, x1: 4, y1: 5 } }] });
    assert.deepStrictEqual(t.item(11).shape, { x0: 0, y0: 5, x1: 4, y1: 5 });
    assert.strictEqual(t.node("i9"), undefined);
    assert.throws(() => t.run({ op: "explode", id: 2, ids: [12] }), /explode: not a polycurve/);
    t.free();
}

// delete: a sketch takes its curves along; a node reading a curve that went is a stand-in
// of its own type with the 0.14 layer's words; a sketch tilted on it falls back to Top and
// keeps its hinge; a face plane goes with its body, and a curve on it falls back to Top
// keeping its plane.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 1, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 5, y1: 0 } });
    t.run({ op: "add", id: 4, kind: "rect", plane: "top", shape: { x0: 0, y0: 0, x1: 5, y1: 5 } });
    t.run({ op: "sketch", id: 5, mode: "angle", hinge: 3, tilt: 45 * D });
    t.raw({ op: "batch", ops: [
        { op: "add", node: { id: "i9_src", kind: "profile.from_curves", curves: ["i4"] } },
        { op: "add", node: { id: "i9", kind: "solid.extrude", profile: "i9_src", distance: 5, name: "Extrusion 1", meta: { forge: { kind: "extrusion" } } } },
        { op: "add", node: { id: "i8", kind: "solid.cuboid", x: 10, y: 10, z: 10, anchor: "base", name: "Box 1", meta: { forge: { kind: "box" } } } },
    ] });
    t.run({ op: "add", id: 6, kind: "circle", plane: "face:8:1", shape: { cx: 0, cy: 0, r: 2 } });
    assert.deepStrictEqual(t.nodes().map((n) => n.id).slice(-3), ["i8", "f8_1", "i6"]);
    assert.strictEqual(t.node("f8_1").kind, "frame.on_face");
    assert.strictEqual(t.node("f8_1").solid, "i8");
    assert.strictEqual(t.node("i6").frame, "f8_1");
    assert.strictEqual(t.statusOf("i6").state, "ok");
    t.run({ op: "delete", ids: [1, 3, 4] });
    assert.strictEqual(t.node("i1"), undefined);
    assert.strictEqual(t.node("i1_frame"), undefined);
    assert.strictEqual(t.node("i2"), undefined);
    const src = t.node("i9_src");
    assert.deepStrictEqual([src.kind, src.type, src.why], ["value.unresolved", "profile", "i9_src: curve #4 is gone"]);
    assert.deepStrictEqual(src.meta.forge.was, { kind: "profile.from_curves", curves: ["i4"] });
    assert.strictEqual(t.statusOf("i9").state, "blocked");
    assert.deepStrictEqual(t.node("i5_frame"), { id: "i5_frame", kind: "frame.offset", base: "xy", offset: 0 });
    assert.deepStrictEqual([t.item(5).mode, t.item(5).hinge, t.item(5).tilt], ["angle", 3, 45 * D]);
    t.run({ op: "delete", ids: [8] });
    assert.strictEqual(t.node("f8_1"), undefined);
    assert.strictEqual(t.node("i6").frame, "xy");
    assert.strictEqual(t.item(6).plane, "face:8:1");
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    // Undo brings all of it back.
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(t.node("i6").frame, "f8_1");
    t.free();
}

// duplicate: a sketch copied whole after its block (the sketch and the curves on it, as
// `items()` lists them: each curve after its sketch), its curves on the copy with fresh
// names; a curve copied after its original; an image's copy only takes its id; a held body
// copied gets a head of its own, as does the original.
{
    const t = fresh();
    t.run({ op: "image", id: 1 });
    assert.deepStrictEqual(t.meta(), { counters: {}, nextId: 2 });
    t.run({ op: "duplicate", ids: [1], copies: [4] });
    assert.deepStrictEqual(t.meta(), { counters: {}, nextId: 5 });
    t.run({ op: "sketch", id: 2, mode: "offset", base: "front", offset: 3 });
    t.run({ op: "add", id: 3, kind: "circle", plane: 2, shape: { cx: 1, cy: 2, r: 3 } });
    t.run({ op: "duplicate", ids: [2], copies: [5, 6] });
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i2_frame", "i2", "i3", "i5_frame", "i5", "i6"]);
    assert.deepStrictEqual(t.model.items().map((i) => i.id), [2, 3, 5, 6]);
    assert.deepStrictEqual([t.item(5).name, t.item(5).mode, t.item(5).base, t.item(5).offset], ["Sketch 2", "offset", "front", 3]);
    assert.deepStrictEqual(t.node("i5_frame"), { id: "i5_frame", kind: "frame.offset", base: "xz", offset: 3 });
    assert.deepStrictEqual([t.item(6).name, t.item(6).kind, t.item(6).plane, t.item(6).shape], ["Circle 2", "circle", 5, { cx: 1, cy: 2, r: 3 }]);
    assert.strictEqual(t.node("i6").frame, "i5");
    assert.strictEqual(t.meta().nextId, 7);
    t.run({ op: "duplicate", ids: [3], copies: [7] });
    assert.deepStrictEqual([t.item(7).name, t.item(7).plane, t.item(7).shape], ["Circle 1 copy", 2, { cx: 1, cy: 2, r: 3 }]);
    assert.strictEqual(t.nodes()[t.nodes().findIndex((n) => n.id === "i3") + 1].id, "i7");
    t.raw({ op: "add", node: { id: "plate", kind: "solid.cuboid", x: 4, y: 4, z: 1, name: "Plate", meta: { show: true } } });
    const held = t.model.items().find((i) => i.node === "plate");
    t.run({ op: "duplicate", ids: [held.id], copies: [9] });
    assert.deepStrictEqual(t.model.items().filter((i) => i.kind === "held").map((i) => [i.id, i.name, i.head.id]), [[held.id, "Plate", `i${held.id}`], [9, "Plate copy", "i9"]]);
    assert.strictEqual(t.statusOf("i9").state, "ok");
    // Deleted one by one: the held node goes with the last item naming it.
    t.run({ op: "delete", ids: [held.id] });
    assert.ok(t.node("plate"));
    t.run({ op: "delete", ids: [9] });
    assert.strictEqual(t.node("plate"), undefined);
    t.free();
}

// duplicate of a sketch with records: the copy's curves keep their shapes and construction
// flags; its records are the source's, ids kept, refs remapped curve for curve; a record
// naming a curve on another sketch is dropped. The copy solves where it stands.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "set", id: 2, construction: true });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 4 } });
    t.run({ op: "add", id: 4, kind: "polyline", plane: 1, shape: { points: [[0, 5], [5, 9], [10, 5]], closed: false } });
    t.run({ op: "sketch", id: 5, mode: "offset", base: "front", offset: 0 });
    t.run({ op: "add", id: 6, kind: "line", plane: 5, shape: { x0: 0, y0: 0, x1: 0, y1: 7 } });
    const records = [
        { id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "centre" }], driving: true },
        { id: 2, kind: "radius", refs: [{ curve: 3, at: "curve" }], value: 4, driving: true },
        { id: 3, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }], driving: true },
        { id: 4, kind: "coincident", refs: [{ curve: 4, at: "start" }, { curve: 6, at: "start" }], driving: true },
    ];
    t.run({ op: "set", id: 1, constraints: records });
    const source = JSON.stringify([1, 2, 3, 4].map((n) => t.item(n)));
    t.run({ op: "duplicate", ids: [1], copies: [7, 8, 9, 10] });
    const map = new Map([[2, 8], [3, 9], [4, 10]]);
    for (const [from, to] of map) {
        const [a, b] = [t.item(from), t.item(to)];
        assert.deepStrictEqual([b.kind, b.plane, b.shape, b.construction], [a.kind, 7, a.shape, a.construction], `#${to}`);
    }
    assert.deepStrictEqual([8, 9, 10].map((n) => t.item(n).name), ["Line 3", "Circle 2", "Polyline 2"]);
    assert.strictEqual(t.item(8).construction, true);
    const remap = (k) => ({ ...k, refs: k.refs.map((r) => ({ ...r, curve: map.get(r.curve) })) });
    assert.deepStrictEqual(t.item(7).constraints, records.slice(0, 3).map(remap));
    assert.strictEqual(JSON.stringify([1, 2, 3, 4].map((n) => t.item(n))), source, "the source is untouched");
    const m = buildModel(wasm, t.item(7), [8, 9, 10].map((n) => t.item(n)));
    try {
        assert.deepStrictEqual([m.stale, m.refused], [[], []]);
        assert.strictEqual(solveModel(wasm, m).status, "converged");
    } finally {
        freeModel(wasm, m);
    }
    for (const [id, shape] of solvedSketch(t, 7)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    t.free();
}

// duplicate of curves on a sketch: a record wholly among the copied curves comes along,
// remapped to the copies with a fresh id -- a dimension keeps its `expr`, so a parameter
// change moves the copy as it moves the source; horizontal, tangent and coincident between
// copies hold -- while a record that names a curve not copied (a coincidence with a line
// left behind, an equal with it) and `fix` stay with the source only. Construction flags
// travel. One commit, one undo; nothing moves on a re-solve.
{
    const near = (a, b, tol) => Math.abs(a - b) <= tol;
    const t = fresh();
    t.run({ op: "params", set: { bore: 4 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 4 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: -4, y0: 10, x1: 6, y1: 10 } });
    t.run({ op: "add", id: 4, kind: "arc", plane: 1, shape: { x0: 6, y0: 10, xm: 9, ym: 13, x1: 6, y1: 16 } });
    t.run({ op: "add", id: 5, kind: "line", plane: 1, shape: { x0: 20, y0: 0, x1: 20, y1: 10 } });
    t.run({ op: "add", id: 6, kind: "line", plane: 1, shape: { x0: 20, y0: 10, x1: 30, y1: 10 } });
    t.run({ op: "set", id: 5, construction: true });
    const at = (curve, a) => ({ curve, at: a });
    const records = [
        { id: 1, kind: "radius", refs: [at(2, "curve")], value: 4, driving: true, expr: "=bore" },
        { id: 2, kind: "horizontal", refs: [at(3, "start"), at(3, "end")], driving: true },
        { id: 3, kind: "coincident", refs: [at(3, "end"), at(4, "start")], driving: true },
        { id: 4, kind: "tangent", refs: [at(3, "curve"), at(4, "curve")], driving: true },
        { id: 5, kind: "coincident", refs: [at(5, "end"), at(6, "start")], driving: true },
        { id: 6, kind: "fix", refs: [at(5, "start")] },
        { id: 7, kind: "equal_length", refs: [at(5, "curve"), at(6, "curve")], driving: true },
    ];
    t.run({ op: "edit", items: [{ id: 1, constraints: records }] });
    const source = JSON.stringify([2, 3, 4, 5, 6].map((n) => t.item(n)));
    const rev = t.revision();
    t.run({ op: "duplicate", ids: [2, 3, 4, 6], copies: [7, 8, 9, 10] });
    assert.strictEqual(t.revision(), rev + 1, "one commit");
    const map = new Map([[2, 7], [3, 8], [4, 9], [6, 10]]);
    const remap = (k, id) => ({ ...k, id, refs: k.refs.map((r) => ({ ...r, curve: map.get(r.curve) })) });
    assert.deepStrictEqual(t.item(1).constraints, [...records, remap(records[0], 8), remap(records[1], 9), remap(records[2], 10), remap(records[3], 11)]);
    assert.strictEqual(JSON.stringify([2, 3, 4, 5, 6].map((n) => t.item(n))), source, "the sources are untouched");
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    // construction travels; a fix alone does not
    t.run({ op: "duplicate", ids: [5], copies: [11] });
    assert.deepStrictEqual([t.item(11).construction, t.item(10).construction], [true, undefined]);
    assert.strictEqual(t.item(1).constraints.length, 11);
    // bore 6: the source circle and its copy both follow
    t.run({ op: "params", set: { bore: 6 } });
    assert.ok(near(t.item(2).shape.r, 6, 1e-9) && near(t.item(7).shape.r, 6, 1e-9), JSON.stringify([t.item(2).shape, t.item(7).shape]));
    // one undo each: the parameter, the second duplicate, the first
    for (let k = 0; k < 2; k++) t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(t.item(7).shape.r, 4);
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.deepStrictEqual([t.model.item(7), t.item(1).constraints], [undefined, records]);
    t.free();
}

// The move tool's Copy (duplicate, then sketch_move of the copies): a dimensioned circle and
// a line tangent to it, copied and slid; the copy keeps its tangency and follows the
// parameter, and the source's fix stays the source's.
{
    const near = (a, b, tol) => Math.abs(a - b) <= tol;
    const t = fresh();
    t.run({ op: "params", set: { bore: 3 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 3 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: -5, y0: 3, x1: 5, y1: 3 } });
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 3, driving: true, expr: "=bore" },
        { id: 2, kind: "tangent", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }], driving: true },
        { id: 3, kind: "fix", refs: [{ curve: 2, at: "centre" }] }] }] });
    t.run({ op: "duplicate", ids: [2, 3], copies: [4, 5] });
    t.run({ op: "sketch_move", sketch: 1, items: [
        { id: 4, kind: "circle", shape: { cx: 20, cy: 0, r: 3 } },
        { id: 5, kind: "line", shape: { x0: 15, y0: 3, x1: 25, y1: 3 } }] });
    assert.deepStrictEqual(t.item(1).constraints.map((k) => [k.kind, k.refs.map((r) => r.curve)]), [["radius", [2]], ["tangent", [2, 3]], ["fix", [2]], ["radius", [4]], ["tangent", [4, 5]]]);
    t.run({ op: "params", set: { bore: 5 } });
    const [c, l] = [t.item(4).shape, t.item(5).shape];
    assert.ok(near(c.r, 5, 1e-9), JSON.stringify(c));
    const dist = Math.abs((l.x1 - l.x0) * (l.y0 - c.cy) - (l.x0 - c.cx) * (l.y1 - l.y0)) / Math.hypot(l.x1 - l.x0, l.y1 - l.y0);
    assert.ok(near(dist, 5, 1e-6), `still tangent: ${dist} ${JSON.stringify([c, l])}`);
    assert.ok(near(t.item(2).shape.r, 5, 1e-9) && near(t.item(2).shape.cx, 0, 1e-9), JSON.stringify(t.item(2).shape));
    t.free();
}

// duplicate of a sketch and some of its curves in one command: each curve is copied once,
// with the sketch. `copies` holds one id per new item: first one per picked item that is
// not a curve on a picked sketch, in the order picked, then each copied sketch's curves in
// document order.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 2 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 1 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 4, y1: 0 } });
    t.run({ op: "add", id: 4, kind: "line", plane: "top", shape: { x0: 0, y0: 1, x1: 4, y1: 1 } });
    t.run({ op: "duplicate", ids: [3, 1, 4], copies: [5, 6, 7, 8] });
    assert.deepStrictEqual([5, 6, 7, 8].map((n) => [t.item(n).kind, t.item(n).plane]), [["sketch", undefined], ["line", "top"], ["circle", 5], ["line", 5]]);
    assert.deepStrictEqual(t.item(6).shape, t.item(4).shape);
    assert.deepStrictEqual([t.item(7).shape, t.item(8).shape], [t.item(2).shape, t.item(3).shape]);
    assert.strictEqual(t.model.items().filter((i) => i.kind === "line" || i.kind === "circle").length, 6);
    assert.strictEqual(t.meta().nextId, 9);
    t.free();
}

// duplicate of a sketch holding an item of a kind the page does not draw: that item is not
// copied, its id taken all the same, and the command's `skipped` counts it. (No curve item
// holds another app's node: a held profile is on no sketch.)
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 4, y1: 0 } });
    t.raw({ op: "add", node: { id: "i3", kind: "curve.line", frame: "i1", x0: 0, y0: 1, x1: 4, y1: 1, name: "Squiggle 1", meta: { forge: { kind: "squiggle" } } } });
    assert.strictEqual(t.model.item(3).kind, "squiggle");
    const r = t.run({ op: "duplicate", ids: [1], copies: [4, 5, 6] });
    assert.strictEqual(r.skipped, 1);
    assert.deepStrictEqual([t.item(5).kind, t.item(5).plane, t.model.item(6)], ["line", 4, undefined]);
    assert.strictEqual(t.meta().nextId, 7);
    t.free();
}

// A node the kernel refuses (a polygon of 2.5 sides) is a stand-in, its page fields whole in
// its meta, and builds again once a command gives it values the kernel takes.
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "polygon", plane: "top", shape: { cx: 0, cy: 0, r: 5, sides: 2.5, angle: 0 } });
    const n = t.node("i1");
    assert.deepStrictEqual([n.kind, n.type, n.name], ["value.unresolved", "curve", "Polygon 1"]);
    assert.match(n.why, /^i1: `sides`/);
    assert.deepStrictEqual(t.item(1).shape, { cx: 0, cy: 0, r: 5, sides: 2.5, angle: 0 });
    assert.strictEqual(t.model.item(1).kind, "polygon");
    t.run({ op: "set", id: 1, shape: { cx: 0, cy: 0, r: 5, sides: 6, angle: 0 } });
    assert.strictEqual(t.node("i1").kind, "curve.polygon");
    assert.strictEqual(t.statusOf("i1").state, "ok");
    t.free();
}

// The made bodies: a surface on a sketch and the solid over it, as nodes -- the profile
// `i<n>_src` (`profile.from_curves` over the curves' heads, the pivot the centre of their
// exact bounds), the verb `i<n>` on the sketch's frame; what they were made of hidden; the
// page fields no node holds in the head's meta. A set goes through the item's diff: a
// height is one field of one node; a place puts a world `solid.transform` at `i<n>` and
// the verb becomes `i<n>_inner`; taken away, the verb is `i<n>` again.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 });
    t.run({ op: "add", id: 2, kind: "rect", plane: 1, shape: { x0: -10, y0: -10, x1: 10, y1: 14 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 3 } });
    t.run({ op: "surface", id: 4, loops: [[2], [3]], plane: 1 });
    assert.deepStrictEqual(t.node("i4_src"), { id: "i4_src", kind: "profile.from_curves", curves: ["i2", "i3"], per_loop: [1, 1], pivot: [0, 2] });
    assert.deepStrictEqual(t.node("i4"), { id: "i4", kind: "sheet.face", name: "Surface 1", meta: { forge: { kind: "surface", source: null, holes: 1, height: 0, axis: null, angle: 0 } }, profile: "i4_src", frame: "i1" });
    assert.deepStrictEqual([1, 2, 3].map((n) => t.node(`i${n}`).hidden), [true, true, true]);
    const { op } = t.run({ op: "solid", id: 5, from: 4, height: 8 });
    assert.deepStrictEqual(op.ops.map((o) => [o.op, o.id ?? o.node?.id ?? o.app]), [["add", "i5_src"], ["add", "i5"], ["set", "i4"], ["meta", "forge"]]);
    assert.deepStrictEqual(t.node("i5"), { id: "i5", kind: "solid.extrude", name: "Solid 1", meta: { forge: { kind: "solid", source: null, holes: 1, axis: null, angle: 0, from: 4 } }, profile: "i5_src", frame: "i1", distance: 8 });
    assert.strictEqual(t.node("i4").hidden, true);
    assert.deepStrictEqual(t.item(5), {
        id: 5, name: "Solid 1", kind: "solid", plane: 1, loops: [[2], [3]], pivot: [0, 2], transform: { tx: 0, ty: 0, angle: 0, scale: 1 }, place: { offset: [0, 0, 0], turn: [0, 0, 0] },
        height: 8, taper: 0, source: null, holes: 1, axis: null, angle: 0, from: 4, hidden: false,
    });
    assert.strictEqual(t.statusOf("i5").state, "ok");
    assert.deepStrictEqual(t.run({ op: "set", id: 5, height: 9 }).op.ops, [{ op: "set", id: "i5", fields: { distance: 9 } }]);
    // Placed: a world transform about the pivot, the verb under it.
    t.run({ op: "set", id: 5, place: { offset: [0, 0, 10], turn: [0, 0, 30] } });
    assert.deepStrictEqual(t.nodes().map((n) => n.id).slice(-3), ["i5_src", "i5_inner", "i5"]);
    const head = t.node("i5");
    assert.deepStrictEqual([head.kind, head.solid, head.frame, head.pivot, head.turn_in, head.turn, head.by_in, head.by], ["solid.transform", "i5_inner", "i1", [0, 2, 0], "world", [0, 0, 30], "world", [0, 0, 10]]);
    assert.strictEqual(t.node("i5_inner").kind, "solid.extrude");
    assert.deepStrictEqual(t.item(5).place, { offset: [0, 0, 10], turn: [0, 0, 30] });
    assert.strictEqual(t.statusOf("i5").state, "ok");
    t.run({ op: "set", id: 5, place: { offset: [0, 0, 0], turn: [0, 0, 0] } });
    assert.deepStrictEqual(t.nodes().map((n) => n.id).slice(-2), ["i5_src", "i5"]);
    assert.strictEqual(t.node("i5").kind, "solid.extrude");
    // A sketch command on a curve the profile reads: the body builds on what it made.
    t.run({ op: "round", ids: [2], radius: 1 });
    assert.deepStrictEqual(t.item(5).loops, [[2], [3]]);
    assert.strictEqual(t.statusOf("i5").state, "ok");
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// A revolution: its axis kept in sketch coordinates (meta), the verb reading it as it is;
// its in-plane move a `solid.transform` `i<n>_moved` after the verb; its scale the
// profile's (and the axis's with it). A quick solid on its sketch's frame, a box standing
// on it; a coil a circle, its wire, the coil and its place.
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "rect", plane: "front", shape: { x0: 20, y0: 0, x1: 24, y1: 4 } });
    t.run({ op: "sweep", id: 2, source: 1, kind: "revolution", axis: [[0, 0], [0, 1]], angle: 3 * Math.PI / 2 });
    assert.deepStrictEqual(t.node("i2"), { id: "i2", kind: "solid.revolve_open_in_plane", name: "Revolution 1", meta: { forge: { kind: "revolution", source: null, holes: 0, height: 0, axis: [[0, 0], [0, 1]] } }, profile: "i2_src", frame: "xz", from: [0, 0], to: [0, 1], angle: 3 * Math.PI / 2 });
    assert.strictEqual(t.node("i2_src").open, true);
    t.run({ op: "set", id: 2, transform: { tx: 3, ty: -1, angle: 0.5, scale: 1 } });
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i1", "i2_src", "i2_inner", "i2"]);
    const moved = t.node("i2");
    assert.deepStrictEqual([moved.kind, moved.solid, moved.frame, moved.pivot, moved.by, moved.turn_in], ["solid.transform", "i2_inner", "xz", [22, 2, 0], [3, -1, 0], undefined]);
    assert.strictEqual(moved.turn[2], 0.5);
    assert.deepStrictEqual(t.node("i2_inner").from, [0, 0]);
    assert.deepStrictEqual(t.item(2).transform, { tx: 3, ty: -1, angle: 0.5, scale: 1 });
    // Scaled about the pivot (22, 2): the profile's scale, and the axis scaled with it.
    t.run({ op: "set", id: 2, transform: { tx: 0, ty: 0, angle: 0, scale: 2 } });
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i1", "i2_src", "i2"]);
    assert.strictEqual(t.node("i2_src").scale, 2);
    assert.deepStrictEqual([t.node("i2").from, t.node("i2").to], [[-22, -2], [-22, 0]]);
    assert.deepStrictEqual(t.item(2).axis, [[0, 0], [0, 1]]);
    t.run({ op: "sketch", id: 3, mode: "offset", base: "front", offset: 2 });
    t.run({ op: "primitive", id: 4, kind: "box", plane: 3, dims: [4, 6, 8] });
    assert.deepStrictEqual(t.node("i4"), { id: "i4", kind: "solid.cuboid", name: "Box 1", meta: { forge: { kind: "box", parts: [], pivot: [0, 0], holes: 0, height: 0, axis: null, angle: 0, source: null } }, x: 4, y: 6, z: 8, anchor: "base", frame: "i3" });
    assert.deepStrictEqual(t.item(4).dims, [4, 6, 8]);
    t.run({ op: "primitive", id: 5, kind: "coil", plane: "top", dims: [10, 1, 4, 3] });
    assert.deepStrictEqual(t.nodes().map((n) => n.id).slice(-4), ["i5_circle", "i5_wire", "i5_coil", "i5"]);
    assert.deepStrictEqual([t.node("i5_wire").by, t.node("i5").kind, t.node("i5").frame], [[10, 1], "solid.place", "xy"]);
    assert.deepStrictEqual(t.item(5).dims, [10, 1, 4, 3]);
    for (const id of ["i2", "i4", "i5"]) assert.strictEqual(t.statusOf(id).state, "ok", id);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// Every made body against the 0.14 layer (its answers recorded off the 0.15.0 package):
// the same commands, each item read back off the nodes as the old layer has it,
// each body the same solid (counts exact; volume, area, bounds to 1e-6). The quick solids
// on a tilted sketch, against `forge.primitive`. Where they differ by decision: the pivot
// is the exact bounds' centre (a circle's to an ulp), a revolution says it is a sheet. Where
// a later kernel answers otherwise (test/fixtures/golden/ACCEPTED.md), `LATER` says how: the
// loft through three circles (#16) has the 0.16 kernel's four quarter walls, not five.
const LATER = { 16: { faces: 4, edges: 12, area: 320.22897163819675 } };
{
    const t = fresh();
    const seq = [
        { op: "add", id: 1, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 6, y1: 0 } },
        { op: "sketch", id: 2, mode: "angle", hinge: 1, tilt: 35 * D },
        { op: "add", id: 3, kind: "rect", plane: 2, shape: { x0: -10, y0: -10, x1: 10, y1: 10 } },
        { op: "add", id: 4, kind: "circle", plane: 2, shape: { cx: 1, cy: 0, r: 3 } },
        { op: "surface", id: 5, loops: [[3], [4]], plane: 2 },
        { op: "solid", id: 6, from: 5, height: 8 },
        { op: "set", id: 6, height: 9, taper: 3 * D },
        { op: "set", id: 6, place: { offset: [1, 2, 3], turn: [10 * D, 20 * D, 30 * D] }, transform: { tx: 1, ty: 2, angle: 0.3, scale: 1.5 } },
        { op: "add", id: 7, kind: "rect", plane: "front", shape: { x0: 20, y0: 0, x1: 24, y1: 4 } },
        { op: "sweep", id: 8, source: 7, kind: "revolution", axis: [[0, 0], [0, 1]], angle: Math.PI },
        { op: "set", id: 8, transform: { tx: 3, ty: -1, angle: 0.4, scale: 1.25 } },
        { op: "add", id: 9, kind: "rect", plane: "top", shape: { x0: 30, y0: 0, x1: 34, y1: 4 } },
        { op: "sweep", id: 10, source: 9, kind: "extrusion", height: 5, taper: 0 },
        { op: "add", id: 11, kind: "circle", plane: "top", shape: { cx: 40, cy: 0, r: 4 } },
        { op: "sketch", id: 12, mode: "offset", base: "top", offset: 10 },
        { op: "add", id: 13, kind: "circle", plane: 12, shape: { cx: 40, cy: 0, r: 2 } },
        { op: "sketch", id: 14, mode: "offset", base: "top", offset: 20 },
        { op: "add", id: 15, kind: "circle", plane: 14, shape: { cx: 40, cy: 0, r: 3 } },
        { op: "lofted", id: 16, from: 11, to: 15, via: [13] },
        { op: "add", id: 17, kind: "line", plane: "front", shape: { x0: 60, y0: 0, x1: 60, y1: 20 } },
        { op: "add", id: 18, kind: "circle", plane: "top", shape: { cx: 60, cy: 0, r: 2 } },
        { op: "swept", id: 19, from: 18, path: 17 },
        { op: "pipe", id: 20, path: 17, dims: [1, 0.5] },
        { op: "add", id: 21, kind: "rect", plane: "top", shape: { x0: 70, y0: 0, x1: 74, y1: 4 } },
        { op: "surface", id: 22, loops: [[21]], plane: "top" },
        { op: "add", id: 23, kind: "rect", plane: 14, shape: { x0: 70, y0: 0, x1: 72, y1: 2 } },
        { op: "surface", id: 24, loops: [[23]], plane: 14 },
        { op: "lofted", id: 25, from: 22, to: 24 },
        { op: "add", id: 26, kind: "rect", plane: "top", shape: { x0: 80, y0: 1, x1: 84, y1: 4 } },
        { op: "surface", id: 27, loops: [[26]], plane: "top" },
        { op: "revolved", id: 28, from: 27, axis: [[80, 0], [81, 0]], angle: Math.PI / 2 },
        { op: "set", id: 28, transform: { tx: 1, ty: 0, angle: 0.25, scale: 1 } },
        ...["box", "cylinder", "cone", "pyramid", "sphere", "torus", "coil"].map((kind, k) => ({
            op: "primitive", id: 30 + k, kind, plane: 2,
            dims: { box: [4, 6, 8], cylinder: [3, 7], cone: [3, 7], pyramid: [5, 4, 6], sphere: [5], torus: [6, 1], coil: [10, 1, 4, 3] }[kind],
        })),
        { op: "set", id: 36, transform: { tx: 5, ty: 1, angle: 0.5, scale: 1 }, place: { offset: [0, 0, 7], turn: [0, 45 * D, 0] } },
        { op: "set", id: 33, place: { offset: [1, 0, 0], turn: [Math.PI / 2, 0, 0] } },
    ];
    for (const cmd of seq) t.run(cmd);
    const statuses = JSON.parse(wasm[K + "document_evaluate"](t.doc, false));
    let bodies = 0;
    for (const [n, fields] of answers.made.items) {
        const now = t.item(n);
        if (fields.kind === "revolution" && fields.sheet === undefined) assert.strictEqual(now.sheet, true);
        const want = pageRadians(fields), got = { ...now };
        if (want.kind === "revolution" && want.sheet === undefined) delete got.sheet;
        assert.ok(close(got, want, 1e-12), `#${n}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
        if (!isBody(t.model.item(n))) continue;
        assert.strictEqual(statuses.find((s) => s.id === `i${n}`)?.state, "ok", `#${n}`);
        const [a, b] = [solidOf(t.doc, `i${n}`), { ...answers.made.solids[n], ...LATER[n] }];
        assert.ok(close(a, b, 1e-6), `#${n} ${fields.kind}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
        bodies++;
    }
    assert.strictEqual(bodies, 19);
    t.free();
}

// The pivot: the centre of the curves' exact bounds, not the 0.14 layer's control-point box
// (an arc's Béziers bulge past it).
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "polycurve", plane: "top", shape: { pieces: [{ kind: "line", shape: { x0: 0, y0: 0, x1: 8, y1: 0 } }, { kind: "arc", shape: { x0: 8, y0: 0, xm: 4, ym: 6, x1: 0, y1: 0 } }], closed: true } });
    t.run({ op: "surface", id: 2, loops: [[1]], plane: "top" });
    assert.ok(close(t.item(2).pivot, [4, 3], 1e-12), JSON.stringify(t.item(2).pivot));
    assert.deepStrictEqual(t.node("i2_src").pivot, t.item(2).pivot);
    t.free();
}

// What cannot be built is a stand-in in its own words (the old layer's); a curve a new
// body is over that is not there is refused, as the page refused it.
{
    const t = fresh();
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [4, 4] });
    assert.deepStrictEqual([t.node("i1").kind, t.node("i1").type, t.node("i1").why], ["value.unresolved", "solid", "i1: box: 3 dimensions, not 2"]);
    assert.deepStrictEqual(t.item(1).dims, [4, 4]);
    t.run({ op: "set", id: 1, dims: [4, 4, 4] });
    assert.strictEqual(t.node("i1").kind, "solid.cuboid");
    // The kernel refuses a pyramid of 2.5 sides: the stand-in is the retry's.
    t.run({ op: "primitive", id: 2, kind: "pyramid", plane: "top", dims: [2.5, 4, 4] });
    assert.deepStrictEqual([t.node("i2").kind, t.node("i2").type], ["value.unresolved", "solid"]);
    assert.throws(() => t.run({ op: "surface", id: 3, loops: [[9]], plane: "top" }), /#9 is gone/);
    t.run({ op: "add", id: 4, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 1, y1: 0 } });
    t.run({ op: "sweep", id: 5, source: 4, kind: "extrusion", height: 2 });
    t.run({ op: "delete", ids: [4] });
    assert.strictEqual(t.node("i5_src").kind, "value.unresolved");
    // A later write of the body knows its curve is gone.
    t.run({ op: "set", id: 5, height: 3 });
    assert.deepStrictEqual([t.node("i5").kind, t.node("i5").type, t.node("i5").why], ["value.unresolved", "sheet", "i5_src: curve #4 is gone"]);
    assert.strictEqual(t.node("i5_src"), undefined);
    // A sweep whose path went: its head stood in by the delete, the item read as it was.
    t.run({ op: "add", id: 6, kind: "line", plane: "front", shape: { x0: 0, y0: 0, x1: 0, y1: 9 } });
    t.run({ op: "add", id: 7, kind: "circle", plane: "top", shape: { cx: 0, cy: 0, r: 1 } });
    t.run({ op: "swept", id: 8, from: 7, path: 6 });
    t.run({ op: "delete", ids: [6] });
    assert.deepStrictEqual([t.node("i8").kind, t.node("i8").why], ["value.unresolved", "i8: curve #6 is gone"]);
    assert.deepStrictEqual([t.item(8).kind, t.item(8).path, t.item(8).loops, t.item(8).sheet], ["sweep", 6, [[7]], true]);
    t.free();
}

// Held items: every command first gives each held item the model lists without a head one
// of its own, under the number the model shows, and moves the next id past it -- so the
// primitive below (id 4, which moves the next id to 5) does not renumber the plate, and
// the join after it finds it as #1. A held body placed is a world transform of its node.
{
    const t = fresh();
    t.raw({ op: "add", node: { id: "plate", kind: "solid.cuboid", x: 40, y: 30, z: 20, name: "plate part", meta: { show: true } } });
    t.raw({ op: "add", node: { id: "outline", kind: "profile.path", name: "outline part", path: { start: [-5, -3], segments: [{ type: "line", to: [5, -3] }, { type: "line", to: [5, 3] }, { type: "line", to: [-5, -3] }] } } });
    const before = t.model.items().map((i) => [i.id, i.name]);
    assert.deepStrictEqual(before, [[1, "plate part"], [2, "outline part"]]);
    t.run({ op: "primitive", id: 4, kind: "box", plane: "top", dims: [10, 10, 40] });
    assert.deepStrictEqual(t.model.items().map((i) => [i.id, i.name]), [[1, "plate part"], [2, "outline part"], [4, "Box 1"]]);
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["plate", "i1", "outline", "i2", "i4"]);
    assert.deepStrictEqual(t.node("i1"), { id: "i1", kind: "solid.transform", name: "plate part", meta: { forge: { kind: "held", node: "plate" } }, solid: "plate" });
    assert.deepStrictEqual(t.node("i2").meta.forge, { kind: "held_profile", node: "outline" });
    assert.strictEqual(t.meta().nextId, 5);
    t.run({ op: "set", id: 1, place: { offset: [0, 0, 10], turn: [0, 0, 0] } });
    assert.deepStrictEqual([t.node("i1").solid, t.node("i1").by, t.node("i1").by_in], ["plate", [0, 0, 10], "world"]);
    assert.strictEqual(t.statusOf("i1").state, "ok");
    assert.ok(close(solidOf(t.doc, "i1").bounds, [-20, -15, 0, 20, 15, 20]), JSON.stringify(solidOf(t.doc, "i1").bounds));
    // A held node another app adds later is adopted at the number the model shows it under.
    t.raw({ op: "add", node: { id: "post", kind: "solid.cylinder", r: 1, h: 2, meta: { show: true } } });
    assert.strictEqual(t.model.items().find((i) => i.node === "post").id, 5);
    t.run({ op: "image", id: 6 });
    assert.strictEqual(t.node("i5").meta.forge.node, "post");
    assert.deepStrictEqual(t.meta().nextId, 7);
    assert.deepStrictEqual(t.model.items().map((i) => i.of), t.model.items().map(() => undefined));
    t.free();
}

// The body verbs against the 0.14 layer (its answers recorded off the 0.15.0 package): the
// same commands, each item read back off the nodes as the old layer has it, each
// body the same solid (counts exact; volume, area, bounds to 1e-6). A trim's face reference
// is the split's (`sheet.split_by_curve`, not `forge.curve_tool`): the same face, its
// numbers to 1e-6.
{
    const t = fresh();
    const at = (id, x, y = 0, z = 0) => ({ op: "set", id, place: { offset: [x, y, z], turn: [0, 0, 0] } });
    const box = (id, s = 10) => ({ op: "primitive", id, kind: "box", plane: "top", dims: [s, s, s] });
    const seq = [
        box(1, 20), { op: "primitive", id: 2, kind: "cylinder", plane: "top", dims: [6, 30] },
        { op: "join", id: 3, parts: [1, 2] },
        box(4), at(4, 40), { op: "primitive", id: 5, kind: "cylinder", plane: "top", dims: [3, 20] }, at(5, 45, 5, -5),
        { op: "cut", id: 6, parts: [4, 5] },
        box(7), at(7, 80), box(8), at(8, 85),
        { op: "intersect", id: 9, parts: [7, 8], flush: true },
        box(10), at(10, 80, 40), box(11), at(11, 90, 40),
        { op: "join", id: 12, parts: [10, 11], flush: true },
        { op: "set", id: 12, place: { offset: [0, 0, 5], turn: [0, 0, 10 * D] }, transform: { tx: 1, ty: 2, angle: 0.2, scale: 1 } },
        box(13, 20), at(13, 0, 80),
        { op: "shell", id: 14, source: 13, thickness: 1, open: [1] },
        { op: "add", id: 15, kind: "rect", plane: "top", shape: { x0: 150, y0: 0, x1: 160, y1: 10 } },
        { op: "surface", id: 16, loops: [[15]], plane: "top" },
        { op: "thicken", id: 17, source: 16, thickness: 2 },
        { op: "add", id: 18, kind: "rect", plane: "top", shape: { x0: 170, y0: 0, x1: 180, y1: 10 } },
        { op: "surface", id: 19, loops: [[18]], plane: "top" },
        { op: "prism", id: 20, from: 19, height: 3 },
        // A trim on a tilted sketch: its curve split along the sketch's normal.
        { op: "add", id: 21, kind: "line", plane: "top", shape: { x0: 0, y0: 50, x1: 10, y1: 50 } },
        { op: "sketch", id: 22, mode: "angle", hinge: 21, tilt: 30 * D },
        { op: "add", id: 23, kind: "rect", plane: 22, shape: { x0: -20, y0: -20, x1: 20, y1: 20 } },
        { op: "surface", id: 24, loops: [[23]], plane: 22 },
        { op: "add", id: 25, kind: "circle", plane: 22, shape: { cx: 3, cy: -2, r: 8 } },
        { op: "trim", id: 26, sheet: 24, tool: 25 },
        { op: "set", id: 26, drop: [1] },
        box(27), at(27, 0, -60),
        { op: "fillet", id: 28, source: 27, radius: 1, style: "chamfer" },
        { op: "set", id: 28, edges: [0, 3] },
        { op: "face", id: 29, from: 28, face: 0, curved: true },
        { op: "rechamfer", id: 30, from: 29, radius: 2 },
        { op: "remove", id: 31, from: 29, what: "chamfer" },
        box(32), at(32, 30, -60),
        { op: "fillet", id: 33, source: 32, radius: 1 },
        { op: "set", id: 33, edges: [1, 2] },
        { op: "face", id: 34, from: 33, face: 6, curved: true },
        { op: "refillet", id: 35, from: 34, radius: 2 },
        { op: "remove", id: 36, from: 34, what: "fillet" },
        box(37), at(37, 60, -60),
        { op: "face", id: 38, from: 37, face: 1 },
        { op: "press", id: 39, from: [38], height: 2 },
        box(40), at(40, 90, -60),
        { op: "face", id: 41, from: 40, face: 2 },
        { op: "face", id: 42, from: 40, face: 3 },
        { op: "press", id: 43, from: [41, 42], height: 2 },
        // A split by a curve, by a sketch's plane, by a body.
        box(44), at(44, 200),
        { op: "add", id: 45, kind: "circle", plane: "top", shape: { cx: 200, cy: 0, r: 3 } },
        { op: "split", target: 44, ids: [46, 47], cutter: 45 },
        box(48), at(48, 230),
        { op: "sketch", id: 49, mode: "offset", base: "top", offset: 4 },
        { op: "split", target: 48, ids: [50, 51], cutter: 49 },
        box(52), at(52, 260),
        box(53, 6), at(53, 264, 0, 2),
        { op: "split", target: 52, ids: [54, 55], cutter: 53 },
        { op: "set", id: 54, transform: { tx: 3, ty: 0, angle: 0, scale: 1 } },
    ];
    for (const cmd of seq) t.run(cmd);
    // Measured to 1e-6: the comparison is to 1e-6.
    const measure = (doc, id) => {
        const kind = wasm[K + "document_result_kind"](doc, id);
        const s = wasm[K + "document_result_solid"](doc, id);
        try {
            const m = wasm[K + "mass_properties"](s, 1e-6);
            return { kind, faces: wasm[K + "face_count"](s), edges: wasm[K + "edge_count"](s), volume: m[0] ? m[6] : 0, area: m[4], bounds: Array.from(wasm[K + "bounds64"](s, 0.01)) };
        } finally {
            wasm[K + "solid_free"](s);
        }
    };
    const ns = JSON.parse(wasm[K + "document_evaluate"](t.doc, false));
    const verbs = new Set();
    let built = 0;
    for (const [n, fields] of answers.verbs.items) {
        const got = t.item(n), want = pageRadians(fields);
        if (want.kind === "trim") {
            assert.ok(close(got.faceRefs, want.faceRefs, 1e-6), `#${n}: ${JSON.stringify(got.faceRefs)}`);
            delete got.faceRefs;
            delete want.faceRefs;
        }
        assert.ok(close(got, want, 1e-12), `#${n}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
        if (!isBody(t.model.item(n))) continue;
        // Built on both, or failed on both in the kernel's same words (a rechamfer of a face
        // that is no chamfer).
        const a = ns.find((s) => s.id === `i${n}`), b = answers.verbs.states[n];
        assert.deepStrictEqual([a.state, a.error ?? null], b, `#${n} ${fields.kind}`);
        if (a.state === "ok") {
            const [x, y] = [measure(t.doc, `i${n}`), answers.verbs.solids[n]];
            assert.ok(close(x, y, 1e-6), `#${n} ${fields.kind}: ${JSON.stringify(x)} != ${JSON.stringify(y)}`);
            built++;
        }
        verbs.add(fields.kind === "remove" ? `${fields.kind} ${fields.what}` : fields.kind === "fillet" ? fields.style : fields.kind);
    }
    assert.strictEqual(built, 45);
    assert.deepStrictEqual([...verbs].sort(), ["box", "chamfer", "cut", "cylinder", "face", "intersect", "join", "press", "prism", "rechamfer", "refillet", "remove chamfer", "remove fillet", "round", "shell", "split", "surface", "thicken", "trim"]);
    // The layout: a flush after the verb, the in-plane move and the world place after it.
    assert.deepStrictEqual(t.nodes().filter((x) => x.id.startsWith("i12")).map((x) => [x.id, x.kind, x.solid ?? x.solids]), [
        ["i12_inner", "solid.join", ["i10", "i11"]], ["i12_flush", "solid.merge_flush", "i12_inner"], ["i12_moved", "solid.transform", "i12_flush"], ["i12", "solid.transform", "i12_moved"],
    ]);
    assert.deepStrictEqual([t.node("i9").kind, t.node("i9").solid, t.node("i9_inner").kind], ["solid.merge_flush", "i9_inner", "solid.common"]);
    // A trim: the curve as a NURBS, the sheet split along the sketch's normal, the faces dropped
    // by reference; the dropped indices are the page's (meta).
    const [tool, split, trim] = ["i26_tool", "i26_split", "i26"].map(t.node);
    assert.deepStrictEqual([tool.kind, tool.curve, split.kind, split.sheet, split.curve, trim.kind, trim.solid], ["curve.as_nurbs", "i25", "sheet.split_by_curve", "i24", "i26_tool", "solid.drop_faces", "i26_split"]);
    if (ALONG) assert.deepStrictEqual([split.along, split.direction], [t.node("i25").frame, undefined]);
    else assert.ok(close(split.direction, [0, -0.5, Math.sqrt(3) / 2], 1e-12), JSON.stringify(split.direction));
    assert.deepStrictEqual([trim.meta.forge.drop, trim.faces.length], [[1], 1]);
    // A fillet's edges: indices in the meta, references in the node.
    assert.deepStrictEqual([t.node("i33").meta.forge.edges, t.node("i33").edges.length, t.node("i33").edges[0].curve], [[1, 2], 2, 0]);
    // A press copies its face item's body and reference.
    assert.deepStrictEqual([t.node("i39").solid, t.node("i39").face], ["i37", t.node("i38").face]);
    assert.deepStrictEqual([t.node("i47").kind, t.node("i47").profile, t.node("i47_cut").curves, t.node("i51").plane, t.node("i54_inner").tool], ["solid.split_side_by_profile", "i47_cut", ["i45"], "i49", "i53"]);
    t.free();
}

// Picks: an index pick resolves to a reference off the evaluated document when it is made or
// its indices change (the command's own references taken as they are); a write that leaves
// it alone keeps the references (an edge the source moved away from is gone, in the
// kernel's words, when it does not find its edge any more). An index the solid has not refuses the command; a source that has not
// built makes the item a stand-in in those words, which builds once a write finds it.
{
    const t = fresh();
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [20, 20, 20] });
    t.run({ op: "fillet", id: 2, source: 1, radius: 2, style: "round" });
    assert.deepStrictEqual([t.node("i2").edges, t.item(2).edgeRefs, t.node("i1").hidden], [[], [], true]);
    t.run({ op: "set", id: 2, edges: [0, 1] });
    const refs = t.node("i2").edges;
    assert.strictEqual(refs.length, 2);
    assert.deepStrictEqual(t.item(2).edgeRefs, refs);
    assert.strictEqual(t.node("i2").meta.forge.edgeRefs, undefined);
    assert.strictEqual(solidNow(t, "i2").faces, 8);
    t.run({ op: "set", id: 2, name: "Rounded", radius: 3 });
    assert.deepStrictEqual(t.node("i2").edges, refs);
    // The source moved: the references stay as they were picked (the same indices picked
    // again too), until the edges picked change.
    t.run({ op: "set", id: 1, transform: { tx: 10, ty: 0, angle: 0, scale: 1 } });
    assert.deepStrictEqual(t.node("i2").edges, refs);
    t.run({ op: "set", id: 2, edges: [0, 1] });
    assert.deepStrictEqual(t.node("i2").edges, refs);
    t.run({ op: "set", id: 2, edges: [0] });
    assert.deepStrictEqual(t.node("i2").edges.map((e) => e.mid), [[0, 0, 0]]);
    assert.strictEqual(t.statusOf("i2").state, "ok");
    // The page's own references are taken as they are.
    const given = [refs[0]];
    t.run({ op: "set", id: 2, edges: [5], edgeRefs: given });
    assert.deepStrictEqual(t.node("i2").edges, given);
    const before = t.nodes();
    assert.throws(() => t.run({ op: "set", id: 2, edges: [0, 40] }), /^Error: edge 40 is not on the solid$/);
    assert.throws(() => t.run({ op: "face", id: 3, from: 1, face: 9 }), /^Error: face 9 is not on the solid$/);
    assert.deepStrictEqual(t.nodes(), before);
    // A source with no solid: a stand-in, built once a write finds the solid.
    t.run({ op: "set", id: 1, dims: [30, 30, -1] });
    t.run({ op: "set", id: 2, edges: [1] });
    assert.deepStrictEqual([t.node("i2").kind, t.node("i2").type], ["value.unresolved", "solid"]);
    assert.match(t.node("i2").why, /^i2: #1 has not been built$/);
    assert.deepStrictEqual([t.item(2).edges, t.item(2).name, t.item(2).radius], [[1], "Rounded", 3]);
    t.run({ op: "set", id: 1, dims: [30, 30, 30] });
    t.run({ op: "set", id: 2, edges: [1] });
    assert.deepStrictEqual([t.node("i2").kind, t.node("i2").edges.length, t.statusOf("i2").state], ["solid.fillet", 1, "ok"]);
    // A shell's face the page kept a reference to: found by it on the body as its verb made it.
    t.run({ op: "primitive", id: 4, kind: "box", plane: "top", dims: [20, 20, 20] });
    t.run({ op: "set", id: 4, place: { offset: [50, 0, 0], turn: [0, 0, 0] } });
    t.run({ op: "shell", id: 5, source: 4, thickness: 1, open: [0], openRefs: [[0, 0, 0, 20, 0, 0, 1, 28.284271247461902]] });
    assert.deepStrictEqual([t.node("i5").open[0].at, t.node("i5").open[0].normal], [[50, 0, 20], [0, 0, 1]]);
    assert.strictEqual(solidNow(t, "i5").faces, 11);
    t.free();
}

// Face items: a press, a refillet, a rechamfer or a remove copies its face item's body and
// reference into its node, so the face picked again reaches it, and the face gone makes it
// a stand-in. A command is refused while a preview or a batch is open, in the kernel's words.
{
    const t = fresh();
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [10, 10, 10] });
    t.run({ op: "face", id: 2, from: 1, face: 1 });
    assert.deepStrictEqual([t.item(2).plane, t.node("i2").solid, t.node("i2").face.normal], ["face:1:1", "i1", [0, 0, 1]]);
    t.run({ op: "press", id: 3, from: 2, height: 2 });
    assert.deepStrictEqual(t.node("i3").face, t.node("i2").face);
    t.run({ op: "set", id: 2, face: 0 });
    assert.deepStrictEqual(t.node("i2").face.normal, [0, 0, -1]);
    assert.deepStrictEqual(t.node("i3").face, t.node("i2").face);
    assert.ok(close(solidNow(t, "i3").bounds, [-5, -5, -2, 5, 5, 10]), JSON.stringify(solidNow(t, "i3").bounds));
    t.run({ op: "delete", ids: [2] });
    assert.deepStrictEqual([t.node("i3").kind, t.node("i3").why], ["value.unresolved", "i3: face #2 is gone"]);
    assert.deepStrictEqual(t.item(3).parts, [2]);
    wasm[K + "document_preview_begin"](t.doc);
    assert.throws(() => t.run({ op: "set", id: 1, dims: [5, 5, 5] }), /^Error: a preview is open$/);
    wasm[K + "document_end_preview"](t.doc);
    wasm[K + "document_batch_begin"](t.doc, "busy");
    assert.throws(() => t.run({ op: "set", id: 1, dims: [5, 5, 5] }), /^Error: a batch is open$/);
    wasm[K + "document_batch_abort"](t.doc);
    t.run({ op: "set", id: 1, dims: [5, 5, 5] });
    assert.strictEqual(t.node("i1").x, 5);
    t.free();
}

// A sketch deleted takes the bodies on it along -- by the item's plane, as the page did: a
// join of two boxes on the sketch (not moved, so no node of it is on the sketch's frame)
// goes too, and nothing stands in for it.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 });
    t.run({ op: "primitive", id: 2, kind: "box", plane: 1, dims: [10, 10, 10] });
    t.run({ op: "primitive", id: 3, kind: "cylinder", plane: 1, dims: [3, 20] });
    t.run({ op: "join", id: 4, parts: [2, 3] });
    assert.deepStrictEqual([t.item(4).plane, t.node("i4").frame], [1, undefined]);
    t.run({ op: "delete", ids: [1] });
    assert.deepStrictEqual(t.model.items(), []);
    assert.deepStrictEqual(t.nodes(), []);
    t.free();
}

// A loft through sections outputs a body; a verb that wants a solid takes it (the reader
// checks what it got): a fillet and a shell on a solid loft build, no cast between. So does a
// fillet of one of its spline edges alone, which the kernel refused before 0.17.
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "rect", plane: "top", shape: { x0: -10, y0: -10, x1: 10, y1: 10 } });
    t.run({ op: "surface", id: 2, loops: [[1]], plane: "top" });
    for (const [s, off, r] of [[3, 10, 6], [5, 20, 8]]) {
        t.run({ op: "sketch", id: s, mode: "offset", base: "top", offset: off });
        t.run({ op: "add", id: s + 1, kind: "rect", plane: s, shape: { x0: -r, y0: -r, x1: r, y1: r } });
    }
    t.run({ op: "surface", id: 7, loops: [[6]], plane: 5 });
    t.run({ op: "surface", id: 8, loops: [[4]], plane: 3 });
    t.run({ op: "lofted", id: 9, from: 2, to: 7, via: [8] });
    assert.strictEqual(t.node("i9").kind, "solid.loft_through");
    t.run({ op: "fillet", id: 10, source: 9, radius: 0.5 });
    t.run({ op: "shell", id: 11, source: 9, thickness: 0.5, open: [0] });
    assert.deepStrictEqual([t.node("i10").solid, t.node("i11").solid], ["i9", "i9"]);
    // Kind and faces only: a loft's spline faces are slow to measure.
    const faces = (id) => {
        const s = wasm[K + "document_result_solid"](t.doc, id);
        try {
            return wasm[K + "face_count"](s);
        } finally {
            wasm[K + "solid_free"](s);
        }
    };
    for (const id of ["i9", "i10", "i11"]) assert.deepStrictEqual([id, t.statusOf(id).state, wasm[K + "document_result_kind"](t.doc, id)], [id, "ok", "solid"]);
    assert.ok(faces("i11") > faces("i9"));
    t.run({ op: "set", id: 10, edges: [0] });
    assert.deepStrictEqual([t.statusOf("i10").state, faces("i10")], ["ok", faces("i9") + 1]);
    {
        const s = wasm[K + "document_result_solid"](t.doc, "i10");
        try {
            const row = Array.from(wasm[K + "manifold"](s));
            assert.strictEqual(row[7], 1, "the fillet closes");
            assert.strictEqual(row[0] - row[1] + row[2], 2, "V - E + F");
        } finally {
            wasm[K + "solid_free"](s);
        }
    }
    t.free();
}

// Place, move, rename, hide: a quick solid moved in its plane only ends in its in-plane
// `solid.transform` as `i<n>`, read back as its move (no transform kept in its meta); each
// drag frame is one `set` on one node and no meta op -- in its plane the `_moved` step (the
// head while nothing is placed), in the world the head; a rename and a hide one field of the
// head. Placed but not turned, the world step has no pivot, so an in-plane drag moves
// nothing else; turned, its pivot follows the move.
{
    const t = fresh();
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [10, 10, 10] });
    const ops = (cmd) => t.run(cmd).op.ops;
    const move = (tx, ty, angle) => ({ op: "set", id: 1, transform: { tx, ty, angle, scale: 1 } });
    const place = (x, rz) => ({ op: "set", id: 1, place: { offset: [x, 0, 0], turn: [0, 0, rz] } });
    t.run(move(3, 0, 0));
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i1_inner", "i1"]);
    assert.deepStrictEqual([t.node("i1").kind, t.node("i1").solid, t.node("i1").by, t.node("i1").turn_in], ["solid.transform", "i1_inner", [3, 0, 0], undefined]);
    assert.strictEqual(t.node("i1").meta.forge.transform, undefined);
    assert.deepStrictEqual(t.item(1).transform, { tx: 3, ty: 0, angle: 0, scale: 1 });
    assert.deepStrictEqual(ops(move(4, 1, 0.25)), [{ op: "set", id: "i1", fields: { by: [4, 1, 0], turn: [0, 0, t.node("i1").turn[2]] } }]);
    assert.deepStrictEqual(t.item(1).transform, { tx: 4, ty: 1, angle: 0.25, scale: 1 });
    assert.strictEqual(t.node("i1").meta.forge.transform, undefined);
    assert.deepStrictEqual(ops(move(5, 1, 0.25)), [{ op: "set", id: "i1", fields: { by: [5, 1, 0] } }]);
    // Placed: the move is `i1_moved`, the world step the head.
    t.run(place(20, 0));
    assert.deepStrictEqual(t.nodes().map((n) => n.id), ["i1_inner", "i1_moved", "i1"]);
    assert.deepStrictEqual([t.node("i1").solid, t.node("i1").pivot, t.node("i1").by], ["i1_moved", undefined, [20, 0, 0]]);
    assert.deepStrictEqual(ops(move(6, 1, 0.25)), [{ op: "set", id: "i1_moved", fields: { by: [6, 1, 0] } }]);
    assert.deepStrictEqual(ops(place(25, 0)), [{ op: "set", id: "i1", fields: { by: [25, 0, 0] } }]);
    assert.deepStrictEqual(ops(place(25, 30)), [{ op: "set", id: "i1", fields: { pivot: [6, 1, 0], turn: [0, 0, 30] } }]);
    assert.deepStrictEqual(ops(place(25, 40)), [{ op: "set", id: "i1", fields: { turn: [0, 0, 40] } }]);
    assert.deepStrictEqual(t.item(1).transform, { tx: 6, ty: 1, angle: 0.25, scale: 1 });
    assert.deepStrictEqual(t.item(1).place, { offset: [25, 0, 0], turn: [0, 0, 40] });
    assert.strictEqual(t.node("i1").meta.forge.transform, undefined);
    // A rename, a hide: one field of the head, no meta op.
    assert.deepStrictEqual(ops({ op: "set", id: 1, name: "Plinth" }), [{ op: "set", id: "i1", fields: { name: "Plinth" } }]);
    assert.deepStrictEqual(ops({ op: "set", id: 1, hidden: true }), [{ op: "set", id: "i1", fields: { hidden: true } }]);
    assert.deepStrictEqual([t.item(1).name, t.item(1).hidden], ["Plinth", true]);
    // Back home: the verb is `i1` again, its name and its hidden flag with it.
    t.run(place(0, 0));
    t.run(move(0, 0, 0));
    assert.deepStrictEqual(t.nodes().map((n) => [n.id, n.kind, n.name, n.hidden]), [["i1", "solid.cuboid", "Plinth", true]]);
    assert.strictEqual(t.statusOf("i1").state, "ok");
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// Copies follow their source: a value a verb's node copies from another item is written
// again by the command that writes that item, in the same batch. A sketch tilted under a
// trimmed curve turns the trim's split direction with it (the trim reads the sketch's frame
// through its curve); a split's curve moved to another plane takes the split's frame along.
// On a kernel with `along` the trim copies nothing: it names its curve's frame, the tilt is
// one write, and even a raw op on the frame turns the split (no copy goes stale).
if (ALONG) {
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "line", plane: "top", shape: { x0: 0, y0: 50, x1: 10, y1: 50 } });
    t.run({ op: "sketch", id: 2, mode: "angle", hinge: 1, tilt: 30 * D });
    t.run({ op: "add", id: 3, kind: "rect", plane: 2, shape: { x0: -20, y0: -20, x1: 20, y1: 20 } });
    t.run({ op: "surface", id: 4, loops: [[3]], plane: 2 });
    t.run({ op: "add", id: 5, kind: "circle", plane: 2, shape: { cx: 3, cy: -2, r: 8 } });
    t.run({ op: "trim", id: 6, sheet: 4, tool: 5 });
    assert.deepStrictEqual([t.node("i6_split").along, t.node("i6_split").direction], [t.node("i5").frame, undefined]);
    const { op } = t.run({ op: "set", id: 2, tilt: 60 * D });
    assert.deepStrictEqual(op.ops.map((o) => [o.op, o.id]), [["set", "i2_frame"]]);
    assert.strictEqual(t.statusOf("i6").state, "ok");
    t.raw({ op: "set", id: "i2_frame", fields: { tilt: 45 * D } });
    assert.strictEqual(t.statusOf("i6").state, "ok");
    t.free();
}
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "line", plane: "top", shape: { x0: 0, y0: 50, x1: 10, y1: 50 } });
    t.run({ op: "sketch", id: 2, mode: "angle", hinge: 1, tilt: 30 * D });
    t.run({ op: "add", id: 3, kind: "rect", plane: 2, shape: { x0: -20, y0: -20, x1: 20, y1: 20 } });
    t.run({ op: "surface", id: 4, loops: [[3]], plane: 2 });
    t.run({ op: "add", id: 5, kind: "circle", plane: 2, shape: { cx: 3, cy: -2, r: 8 } });
    t.run({ op: "trim", id: 6, sheet: 4, tool: 5 });
    if (!ALONG) {
    assert.ok(close(t.node("i6_split").direction, [0, -0.5, Math.sqrt(3) / 2], 1e-12), JSON.stringify(t.node("i6_split").direction));
    const { op } = t.run({ op: "set", id: 2, tilt: 60 * D });
    assert.deepStrictEqual(op.ops.map((o) => [o.op, o.id]), [["set", "i2_frame"], ["set", "i6_split"]]);
    assert.ok(close(t.node("i6_split").direction, [0, -Math.sqrt(3) / 2, 0.5], 1e-12), JSON.stringify(t.node("i6_split").direction));
    assert.strictEqual(t.statusOf("i6").state, "ok");
    // A write that moves nothing it copies writes nothing more.
    assert.deepStrictEqual(t.run({ op: "set", id: 5, shape: { cx: 3, cy: -2, r: 7 } }).op.ops.map((o) => o.id), ["i5"]);
    // Undone, the direction goes back with the tilt: one commit.
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.ok(close(t.node("i6_split").direction, [0, -0.5, Math.sqrt(3) / 2], 1e-12));
    }

    t.run({ op: "primitive", id: 7, kind: "box", plane: "top", dims: [10, 10, 10] });
    t.run({ op: "set", id: 7, place: { offset: [200, 0, 0], turn: [0, 0, 0] } });
    t.run({ op: "add", id: 8, kind: "rect", plane: "top", shape: { x0: 190, y0: -20, x1: 202, y1: 3 } });
    t.run({ op: "split", target: 7, ids: [9, 10], cutter: 8 });
    assert.deepStrictEqual([t.node("i9").frame, t.node("i10").frame], ["xy", "xy"]);
    const before = solidNow(t, "i10");
    const moved = t.run({ op: "set", id: 8, plane: "front" }).op;
    assert.deepStrictEqual(moved.ops.map((o) => [o.op, o.id]), [["set", "i8"], ["set", "i9"], ["set", "i10"]]);
    assert.deepStrictEqual([t.node("i9").frame, t.node("i10").frame], ["xz", "xz"]);
    for (const id of ["i9", "i10"]) assert.strictEqual(t.statusOf(id).state, "ok", id);
    const after = solidNow(t, "i10");
    assert.ok(!close(after.bounds, before.bounds), JSON.stringify([before.bounds, after.bounds]));
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// A version-1 file's items (`state`) are refused in words, the document untouched; an
// unknown command and a bad id are refused as the page refused them.
{
    const t = fresh();
    const before = t.revision();
    assert.throws(() => t.run({ op: "state", items: [], counters: { line: 1 } }), /^Error: state: a version-1 forge file's items are not loaded; open a document$/);
    assert.deepStrictEqual([t.revision(), t.meta()], [before, null]);
    assert.throws(() => t.run({ op: "frobnicate" }), /^Error: unknown command frobnicate$/);
    assert.throws(() => t.run({ op: "add", id: -1 }), /add: `id` is not an id/);
    assert.throws(() => t.run({ op: "join", id: 1, parts: [7] }), /^Error: join: item 7 is not there$/);
    assert.throws(() => sketchFillet(wasm, [{ kind: "line", shape: { x0: 0, y0: 0, x1: 1, y1: 0 } }, { kind: "line", shape: { x0: 5, y0: 5, x1: 6, y1: 5 } }], 1), /do not meet/);
    t.free();
}

// A sketch's curves solved the way the page solves them (its session, built from the curve
// items and the stored records, then written back): each curve's shape by id.
function solvedSketch(t, s, edit = (m) => solveModel(wasm, m)) {
    const items = pageItems(t.model);
    const sketch = items.find((c) => c.id === s);
    const curves = items.filter((c) => c.plane === s && c.shape !== undefined);
    const m = buildModel(wasm, sketch, curves);
    assert.deepStrictEqual([m.stale, m.refused], [[], []], "every record applies");
    edit(m);
    const moved = new Map(writeBack(wasm, m, new Map(curves.map((c) => [c.id, c]))).map((x) => [x.id, x.shape]));
    freeModel(wasm, m);
    return new Map(curves.map((c) => [c.id, moved.get(c.id) ?? c.shape]));
}
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
// A refused command: its words, and the document as it was.
function refused(t, cmd, words) {
    const before = JSON.stringify(t.nodes()), rev = t.revision();
    assert.throws(() => t.run(cmd), (e) => e instanceof Error && words.test(e.message), JSON.stringify(cmd));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.strictEqual(t.revision(), rev);
}

// sketch_pattern, circular about the sketch origin: the copies and the two construction step
// lines as curve items on the sketch, the session's holds as records (ROTATED, the step lines'
// equal length, a driving angle), the first step line's start fixed as the origin. The
// source's radius and the angle record drive every copy; undo takes it back whole.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    const before = JSON.stringify(t.nodes());
    t.run({ op: "sketch_pattern", sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [3, 4, 5, 6, 7, 8, 9] });
    const copies = [3, 4, 5, 6, 7].map((n) => t.item(n));
    assert.deepStrictEqual(copies.map((c) => [c.kind, c.plane, c.name]), [3, 4, 5, 6, 7].map((n) => ["circle", 1, `Circle ${n - 1}`]));
    copies.forEach((c, i) => {
        const a = Math.PI / 3 * (i + 1);
        assert.ok(near(c.shape.cx, 10 * Math.cos(a)) && near(c.shape.cy, 10 * Math.sin(a)) && near(c.shape.r, 3), JSON.stringify(c.shape));
    });
    const steps = [8, 9].map((n) => t.item(n));
    assert.deepStrictEqual(steps.map((c) => [c.kind, c.construction]), [["line", true], ["line", true]]);
    assert.ok(near(steps[0].shape.x0, 0) && near(steps[0].shape.y0, 0) && near(steps[0].shape.x1, 10) && near(steps[0].shape.y1, 0), JSON.stringify(steps[0].shape));
    assert.strictEqual(t.meta().nextId, 10);
    const records = t.item(1).constraints;
    const kinds = records.map((k) => k.kind);
    assert.strictEqual(kinds.filter((k) => k === "rotated").length, 4, JSON.stringify(kinds));
    const angle = records.filter((k) => k.kind === "angle");
    assert.strictEqual(angle.length, 1);
    assert.ok(near(angle[0].value, Math.PI / 3) && angle[0].driving === true);
    assert.ok(records.some((k) => k.kind === "fix" && k.refs[0].curve === 8 && k.refs[0].at === "start"), "the origin is the first step line's start, fixed");
    assert.deepStrictEqual(records.map((k) => k.id), records.map((_, i) => i + 1));
    // the sketch as stored solves where the pattern put it
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    // the source's radius typed as 4 drives every copy (the page's typed radius: a driving
    // radius held while its centre is pinned where it is, as forge.js's typed shape edit does)
    const grown = solvedSketch(t, 1, (m) => {
        assert.ok(addConstraint(wasm, m, { id: 999, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 4, driving: true }).ok);
        dragModel(wasm, m, [{ curve: 2, at: "centre", x: 10, y: 0 }]);
        removeConstraint(wasm, m, 999);
    });
    for (const n of [2, 3, 4, 5, 6, 7]) assert.ok(near(grown.get(n).r, 4), `#${n} r ${grown.get(n).r}`);
    // the angle record re-spaces them
    // (the page's dimension edit: `setValue` on the session, forge.js `editDimension`)
    const spaced = solvedSketch(t, 1, (m) => assert.ok(setValue(wasm, m, angle[0].id, Math.PI / 6).ok));
    const polar = [2, 3, 4, 5, 6, 7].map((n) => [Math.hypot(spaced.get(n).cx, spaced.get(n).cy), Math.atan2(spaced.get(n).cy, spaced.get(n).cx)]);
    polar.forEach(([r, a], i) => {
        assert.ok(near(r, polar[0][0], 1e-7), `#${i + 2} at radius ${r}`);
        if (i) assert.ok(near(Math.cos(a - polar[i - 1][1]), Math.cos(Math.PI / 6), 1e-7) && Math.sin(a - polar[i - 1][1]) > 0, `#${i + 2} turned ${(a - polar[i - 1][1]) * 180 / Math.PI}`);
    });
    // undo: the document as it was before the pattern, node for node
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// sketch_pattern, circular about a picked point (another circle's centre), part of a turn:
// both ends occupied (step = angle / (count - 1))
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 5, cy: 5, r: 1 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 10, y0: 5, x1: 12, y1: 5 } });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [3], type: "circular", centre: { curve: 2, at: "centre" }, count: 3, angle: Math.PI, copies: [4, 5, 6, 7] });
    const [a, b] = [t.item(4).shape, t.item(5).shape];
    assert.ok(near(a.x0, 5) && near(a.y0, 10) && near(a.x1, 5) && near(a.y1, 12), JSON.stringify(a));
    assert.ok(near(b.x0, 0) && near(b.y0, 5) && near(b.x1, -2) && near(b.y1, 5), JSON.stringify(b));
    assert.ok(t.item(1).constraints.some((k) => k.kind === "coincident" && k.refs.some((r) => r.curve === 2 && r.at === "centre")), "the step lines start on the picked centre");
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    t.free();
}

// sketch_pattern, rectangular: a line on a 3 x 2 grid, held by TRANSLATED records and the
// step dimensions; a rectangle copied stays a rectangle
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 2, y1: 1 } });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [2], type: "rectangular", d1: [1, 0], count1: 3, spacing1: 5, d2: [0, 1], count2: 2, spacing2: 4, copies: [3, 4, 5, 6, 7] });
    [[5, 0], [10, 0], [0, 4], [5, 4], [10, 4]].forEach(([dx, dy], i) => {
        const s = t.item(3 + i).shape;
        assert.ok(near(s.x0, dx) && near(s.y0, dy) && near(s.x1, 2 + dx) && near(s.y1, 1 + dy), `#${3 + i} ${JSON.stringify(s)}`);
    });
    assert.ok(t.item(1).constraints.some((k) => k.kind === "translated"));
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    t.run({ op: "add", id: 8, kind: "rect", plane: 1, shape: { x0: 20, y0: 0, x1: 24, y1: 2 } });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [8], type: "rectangular", d1: [0, 1], count1: 2, spacing1: 3, count2: 1, copies: [9] });
    assert.deepStrictEqual([t.item(9).kind, t.item(9).shape].map((v) => JSON.stringify(v)), ['"rect"', JSON.stringify({ x0: 20, y0: 3, x1: 24, y1: 5 })]);
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    // turned, a rectangle is a closed polyline
    t.run({ op: "sketch_pattern", sketch: 1, ids: [8], type: "circular", centre: null, count: 4, angle: 2 * Math.PI, copies: [10, 11, 12, 13, 14] });
    assert.strictEqual(t.item(10).kind, "polyline");
    assert.ok(close(t.item(10).shape.points, [[0, 20], [0, 24], [-2, 24], [-2, 20]], 1e-9), JSON.stringify(t.item(10).shape));
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    t.free();
}

// sketch_pattern refusals: each in the command's words, the document untouched
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "sketch", id: 3, mode: "offset", base: "front", offset: 0 });
    t.run({ op: "add", id: 4, kind: "circle", plane: 3, shape: { cx: 10, cy: 0, r: 3 } });
    const circ = { op: "sketch_pattern", sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [10, 11, 12, 13, 14, 15, 16] };
    refused(t, { ...circ, ids: [] }, /^sketch_pattern: nothing to pattern/);
    refused(t, { ...circ, ids: [2, 4] }, /^sketch_pattern: #4 is not a curve on sketch #1/);
    refused(t, { ...circ, count: 1 }, /^sketch_pattern: `count` must be/);
    refused(t, { ...circ, angle: 0 }, /^sketch_pattern: the angle must be/);
    refused(t, { ...circ, angle: 400 * D }, /^sketch_pattern: the angle must be/);
    refused(t, { op: "sketch_pattern", sketch: 1, ids: [2], type: "rectangular", d1: [0, 0], count1: 3, spacing1: 5, count2: 1, copies: [10, 11] }, /^sketch_pattern: a zero direction/);
    t.free();
}

// sketch_copy, the tutorial's top plate: Sketch 1 (a hexagon r 104, a hole patterned six
// times about the origin, a rectangle) copied to offset 36 in one command. The copy's frame
// is 36 over Top; its curves have the source's 2D shapes. Then the copy's polygon typed to
// r 92 and its source hole to r 9 (the page's typed radius): the six holes on the copy are
// r 9, the source keeps r 104 / r 11. Undo takes the copy back, node for node.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 80, cy: 0, r: 11 } });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [3], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8, 9, 10] });
    t.run({ op: "add", id: 11, kind: "rect", plane: 1, shape: { x0: -20, y0: -10, x1: 20, y1: 10 } });
    const before = JSON.stringify(t.nodes());
    const src = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const copies = src.map((n) => n + 11);
    const r = t.run({ op: "sketch_copy", sketch: 1, id: 12, copies, offset: 36 });
    assert.strictEqual(r.skipped, 0);
    assert.strictEqual(r.op.message, "forge: sketch_copy");
    assert.deepStrictEqual(t.node("i12_frame"), { id: "i12_frame", kind: "frame.offset", base: "xy", offset: 36 });
    assert.deepStrictEqual([t.item(12).name, t.item(12).mode, t.item(12).base, t.item(12).offset], ["Sketch 2", "offset", "top", 36]);
    src.forEach((n, k) => {
        const [a, b] = [t.item(n), t.item(copies[k])];
        assert.deepStrictEqual([b.kind, b.plane, b.construction], [a.kind, 12, a.construction], `#${copies[k]}`);
        assert.ok(close(b.shape, a.shape, 1e-12), `#${copies[k]} ${JSON.stringify(b.shape)}`);
    });
    assert.strictEqual(t.statusOf("i12").state, "ok");
    t.run({ op: "set", id: 13, shape: { ...t.item(13).shape, r: 92 } });
    const holes = solvedSketch(t, 12, (m) => {
        assert.ok(addConstraint(wasm, m, { id: 999, kind: "radius", refs: [{ curve: 14, at: "curve" }], value: 9, driving: true }).ok);
        dragModel(wasm, m, [{ curve: 14, at: "centre", x: 80, y: 0 }]);
        removeConstraint(wasm, m, 999);
    });
    for (const n of [14, 15, 16, 17, 18, 19]) assert.ok(near(holes.get(n).r, 9), `#${n} r ${holes.get(n).r}`);
    assert.strictEqual(t.item(13).shape.r, 92);
    assert.strictEqual(t.item(2).shape.r, 104);
    const kept = solvedSketch(t, 1);
    for (const n of [3, 4, 5, 6, 7, 8]) assert.ok(near(kept.get(n).r, 11), `#${n} on the source moved`);
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// sketch_copy to another base: the same 2D shapes, the frame on Front (the offset left out
// is the source's).
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 3, cy: 4, r: 2 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 6, y1: 1 } });
    t.run({ op: "sketch_copy", sketch: 1, id: 4, copies: [5, 6], base: "front" });
    assert.deepStrictEqual(t.node("i4_frame"), { id: "i4_frame", kind: "frame.offset", base: "xz", offset: 5 });
    assert.deepStrictEqual([[5, 2], [6, 3]].map(([b, a]) => close(t.item(b).shape, t.item(a).shape, 1e-12) && t.item(b).plane === 4), [true, true]);
    t.free();
}

// sketch_copy of a hidden sketch (as a body's profile hides it and its curves) is shown,
// its curves too; on a shown sketch, a curve hidden by its own eye stays hidden on the copy.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 3, cy: 4, r: 2 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 6, y1: 1 } });
    t.run({ op: "edit", items: [{ id: 1, hidden: true }, { id: 2, hidden: true }, { id: 3, hidden: true }] });
    t.run({ op: "sketch_copy", sketch: 1, id: 4, copies: [5, 6], offset: 36 });
    assert.deepStrictEqual([4, 5, 6].map((n) => !!t.item(n).hidden), [false, false, false]);
    assert.deepStrictEqual([1, 2, 3].map((n) => !!t.item(n).hidden), [true, true, true]);
    t.run({ op: "set", id: 4, hidden: false });
    t.run({ op: "set", id: 6, hidden: true });
    t.run({ op: "sketch_copy", sketch: 4, id: 7, copies: [8, 9], offset: 50 });
    assert.deepStrictEqual([7, 8, 9].map((n) => !!t.item(n).hidden), [false, false, true]);
    t.free();
}

// sketch_copy of a sketch on a body's face to an offset plane: the curves are kept, the face
// and its reference are not, and nothing is skipped.
{
    const t = fresh();
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [10, 10, 10] });
    t.run({ op: "sketch", id: 2, mode: "face", face: { body: 1, index: 0 } });
    assert.strictEqual(t.node("i2_frame").kind, "frame.on_face");
    t.run({ op: "add", id: 3, kind: "circle", plane: 2, shape: { cx: 1, cy: 1, r: 2 } });
    const r = t.run({ op: "sketch_copy", sketch: 2, id: 4, copies: [5], mode: "offset", base: "top", offset: 20 });
    assert.strictEqual(r.skipped, 0);
    const c = t.item(4);
    assert.deepStrictEqual([c.mode, c.base, c.offset, c.face, c.faceRefs], ["offset", "top", 20, null, undefined]);
    assert.deepStrictEqual(t.node("i4_frame"), { id: "i4_frame", kind: "frame.offset", base: "xy", offset: 20 });
    assert.deepStrictEqual([t.item(5).kind, t.item(5).plane, t.item(5).shape], ["circle", 4, { cx: 1, cy: 1, r: 2 }]);
    t.free();
}

// sketch_copy refusals: in the command's words, the document untouched
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 1 } });
    refused(t, { op: "sketch_copy", sketch: 2, id: 3, copies: [4], offset: 10 }, /^sketch_copy: #2 is not a sketch$/);
    refused(t, { op: "sketch_copy", sketch: 9, id: 3, copies: [4], offset: 10 }, /^sketch_copy: #9 is not a sketch$/);
    refused(t, { op: "sketch_copy", sketch: 1, id: 3, copies: [4], mode: "face" }, /^sketch_copy: a face plane needs a face$/);
    refused(t, { op: "sketch_copy", sketch: 1, id: 3, copies: [], offset: 10 }, /^sketch_copy: fewer `copies` ids than curves on #1$/);
    t.free();
}

// duplicate of a patterned sketch: the six circles and two step lines on the copy, the
// pattern's records remapped, so the copy's source circle typed to r 4 drives its five
// copies; the source sketch is untouched.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [3, 4, 5, 6, 7, 8, 9] });
    t.run({ op: "duplicate", ids: [1], copies: [10, 11, 12, 13, 14, 15, 16, 17, 18] });
    const on = (s) => pageItems(t.model).filter((c) => c.plane === s);
    assert.deepStrictEqual(on(10).map((c) => [c.kind, c.construction === true]), [...Array(6).fill(["circle", false]), ["line", true], ["line", true]]);
    const src = t.item(1).constraints, copy = t.item(10).constraints;
    const map = new Map([2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, n + 9]));
    assert.deepStrictEqual(copy, src.map((k) => ({ ...k, refs: k.refs.map((r) => ({ ...r, curve: map.get(r.curve) })) })));
    assert.strictEqual(copy.filter((k) => k.kind === "rotated").length, 4);
    const grown = solvedSketch(t, 10, (m) => {
        assert.ok(addConstraint(wasm, m, { id: 999, kind: "radius", refs: [{ curve: 11, at: "curve" }], value: 4, driving: true }).ok);
        dragModel(wasm, m, [{ curve: 11, at: "centre", x: 10, y: 0 }]);
        removeConstraint(wasm, m, 999);
    });
    for (const n of [11, 12, 13, 14, 15, 16]) assert.ok(near(grown.get(n).r, 4), `#${n} r ${grown.get(n).r}`);
    const kept = solvedSketch(t, 1);
    for (const n of [2, 3, 4, 5, 6, 7]) assert.ok(near(t.item(n).shape.r, 3) && near(kept.get(n).r, 3), `#${n} on the source moved`);
    t.free();
}

// sketch_mirror: a right triangle's two free sides mirrored across its vertical side. The
// points on the line are not copied: each copy's end there is a `coincident` record onto
// its source's; the free corner is reflected exactly and held by a `symmetric` record.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 0, y1: 5 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 5, x1: 4, y1: 0 } });
    t.run({ op: "add", id: 4, kind: "line", plane: 1, shape: { x0: 4, y0: 0, x1: 0, y1: 0 } });
    const before = JSON.stringify(t.nodes());
    t.run({ op: "sketch_mirror", sketch: 1, ids: [3, 4], line: 2, copies: [5, 6] });
    assert.deepStrictEqual([t.item(5).kind, t.item(6).kind], ["line", "line"]);
    assert.deepStrictEqual(t.item(5).shape, { x0: 0, y0: 5, x1: -4, y1: 0 });
    assert.deepStrictEqual(t.item(6).shape, { x0: -4, y0: 0, x1: 0, y1: 0 });
    assert.deepStrictEqual(t.model.items().map((i) => i.id), [1, 2, 3, 4, 5, 6]);
    const records = t.item(1).constraints;
    const has = (kind, a, b) => records.some((k) => k.kind === kind && k.refs.length >= 2
        && ((k.refs[0].curve === a.curve && k.refs[0].at === a.at && k.refs[1].curve === b.curve && k.refs[1].at === b.at)
            || (k.refs[1].curve === a.curve && k.refs[1].at === a.at && k.refs[0].curve === b.curve && k.refs[0].at === b.at)));
    assert.ok(has("coincident", { curve: 5, at: "start" }, { curve: 3, at: "start" }), JSON.stringify(records));
    assert.ok(has("coincident", { curve: 6, at: "end" }, { curve: 4, at: "end" }), JSON.stringify(records));
    assert.ok(records.some((k) => k.kind === "symmetric" && k.refs[2].curve === 2 && k.refs[2].at === "curve"), JSON.stringify(records));
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    // the free corner dragged: its mirror follows
    const dragged = solvedSketch(t, 1, (m) => dragModel(wasm, m, [{ curve: 3, at: "end", x: 6, y: 1 }]));
    {
        // reflected across the line where the solve left it
        const L = dragged.get(2), [px, py] = [dragged.get(3).x1, dragged.get(3).y1];
        const [ux, uy] = [L.x1 - L.x0, L.y1 - L.y0], u = Math.hypot(ux, uy);
        const along = ((px - L.x0) * ux + (py - L.y0) * uy) / (u * u);
        const [fx, fy] = [L.x0 + along * ux, L.y0 + along * uy];
        assert.ok(near(dragged.get(5).x1, 2 * fx - px, 1e-7) && near(dragged.get(5).y1, 2 * fy - py, 1e-7), JSON.stringify([...dragged]));
    }
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    t.free();
}

// sketch_mirror of a circle: its copy held to its radius (`equal_radius`), so a typed radius
// on the source moves the copy too; an arc mirrored runs the other way round
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: -10, x1: 0, y1: 10 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 5, cy: 2, r: 1.5 } });
    t.run({ op: "add", id: 4, kind: "arc", plane: 1, shape: { x0: 8, y0: 0, xm: 9, ym: 1, x1: 10, y1: 0 } });
    t.run({ op: "sketch_mirror", sketch: 1, ids: [3, 4], line: 2, copies: [5, 6] });
    assert.ok(close(t.item(5).shape, { cx: -5, cy: 2, r: 1.5 }, 1e-12), JSON.stringify(t.item(5).shape));
    assert.ok(close(t.item(6).shape, { x0: -8, y0: 0, xm: -9, ym: 1, x1: -10, y1: 0 }, 1e-9), JSON.stringify(t.item(6).shape));
    assert.ok(t.item(1).constraints.some((k) => k.kind === "equal_radius" && k.refs.some((r) => r.curve === 3) && k.refs.some((r) => r.curve === 5)));
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    const grown = solvedSketch(t, 1, (m) => {
        assert.ok(addConstraint(wasm, m, { id: 999, kind: "radius", refs: [{ curve: 3, at: "curve" }], value: 2.5, driving: true }).ok);
        dragModel(wasm, m, [{ curve: 3, at: "centre", x: 5, y: 2 }]);
        removeConstraint(wasm, m, 999);
    });
    assert.ok(near(grown.get(3).r, 2.5) && near(grown.get(5).r, 2.5), JSON.stringify([grown.get(3), grown.get(5)]));
    t.free();
}

// sketch_mirror: an open polyline with both ends on a construction line closes onto its
// mirror -- the session's profiles hold one loop
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: -10, x1: 0, y1: 10 } });
    t.run({ op: "set", id: 2, construction: true });
    t.run({ op: "add", id: 3, kind: "polyline", plane: 1, shape: { points: [[0, 5], [4, 2], [4, -2], [0, -5]], closed: false } });
    t.run({ op: "sketch_mirror", sketch: 1, ids: [3], line: 2, copies: [4] });
    assert.ok(close(t.item(4).shape.points, [[0, 5], [-4, 2], [-4, -2], [0, -5]], 1e-12), JSON.stringify(t.item(4).shape));
    const items = pageItems(t.model);
    const m = buildModel(wasm, items.find((c) => c.id === 1), items.filter((c) => c.plane === 1 && c.shape !== undefined));
    assert.deepStrictEqual([m.stale, m.refused], [[], []]);
    solveModel(wasm, m);
    const loops = wasm[K + "sketch_profiles"](m.h, 0);
    assert.strictEqual(wasm[K + "profile_list_count"](loops), 1);
    wasm[K + "profile_list_free"](loops);
    freeModel(wasm, m);
    t.free();
}

// sketch_mirror refusals
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: -10, x1: 0, y1: 10 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 5, cy: 2, r: 1.5 } });
    refused(t, { op: "sketch_mirror", sketch: 1, ids: [2], line: 3, copies: [9] }, /^sketch_mirror: `line` is not a line/);
    refused(t, { op: "sketch_mirror", sketch: 1, ids: [2, 3], line: 2, copies: [9, 10] }, /^sketch_mirror: the line is among/);
    refused(t, { op: "sketch_mirror", sketch: 1, ids: [], line: 2, copies: [] }, /^sketch_mirror: nothing to mirror/);
    t.free();
}

// sketch_mirror of a polygon: its vertices go round the other way, so copy vertex k is the
// mirror of source vertex -k; the stored records re-solve to where the mirror put it
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: -10, x1: 0, y1: 10 } });
    t.run({ op: "add", id: 3, kind: "polygon", plane: 1, shape: { cx: 5, cy: -5, r: 2, sides: 5, angle: 10 * D } });
    t.run({ op: "sketch_mirror", sketch: 1, ids: [3], line: 2, copies: [4] });
    assert.ok(close(t.item(4).shape, { cx: -5, cy: -5, r: 2, sides: 5, angle: 170 * D }, 1e-9), JSON.stringify(t.item(4).shape));
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    t.free();
}

// A box's bounds turned `deg` about the world Z through the origin: the box of its eight
// corners turned (exact for a box).
function turnedBounds(b, deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const xs = [], ys = [];
    for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) { xs.push(c * x - s * y); ys.push(s * x + c * y); }
    return [Math.min(...xs), Math.min(...ys), b[2], Math.max(...xs), Math.max(...ys), b[5]];
}
const BOX_AT = (id, s, x, y) => [{ op: "primitive", id, kind: "box", plane: "top", dims: [s, s, s] }, { op: "set", id, place: { offset: [x, y, 0], turn: [0, 0, 0] } }];

// pattern of bodies, circular about Z: one group item (kind `pattern`, no parts: the sources
// stay tips) whose head `i<id>` is `solid.pattern` over `i<id>_at` `placements.circular`, and
// one instance item per (placement >= 1, source), instance-major, each `solid.nth` of the
// list, named "<source> <p+1>". An edit of a source flows into its instances; a `set` of
// the group's count re-makes the instances in one command; undo takes it all back.
{
    const t = fresh();
    for (const c of [...BOX_AT(1, 4, 20, 0), ...BOX_AT(2, 2, 30, 5)]) t.run(c);
    const before = JSON.stringify(t.nodes());
    const ids = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
    t.run({ op: "pattern", id: 3, sources: [1, 2], type: "circular", axis: "z", count: 6, instances: ids });
    assert.deepStrictEqual(t.node("i3_at"), { id: "i3_at", kind: "placements.circular", axis: "xy", count: 6 });
    assert.deepStrictEqual([t.node("i3").kind, t.node("i3").solids, t.node("i3").placements, t.node("i3").combine], ["solid.pattern", ["i1", "i2"], "i3_at", "separate"]);
    const g = t.item(3);
    assert.deepStrictEqual([g.kind, g.name, g.sources, g.type, g.axis, g.count, g.instances, g.parts], ["pattern", "Pattern 1", [1, 2], "circular", "z", 6, ids, undefined]);
    assert.deepStrictEqual(t.model.items().filter((i) => i.kind === "instance").map((i) => i.id), ids);
    assert.ok(!isBody(t.model.item(3)) && isBody(t.model.item(4)));
    assert.deepStrictEqual(ids.map((n) => t.item(n).name), ["Box 1 2", "Box 2 2", "Box 1 3", "Box 2 3", "Box 1 4", "Box 2 4", "Box 1 5", "Box 2 5", "Box 1 6", "Box 2 6"]);
    assert.deepStrictEqual(ids.map((n) => [t.node(`i${n}`).kind, t.node(`i${n}`).list, t.node(`i${n}`).index]), ids.map((_, k) => ["solid.nth", "i3", k + 2]));
    assert.deepStrictEqual([t.item(7).pattern, t.item(7).index, t.item(7).source, t.item(7).kind, t.item(7).parts], [3, 5, 2, "instance", []]);
    assert.ok(!t.item(1).hidden && !t.item(2).hidden, "the sources are not consumed");
    const b1 = solidNow(t, "i1"), b2 = solidNow(t, "i2");
    ids.forEach((n, k) => assert.ok(close(solidOf(t.doc, `i${n}`).volume, k % 2 ? 8 : 64, 1e-9), `#${n} ${solidOf(t.doc, `i${n}`).volume}`));
    // (p = 2, s = 1): box 2 turned 120 degrees
    assert.ok(close(solidOf(t.doc, "i7").bounds, turnedBounds(b2.bounds, 120), 1e-3), JSON.stringify([solidOf(t.doc, "i7").bounds, turnedBounds(b2.bounds, 120)]));
    assert.ok(close(solidOf(t.doc, "i4").bounds, turnedBounds(b1.bounds, 60), 1e-3));
    // the source's size: every instance of it follows
    t.run({ op: "set", id: 1, dims: [5, 5, 5] });
    for (const n of [4, 6, 8, 10, 12]) assert.ok(close(solidNow(t, `i${n}`).volume, 125, 1e-9), `#${n}`);
    // the count set to 4: the group and its instances re-made in one command
    const rev = t.revision();
    t.run({ op: "set", id: 3, count: 4 });
    assert.strictEqual(t.revision(), rev + 1);
    assert.strictEqual(t.node("i3_at").count, 4);
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6, 7, 8, 9]);
    assert.deepStrictEqual(t.model.items().filter((i) => i.kind === "instance").map((i) => [i.id, i.name]), [[4, "Box 1 2"], [5, "Box 2 2"], [6, "Box 1 3"], [7, "Box 2 3"], [8, "Box 1 4"], [9, "Box 2 4"]]);
    for (const n of [10, 11, 12, 13]) assert.strictEqual(t.node(`i${n}`), undefined);
    assert.ok(close(solidNow(t, "i7").bounds, turnedBounds(b2.bounds, 180), 1e-3));
    // up again: the command names the new ids
    t.run({ op: "set", id: 3, count: 5, instances: [4, 5, 6, 7, 8, 9, 14, 15] });
    assert.deepStrictEqual(t.model.items().filter((i) => i.kind === "instance").map((i) => i.id), [4, 5, 6, 7, 8, 9, 14, 15]);
    assert.strictEqual(t.meta().nextId, 16);
    // too few ids: refused, nothing written
    refused(t, { op: "set", id: 3, count: 7 }, /^pattern: fewer `instances` ids than instances/);
    // undo, back to before the pattern (the three sets, then the pattern)
    for (let k = 0; k < 4; k++) t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// skip: the skipped placement is absent, the rest named in order; rectangular and along a
// sketch line (its `curve.as_nurbs` the path) once each; an axis picked off geometry is
// numbers; the pattern round-trips through a save and a load (the same page items).
{
    const t = fresh();
    for (const c of BOX_AT(1, 2, 10, 0)) t.run(c);
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", count: 6, skip: [2], instances: [3, 4, 5, 6, 7] });
    assert.deepStrictEqual(t.node("i2_at").skip, [2]);
    assert.deepStrictEqual(t.item(2).instances, [3, 4, 5, 6]);
    assert.deepStrictEqual([3, 4, 5, 6].map((n) => [t.item(n).name, t.item(n).index]), [["Box 1 2", 1], ["Box 1 3", 2], ["Box 1 4", 3], ["Box 1 5", 4]]);
    const b = solidNow(t, "i1").bounds;
    // index 2 (120 degrees) skipped: the second instance is the one at 180
    assert.ok(close(solidOf(t.doc, "i4").bounds, turnedBounds(b, 180), 1e-3), JSON.stringify(solidOf(t.doc, "i4").bounds));
    t.run({ op: "pattern", id: 8, sources: [1], type: "rectangular", d1: "x", count1: 3, spacing1: 5, d2: [0, 1, 0], count2: 2, spacing2: 7, instances: [9, 10, 11, 12, 13] });
    assert.deepStrictEqual(t.node("i8_at"), { id: "i8_at", kind: "placements.rectangular", direction1: [1, 0, 0], count1: 3, spacing1: 5, direction2: [0, 1, 0], count2: 2, spacing2: 7 });
    [[5, 0], [10, 0], [0, 7], [5, 7], [10, 7]].forEach(([dx, dy], k) => {
        const got = solidNow(t, `i${9 + k}`).bounds;
        assert.ok(close(got, [b[0] + dx, b[1] + dy, b[2], b[3] + dx, b[4] + dy, b[5]], 1e-6), `#${9 + k} ${JSON.stringify(got)}`);
    });
    t.run({ op: "sketch", id: 14, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 15, kind: "line", plane: 14, shape: { x0: 0, y0: 0, x1: 0, y1: 30 } });
    t.run({ op: "pattern", id: 16, sources: [1], type: "along", path: 15, count: 4, instances: [17, 18, 19] });
    assert.deepStrictEqual(t.node("i16_path"), { id: "i16_path", kind: "curve.as_nurbs", curve: "i15" });
    assert.deepStrictEqual(t.node("i16_at"), { id: "i16_at", kind: "placements.along", path: "i16_path", count: 4 });
    [10, 20, 30].forEach((dy, k) => {
        const got = solidNow(t, `i${17 + k}`).bounds;
        assert.ok(close(got, [b[0], b[1] + dy, b[2], b[3], b[4] + dy, b[5]], 1e-6), `#${17 + k} ${JSON.stringify(got)}`);
    });
    assert.deepStrictEqual([t.item(16).path, t.item(16).type, t.item(16).count], [15, "along", 4]);
    // the axis picked off geometry: numbers, a `frame.at` helper (and Y, the world's, the same)
    t.run({ op: "pattern", id: 20, sources: [1], type: "circular", axis: { origin: [10, 0, 0], dir: [0, 0, 1] }, count: 2, angle: Math.PI, instances: [21] });
    assert.deepStrictEqual(t.node("i20_axis"), { id: "i20_axis", kind: "frame.at", origin: [10, 0, 0], normal: [0, 0, 1] });
    assert.strictEqual(t.node("i20_at").axis, "i20_axis");
    assert.deepStrictEqual(t.item(20).axis, { origin: [10, 0, 0], dir: [0, 0, 1] });
    assert.ok(close(solidNow(t, "i21").bounds, b, 1e-6), "a box centred on the axis turned half a turn is where it was");
    t.run({ op: "pattern", id: 22, sources: [1], type: "circular", axis: "y", count: 4, instances: [23, 24, 25] });
    assert.deepStrictEqual(t.node("i22_axis"), { id: "i22_axis", kind: "frame.at", origin: [0, 0, 0], normal: [0, 1, 0] });
    assert.strictEqual(t.item(22).axis, "y");
    // a quarter turn about +Y takes +X to -Z
    assert.ok(close(solidNow(t, "i23").bounds, [b[2], b[1], -b[3], b[5], b[4], -b[0]], 1e-6), JSON.stringify(solidOf(t.doc, "i23").bounds));
    t.run({ op: "pattern", id: 26, sources: [1], type: "circular", axis: "x", count: 2, instances: [27] });
    assert.strictEqual(t.node("i26_at").axis, "yz");
    // a save, a load: the same page items
    const items = pageItems(t.model);
    const text = wasm[K + "document_save"](t.doc);
    const again = wasm[K + "document_load"](text);
    assert.deepStrictEqual(pageItems(new Model(wasm, again)), items);
    wasm[K + "document_free"](again);
    t.free();
}

// pattern refusals: in the command's words, the document untouched
{
    const t = fresh();
    for (const c of BOX_AT(1, 2, 10, 0)) t.run(c);
    t.run({ op: "sketch", id: 2, mode: "offset", base: "top", offset: 0 });
    refused(t, { op: "pattern", id: 3, sources: [], type: "circular", count: 6, instances: [4, 5, 6, 7, 8] }, /^pattern: nothing to pattern/);
    refused(t, { op: "pattern", id: 3, sources: [1], type: "circular", count: 1, instances: [4] }, /^pattern: `count` must be a whole number, 2 or more/);
    refused(t, { op: "pattern", id: 3, sources: [1], type: "along", path: 2, count: 3, instances: [4, 5] }, /^pattern: the path is not a curve/);
    refused(t, { op: "pattern", id: 3, sources: [2], type: "circular", count: 3, instances: [4, 5] }, /^pattern: #2 is not a body/);
    refused(t, { op: "pattern", id: 3, sources: [1], type: "circular", count: 3, skip: [0], instances: [4, 5] }, /^pattern: the original \(instance 0\) cannot be skipped/);
    t.free();
}

// A pattern group deleted takes its instances along; a source deleted leaves the group and
// its instances standing, failed (the group a stand-in, the instances blocked by it).
{
    const t = fresh();
    for (const c of BOX_AT(1, 2, 10, 0)) t.run(c);
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", count: 3, instances: [3, 4] });
    t.run({ op: "delete", ids: [2] });
    assert.deepStrictEqual(t.model.items().map((i) => [i.id, i.kind]), [[1, "box"]]);
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    t.run({ op: "delete", ids: [1] });
    assert.deepStrictEqual(t.model.items().map((i) => [i.id, i.kind]), [[2, "pattern"], [3, "instance"], [4, "instance"]]);
    assert.deepStrictEqual([t.statusOf("i2").state, t.statusOf("i3").state, t.statusOf("i3").by], ["error", "blocked", "i2"]);
    t.free();
}

// A plate with an off-centre hole cut (a cylinder at x 10 through a 40 x 40 x 4 plate).
const PLATE = [
    { op: "primitive", id: 1, kind: "box", plane: "top", dims: [40, 40, 4] },
    { op: "primitive", id: 2, kind: "cylinder", plane: "top", dims: [2, 10] },
    { op: "set", id: 2, place: { offset: [10, 0, -3], turn: [0, 0, 0] } },
    { op: "cut", id: 3, parts: [1, 2] },
];
const HOLE = Math.PI * 2 * 2 * 4;

// pattern_feature: the cut's tool placed again on the cut's target (its target and tool,
// not its result), one item at the chain's end that consumes the cut; 4 about Z: the plate
// less 4 holes. A change of the cut's parts reaches it (a copy, see Copies). A save and a
// load give the same page items.
{
    const t = fresh();
    for (const c of PLATE) t.run(c);
    t.run({ op: "pattern_feature", id: 4, feature: 3, type: "circular", axis: "z", count: 4 });
    assert.deepStrictEqual(t.node("i4_at"), { id: "i4_at", kind: "placements.circular", axis: "xy", count: 4 });
    const v = t.node("i4");
    assert.deepStrictEqual([v.kind, v.solid, v.tool, v.op, v.placements], ["solid.pattern_feature", "i1", "i2", "cut", "i4_at"]);
    const it = t.item(4);
    assert.deepStrictEqual([it.kind, it.name, it.parts, it.type, it.axis, it.count, it.hidden], ["pattern_feature", "Pattern 1", [3], "circular", "z", 4, false]);
    assert.ok(t.item(3).hidden, "the cut is consumed");
    assert.strictEqual(t.statusOf("i4").state, "ok", JSON.stringify(t.statusOf("i4")));
    assert.ok(close(solidOf(t.doc, "i4").volume, 6400 - 4 * HOLE, 1e-6), String(solidOf(t.doc, "i4").volume));
    // the cut's tool changed: the pattern reads the new one
    t.run({ op: "primitive", id: 5, kind: "cylinder", plane: "top", dims: [3, 10] });
    t.run({ op: "set", id: 5, place: { offset: [10, 0, -3], turn: [0, 0, 0] } });
    t.run({ op: "set", id: 3, parts: [1, 5] });
    assert.strictEqual(t.node("i4").tool, "i5");
    assert.ok(close(solidNow(t, "i4").volume, 6400 - 4 * Math.PI * 9 * 4, 1e-6));
    // the count set: one node
    const set = t.run({ op: "set", id: 4, count: 6 }).op;
    assert.deepStrictEqual(set.ops, [{ op: "set", id: "i4_at", fields: { count: 6 } }]);
    const items = pageItems(t.model);
    const again = wasm[K + "document_load"](wasm[K + "document_save"](t.doc));
    assert.deepStrictEqual(pageItems(new Model(wasm, again)), items);
    wasm[K + "document_free"](again);
    t.free();
}

// mirror of a feature: pattern_feature over `placements.mirror` across Right: 2 holes, at +-x
{
    const t = fresh();
    for (const c of PLATE) t.run(c);
    t.run({ op: "mirror", id: 4, objects: "feature", feature: 3, plane: "right" });
    assert.deepStrictEqual(t.node("i4_at"), { id: "i4_at", kind: "placements.mirror", plane: "yz" });
    assert.deepStrictEqual([t.node("i4").kind, t.node("i4").solid, t.node("i4").tool], ["solid.pattern_feature", "i1", "i2"]);
    assert.deepStrictEqual([t.item(4).kind, t.item(4).name, t.item(4).type, t.item(4).across], ["pattern_feature", "Mirror 1", "mirror", "right"]);
    const got = solidNow(t, "i4");
    assert.ok(close(got.volume, 6400 - 2 * HOLE, 1e-6), String(got.volume));
    // the same as two holes cut by hand, at +-10
    for (const c of [{ op: "primitive", id: 5, kind: "box", plane: "top", dims: [40, 40, 4] },
        { op: "primitive", id: 6, kind: "cylinder", plane: "top", dims: [2, 10] }, { op: "set", id: 6, place: { offset: [10, 0, -3], turn: [0, 0, 0] } },
        { op: "primitive", id: 7, kind: "cylinder", plane: "top", dims: [2, 10] }, { op: "set", id: 7, place: { offset: [-10, 0, -3], turn: [0, 0, 0] } },
        { op: "cut", id: 8, parts: [5, 6] }, { op: "cut", id: 9, parts: [8, 7] }]) t.run(c);
    const hand = solidNow(t, "i9");
    assert.deepStrictEqual([got.faces, got.edges], [hand.faces, hand.edges]);
    assert.ok(close(got.area, hand.area, 1e-6));
    t.free();
}

// mirror of bodies, joined: a SOLID is always a mirrored copy and a join, touching the plane
// or not (the kernel's `solid.mirror_join` is a sheet's: it refuses a closed solid on the
// plane). Touching: one solid of twice the volume; off the plane: two lumps in one item. The
// source is consumed. A sheet touching the plane is `solid.mirror_join` (below).
{
    const t = fresh();
    for (const c of BOX_AT(1, 6, 3, 0)) t.run(c);   // x 0..6: touching YZ
    t.run({ op: "set", id: 1, dims: [6, 6, 4] });
    t.run({ op: "mirror", id: 2, objects: "bodies", sources: [1], plane: "right", operation: "join" });
    assert.deepStrictEqual(t.node("i2_copy"), { id: "i2_copy", kind: "solid.mirror", solid: "i1", plane: "yz" });
    assert.deepStrictEqual([t.node("i2").kind, t.node("i2").solids], ["solid.join", ["i1", "i2_copy"]]);
    assert.deepStrictEqual([t.item(2).kind, t.item(2).name, t.item(2).parts, t.item(2).across, t.item(2).touch], ["mirror", "Mirror 1", [1], "right", false]);
    assert.ok(t.item(1).hidden);
    const one = solidNow(t, "i2");
    assert.deepStrictEqual(t.statusOf("i2").state, "ok");
    assert.ok(close(one.volume, 288, 1e-6) && close(one.bounds, [-6, -3, 0, 6, 3, 4], 1e-6), JSON.stringify(one));
    // join does not merge the faces coplanar across the plane: 10, not a long box's 6
    assert.strictEqual(one.faces, 10, JSON.stringify(one));
    // off the plane: a copy and a join, two lumps in one item
    for (const c of BOX_AT(3, 6, 8, 0)) t.run(c);   // x 5..11
    t.run({ op: "mirror", id: 4, objects: "bodies", sources: [3], plane: "right", operation: "join" });
    assert.deepStrictEqual(t.node("i4_copy"), { id: "i4_copy", kind: "solid.mirror", solid: "i3", plane: "yz" });
    assert.deepStrictEqual([t.node("i4").kind, t.node("i4").solids], ["solid.join", ["i3", "i4_copy"]]);
    assert.deepStrictEqual([t.item(4).touch, t.item(4).parts, t.item(4).across], [false, [3], "right"]);
    const two = solidNow(t, "i4");
    assert.ok(close(two.volume, 432, 1e-6) && two.faces === 12, JSON.stringify(two));
    // the page's own word wins: the touch it gives is kept and written
    t.run({ op: "mirror", id: 5, objects: "bodies", sources: [4], plane: "front", operation: "join", touch: false });
    assert.deepStrictEqual([t.item(5).touch, t.node("i5").kind], [false, "solid.join"]);
    // and a touch: true is no word for a solid: still a copy and a join
    for (const c of BOX_AT(6, 6, 3, 20)) t.run(c);
    t.run({ op: "mirror", id: 7, objects: "bodies", sources: [6], plane: "right", operation: "join", touch: true });
    assert.deepStrictEqual([t.item(7).touch, t.node("i7").kind], [false, "solid.join"]);
    assert.ok(touchesPlane([0, -3, 0, 6, 3, 4], [0, 0, 0], [1, 0, 0]) && !touchesPlane([0.02, -3, 0, 6, 3, 4], [0, 0, 0], [1, 0, 0]) && !touchesPlane([-1, -3, 0, 6, 3, 4], [0, 0, 0], [1, 0, 0]));
    // a corner on a slanted plane, the box on both sides of it: no touch
    assert.ok(!touchesPlane([0, -2, 0, 2, 0, 1], [0, 0, 0], [1, 1, 0]) && touchesPlane([0, 0, 0, 2, 2, 1], [0, 0, 0], [1, 1, 0]));
    t.free();
}

// mirror of a SHEET, joined, touching the plane: `solid.mirror_join` (snap 0.01) -- one sheet
// of twice the area. A sheet off the plane is a copy and a join, as a solid -- which the
// kernel's join refuses for sheets.
{
    const t = fresh();
    t.run({ op: "add", id: 1, kind: "rect", plane: "top", shape: { x0: 0, y0: -3, x1: 6, y1: 3 } });   // x 0..6: touching YZ
    t.run({ op: "surface", id: 2, loops: [[1]], plane: "top" });
    t.run({ op: "mirror", id: 3, objects: "bodies", sources: [2], plane: "right", operation: "join" });
    assert.deepStrictEqual([t.node("i3").kind, t.node("i3").solid, t.node("i3").plane, t.node("i3").snap], ["solid.mirror_join", "i2", "yz", 0.01]);
    assert.deepStrictEqual([t.item(3).kind, t.item(3).parts, t.item(3).across, t.item(3).touch], ["mirror", [2], "right", true]);
    const got = solidNow(t, "i3");
    assert.deepStrictEqual([t.statusOf("i3").state, got.kind], ["ok", "sheet"], JSON.stringify(t.statusOf("i3")));
    assert.ok(close(got.area, 72, 1e-6) && close(got.bounds, [-6, -3, 0, 6, 3, 0], 1e-6), JSON.stringify(got));
    t.run({ op: "add", id: 4, kind: "rect", plane: "top", shape: { x0: 2, y0: -3, x1: 6, y1: 3 } });
    t.run({ op: "surface", id: 5, loops: [[4]], plane: "top" });
    t.run({ op: "mirror", id: 6, objects: "bodies", sources: [5], plane: "right", operation: "join" });
    // `solid.join` takes solids: the sheets apart stand in, in the kernel's words
    assert.deepStrictEqual([t.item(6).touch, t.node("i6").kind, t.node("i6").why], [false, "value.unresolved", "i6: `solids` wants a solid, `i5` is a sheet"]);
    t.free();
}

// mirror of bodies, new: a group over `placements.mirror`, one instance per source named
// "<source> mirror", its bounds reflected; the sources stay.
{
    const t = fresh();
    for (const c of BOX_AT(1, 4, 10, 5)) t.run(c);
    t.run({ op: "mirror", id: 2, objects: "bodies", sources: [1], plane: "front", operation: "new", instances: [3] });
    assert.deepStrictEqual(t.node("i2_at"), { id: "i2_at", kind: "placements.mirror", plane: "xz" });
    assert.deepStrictEqual([t.item(2).kind, t.item(2).name, t.item(2).type, t.item(2).across, t.item(2).instances], ["pattern", "Mirror 1", "mirror", "front", [3]]);
    assert.deepStrictEqual([t.item(3).kind, t.item(3).name, t.item(3).index], ["instance", "Box 1 mirror", 1]);
    assert.ok(!t.item(1).hidden);
    const b = solidNow(t, "i1").bounds;
    assert.ok(close(solidNow(t, "i3").bounds, [b[0], -b[4], b[2], b[3], -b[1], b[5]], 1e-6), JSON.stringify(solidOf(t.doc, "i3").bounds));
    t.free();
}

// pattern_feature and mirror refusals: in the command's words, the document untouched
{
    const t = fresh();
    for (const c of PLATE) t.run(c);
    t.run({ op: "fillet", id: 4, source: 1, radius: 1 });
    refused(t, { op: "pattern_feature", id: 5, feature: 4, type: "circular", count: 3 }, /^pattern_feature: #4 is not a cut or a join/);
    refused(t, { op: "pattern_feature", id: 5, feature: 3, type: "circular", count: 1 }, /^pattern_feature: `count` must be a whole number, 2 or more/);
    refused(t, { op: "mirror", id: 5, objects: "bodies", sources: [1], operation: "new", instances: [6] }, /^mirror: no plane/);
    refused(t, { op: "mirror", id: 5, objects: "feature", feature: 3, plane: "nowhere" }, /^mirror: no plane/);
    refused(t, { op: "mirror", id: 5, objects: "feature", feature: 4, plane: "top" }, /^mirror: #4 is not a cut or a join/);
    refused(t, { op: "mirror", id: 5, objects: "bodies", sources: [1, 2], plane: "top", operation: "join" }, /^mirror: a join mirrors one body/);
    t.free();
}

// An instance takes its source's look when it is made (Fusion's copies keep the
// appearance): a coloured box patterned, then mirrored, gives coloured copies; an
// instance's own look, set later, is kept when the group is re-made.
{
    const t = fresh();
    for (const c of BOX_AT(1, 4, 20, 0)) t.run(c);
    const look = { colour: "#c8473b", material: "metal" };
    t.run({ op: "set", id: 1, look });
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", count: 3, instances: [3, 4] });
    assert.deepStrictEqual([t.item(3).look, t.item(4).look], [look, look]);
    t.run({ op: "mirror", id: 5, objects: "bodies", sources: [1], plane: "right", operation: "new", instances: [6] });
    assert.deepStrictEqual(t.item(6).look, look);
    const own = { colour: "#2f6fb5", material: "plastic" };
    t.run({ op: "set", id: 3, look: own });
    t.run({ op: "set", id: 2, count: 4, instances: [3, 4, 7] });
    assert.deepStrictEqual([t.item(3).look, t.item(4).look, t.item(7).look], [own, look, look]);
    t.free();
}

// move: the bodies' places composed with a move about a pivot (forge-move.js), one commit.
// Two boxes of 4 at x 20 and x 40 turned a quarter about Z through their shared box centre
// (30, 0, 2): box 1 lands centred at (30, -10, 2), box 2 at (30, 10, 2).
const placeOfItem = (t, n) => t.item(n).place;
const centreOf = (b) => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
{
    const t = fresh();
    for (const c of [...BOX_AT(1, 4, 20, 0), ...BOX_AT(2, 4, 40, 0)]) t.run(c);
    const before = JSON.stringify(t.nodes()), rev = t.revision();
    const r = t.run({ op: "move", ids: [1, 2], pivot: [30, 0, 2], by: [0, 0, 0], turn: [0, 0, Math.PI / 2], axes: "world" });
    assert.strictEqual(r.op.message, "forge: move");
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(close(placeOfItem(t, 1), { offset: [30, -10, 0], turn: [0, 0, Math.PI / 2] }, 1e-12), JSON.stringify(placeOfItem(t, 1)));
    assert.ok(close(placeOfItem(t, 2), { offset: [30, 10, 0], turn: [0, 0, Math.PI / 2] }, 1e-12), JSON.stringify(placeOfItem(t, 2)));
    assert.ok(close(solidNow(t, "i1").bounds, [28, -12, 0, 32, -8, 4], 1e-6), JSON.stringify(solidOf(t.doc, "i1").bounds));
    assert.ok(close(solidNow(t, "i2").bounds, [28, 8, 0, 32, 12, 4], 1e-6), JSON.stringify(solidOf(t.doc, "i2").bounds));
    // undo: the nodes byte for byte
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    // `by` only: both offsets gain it (no turn written)
    t.run({ op: "move", ids: [1, 2], pivot: [30, 0, 2], by: [1, 2, 3], turn: [0, 0, 0] });
    assert.deepStrictEqual([placeOfItem(t, 1), placeOfItem(t, 2)], [{ offset: [21, 2, 3], turn: [0, 0, 0] }, { offset: [41, 2, 3], turn: [0, 0, 0] }]);
    t.free();
}

// move with `copies`: duplicate's copies ("<name> copy") moved, the originals where they
// were, all in one commit; a pivot at box 1's corner (22, 2, 0), a quarter turn about Z.
{
    const t = fresh();
    for (const c of [...BOX_AT(1, 4, 20, 0), ...BOX_AT(2, 4, 40, 0)]) t.run(c);
    const rev = t.revision();
    t.run({ op: "move", ids: [1, 2], pivot: [22, 2, 0], by: [0, 0, 10], turn: [0, 0, Math.PI / 2], copies: [3, 4] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.item(3).name, t.item(4).name, t.item(3).kind], ["Box 1 copy", "Box 2 copy", "box"]);
    assert.deepStrictEqual([placeOfItem(t, 1), placeOfItem(t, 2)], [{ offset: [20, 0, 0], turn: [0, 0, 0] }, { offset: [40, 0, 0], turn: [0, 0, 0] }]);
    // the corner stays put: the box turned about it, then lifted 10
    assert.ok(close(solidNow(t, "i3").bounds, [22, -2, 10, 26, 2, 14], 1e-6), JSON.stringify(solidOf(t.doc, "i3").bounds));
    assert.ok(close(solidNow(t, "i4").bounds, [22, 18, 10, 26, 22, 14], 1e-6), JSON.stringify(solidOf(t.doc, "i4").bounds));
    assert.ok(close(solidNow(t, "i1").bounds, [18, -2, 0, 22, 2, 4], 1e-6));
    assert.strictEqual(t.meta().nextId, 5);
    t.free();
}

// move in the object's axes: on a box already turned a quarter about Z, a quarter about its
// own X is a quarter about the world's Y.
{
    const places = ["object", "world"].map((axes) => {
        const t = fresh();
        for (const c of BOX_AT(1, 4, 20, 0)) t.run(c);
        t.run({ op: "set", id: 1, place: { offset: [20, 0, 0], turn: [0, 0, Math.PI / 2] } });
        t.run({ op: "move", ids: [1], pivot: [20, 0, 2], by: [0, 0, 0], turn: axes === "object" ? [90, 0, 0] : [0, 90, 0], axes });
        const out = { place: placeOfItem(t, 1), bounds: solidNow(t, "i1").bounds };
        t.free();
        return out;
    });
    assert.ok(close(places[0].place.offset, places[1].place.offset, 1e-9), JSON.stringify(places));
    assert.ok(close(places[0].bounds, places[1].bounds, 1e-6), JSON.stringify(places));
}

// move of a pattern instance, a pattern group (every one of its instances) and a mirror join.
{
    const t = fresh();
    for (const c of BOX_AT(1, 2, 10, 0)) t.run(c);
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", count: 3, instances: [3, 4] });
    const b3 = solidNow(t, "i3").bounds, b4 = solidNow(t, "i4").bounds;
    t.run({ op: "move", ids: [3], pivot: centreOf(b3), by: [0, 0, 5], turn: [0, 0, 0] });
    assert.ok(close(solidNow(t, "i3").bounds, [b3[0], b3[1], b3[2] + 5, b3[3], b3[4], b3[5] + 5], 1e-6), JSON.stringify(solidOf(t.doc, "i3").bounds));
    t.run({ op: "move", ids: [2], pivot: [0, 0, 0], by: [0, 0, 1], turn: [0, 0, 0] });
    assert.ok(close(solidNow(t, "i3").bounds, [b3[0], b3[1], b3[2] + 6, b3[3], b3[4], b3[5] + 6], 1e-6));
    assert.ok(close(solidNow(t, "i4").bounds, [b4[0], b4[1], b4[2] + 1, b4[3], b4[4], b4[5] + 1], 1e-6));
    assert.ok(close(solidNow(t, "i1").bounds, [9, -1, 0, 11, 1, 2], 1e-6), "the source stays");
    // the group's count set again keeps the instances' moves
    t.run({ op: "set", id: 2, count: 3 });
    assert.ok(close(solidNow(t, "i4").bounds, [b4[0], b4[1], b4[2] + 1, b4[3], b4[4], b4[5] + 1], 1e-6));
    // a mirror join turned about its centre
    for (const c of BOX_AT(5, 6, 3, 30)) t.run(c);
    t.run({ op: "set", id: 5, dims: [6, 6, 4] });
    t.run({ op: "mirror", id: 6, objects: "bodies", sources: [5], plane: "right", operation: "join" });
    const m = solidNow(t, "i6").bounds;
    assert.ok(close(m, [-6, 27, 0, 6, 33, 4], 1e-6), JSON.stringify(m));
    t.run({ op: "move", ids: [6], pivot: centreOf(m), by: [0, 0, 0], turn: [0, 0, Math.PI / 2] });
    assert.ok(close(solidNow(t, "i6").bounds, [-3, 24, 0, 3, 36, 4], 1e-6), JSON.stringify(solidOf(t.doc, "i6").bounds));
    t.free();
}

// move of a body off the origin planes, its pivot not the origin: a solid on a sketch 5 over
// Top, its pivot the circle's centre (10, 4) -- (10, 4, 5) in the world, read off the sketch's
// frame -- turned a quarter about Z through the origin, twice.
{
    const t = fresh();
    const env = { kernel: wasm, picks: docPicks(wasm, t.doc, t.model) };
    const run = (cmd) => { wasm[K + "document_evaluate"](t.doc, false); return command(wasm, t.model, t.doc, cmd, env); };
    run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 });
    run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 4, r: 2 } });
    run({ op: "surface", id: 3, loops: [[2]], plane: 1 });
    run({ op: "solid", id: 4, from: 3, height: 6 });
    assert.ok(close(solidNow(t, "i4").bounds, [8, 2, 5, 12, 6, 11], 1e-6), JSON.stringify(solidOf(t.doc, "i4").bounds));
    run({ op: "move", ids: [4], pivot: [0, 0, 0], by: [0, 0, 0], turn: [0, 0, Math.PI / 2] });
    assert.ok(close(solidNow(t, "i4").bounds, [-6, 8, 5, -2, 12, 11], 1e-6), JSON.stringify(solidOf(t.doc, "i4").bounds));
    run({ op: "move", ids: [4], pivot: [0, 0, 0], by: [0, 0, 0], turn: [0, 0, Math.PI / 2] });
    assert.ok(close(solidNow(t, "i4").bounds, [-12, -6, 5, -8, -2, 11], 1e-6), JSON.stringify(solidOf(t.doc, "i4").bounds));
    t.free();
}

// move about a pivot at a box's corner: a box of 4 at x 20, a quarter turn about X through its
// top corner (22, 2, 4) -- the corner stays, the box swings up from it.
{
    const t = fresh();
    for (const c of BOX_AT(1, 4, 20, 0)) t.run(c);
    t.run({ op: "move", ids: [1], pivot: [22, 2, 4], by: [0, 0, 0], turn: [Math.PI / 2, 0, 0] });
    assert.ok(close(solidNow(t, "i1").bounds, [18, 2, 0, 22, 6, 4], 1e-6), JSON.stringify(solidOf(t.doc, "i1").bounds));
    assert.ok(close(placeOfItem(t, 1), { offset: [20, 6, 2], turn: [Math.PI / 2, 0, 0] }, 1e-12), JSON.stringify(placeOfItem(t, 1)));
    t.free();
}

// move refusals: in the command's words, the document untouched
{
    const t = fresh();
    for (const c of BOX_AT(1, 2, 10, 0)) t.run(c);
    t.run({ op: "sketch", id: 2, mode: "offset", base: "top", offset: 0 });
    refused(t, { op: "move", ids: [], pivot: [0, 0, 0], by: [1, 0, 0], turn: [0, 0, 0] }, /^move: nothing to move/);
    refused(t, { op: "move", ids: [2], pivot: [0, 0, 0], by: [1, 0, 0], turn: [0, 0, 0] }, /^move: #2 is not a body/);
    refused(t, { op: "move", ids: [9], pivot: [0, 0, 0], by: [1, 0, 0], turn: [0, 0, 0] }, /^move: #9 is not a body/);
    refused(t, { op: "move", ids: [1], pivot: [0, 0, 0], by: [1, NaN, 0], turn: [0, 0, 0] }, /^move: `by` is not three numbers/);
    refused(t, { op: "move", ids: [1], pivot: [0, 0], by: [1, 0, 0], turn: [0, 0, 0] }, /^move: `pivot` is not three numbers/);
    refused(t, { op: "move", ids: [1], pivot: [0, 0, 0], by: [1, 0, 0], turn: [0, "x", 0] }, /^move: `turn` is not three numbers/);
    refused(t, { op: "move", ids: [1], pivot: [0, 0, 0], by: [1, 0, 0], turn: [0, 0, 0], copies: [] }, /^move: fewer `copies` ids than bodies/);
    t.free();
}

// sketch_move: edit's items under its own name, one commit.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 3 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 5, y1: 0 } });
    const rev = t.revision();
    const r = t.run({ op: "sketch_move", sketch: 1, items: [{ id: 2, kind: "circle", shape: { cx: 10, cy: 0, r: 3 } }, { id: 3, kind: "line", shape: { x0: 10, y0: 0, x1: 15, y1: 0 } }] });
    assert.strictEqual(r.op.message, "forge: sketch_move");
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.item(2).shape, t.item(3).shape], [{ cx: 10, cy: 0, r: 3 }, { x0: 10, y0: 0, x1: 15, y1: 0 }]);
    assert.strictEqual(JSON.parse(wasm[K + "document_log"](t.doc, "main"))[0].message, "forge: sketch_move");
    refused(t, { op: "sketch_move", sketch: 2, items: [] }, /^sketch_move: #2 is not a sketch/);
    // curves on an origin plane (no sketch): the plane's name
    t.run({ op: "add", id: 4, kind: "rect", plane: "front", shape: { x0: 0, y0: 0, x1: 4, y1: 2 } });
    t.run({ op: "sketch_move", sketch: "front", items: [{ id: 4, kind: "polyline", shape: { points: [[0, 0], [0, 4], [-2, 4], [-2, 0]], closed: true } }] });
    assert.deepStrictEqual([t.item(4).kind, t.item(4).plane, t.item(4).shape.points], ["polyline", "front", [[0, 0], [0, 4], [-2, 4], [-2, 0]]]);
    refused(t, { op: "sketch_move", sketch: "side", items: [] }, /^sketch_move: #\? is not a sketch/);
    t.free();
}

// airfoil: a NACA section (the kernel's `naca_spline`) as one `nurbs` item, open, its ends
// meeting at a closed trailing edge; the airfoil's numbers in its meta. A surface over it is
// the section's area (the polygon of 20 001 exact points, to 1e-3); a loft goes through two;
// an open trailing edge adds a line held to both ends by two `coincident` records.
const NACA = (code) => Array.from(wasm[K + "naca_parse"](code));
function nacaArea(code, chord, closedTe) {
    const p = Array.from(wasm[K + "naca_points"](Float64Array.from(NACA(code)), chord, 20001, closedTe));
    let a = 0;
    const n = p.length / 2;
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        a += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1];
    }
    return Math.abs(a) / 2;
}
const airfoil = (fields) => ({ op: "airfoil", code: "2412", naca: NACA("2412"), chord: 50, angle: 0, at: [0, 0], controls: 32, closedTe: true, ids: [], ...fields });
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    const before = JSON.stringify(t.nodes());
    const r = t.run(airfoil({ id: 2, plane: 1, at: [10, 5] }));
    assert.strictEqual(r.op.message, "forge: airfoil");
    const c = t.item(2);
    assert.deepStrictEqual([c.kind, c.plane, c.name, c.shape.closed, c.shape.degree, c.shape.points.length], ["nurbs", 1, "NURBS 1", false, 3, 32]);
    const pts = c.shape.points;
    assert.deepStrictEqual(pts[0], pts[pts.length - 1], "a closed trailing edge: the ends meet");
    assert.ok(close(pts[0], [60, 5], 1e-9), `the trailing edge at ${pts[0]}`);
    const a = c.airfoil;
    assert.deepStrictEqual([a.code, a.naca, a.chord, a.controls, a.closedTe, a.at, a.angle], ["2412", NACA("2412"), 50, 32, true, [10, 5], 0]);
    assert.ok(a.fit > 0 && a.fit < 1e-3 * 50, `fit ${a.fit}`);
    assert.strictEqual(a.line, undefined);
    // a surface over it: the section's area
    t.run({ op: "surface", id: 3, loops: [[2]], plane: 1 });
    const sheet = solidNow(t, "i3");
    const want = nacaArea("2412", 50, true);
    assert.ok(Math.abs(sheet.area - want) <= 1e-3 * want, `surface ${sheet.area}, the section ${want}`);
    // undo: as it was, node for node
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}
// turned: the chord along the angle; on an origin plane, no records anywhere
{
    const t = fresh();
    t.run(airfoil({ id: 1, plane: "top", at: [1, 2], angle: 90 * D, code: "0012", naca: NACA("0012"), chord: 40 }));
    const pts = t.item(1).shape.points;
    assert.ok(close(pts[0], [1, 42], 1e-9), `the trailing edge at ${pts[0]}`);
    assert.deepStrictEqual(pts[0], pts[pts.length - 1]);
    t.free();
}
// a loft through two airfoils, each surfaced: one solid
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "sketch", id: 2, mode: "offset", base: "top", offset: 30 });
    t.run(airfoil({ id: 3, plane: 1 }));
    t.run(airfoil({ id: 4, plane: 2, code: "0012", naca: NACA("0012"), chord: 30, at: [5, 0] }));
    t.run({ op: "surface", id: 5, loops: [[3]], plane: 1 });
    t.run({ op: "surface", id: 6, loops: [[4]], plane: 2 });
    t.run({ op: "lofted", id: 7, from: 5, to: 6 });
    assert.strictEqual(t.node("i7").kind, "solid.loft");
    wasm[K + "document_evaluate"](t.doc, false);
    assert.strictEqual(t.statusOf("i7").state, "ok", JSON.stringify(t.statusOf("i7")));
    assert.strictEqual(wasm[K + "document_result_kind"](t.doc, "i7"), "solid");
    t.free();
}
// an open trailing edge: the line from the curve's end to its start, two coincident records
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: -40, cy: 0, r: 3 } });
    t.run({ op: "set", id: 1, constraints: [{ id: 4, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 3, driving: true }] });
    t.run(airfoil({ id: 3, plane: 1, closedTe: false, ids: [4] }));
    const c = t.item(3), line = t.item(4);
    const pts = c.shape.points, end = pts[pts.length - 1];
    assert.ok(Math.hypot(pts[0][0] - end[0], pts[0][1] - end[1]) > 0.01, "an open edge's ends do not meet");
    assert.deepStrictEqual([line.kind, line.plane, line.name], ["line", 1, "Line 1"]);
    assert.deepStrictEqual(line.shape, { x0: end[0], y0: end[1], x1: pts[0][0], y1: pts[0][1] });
    assert.strictEqual(c.airfoil.line, 4);
    const records = t.item(1).constraints;
    assert.deepStrictEqual(records.slice(1), [
        { id: 5, kind: "coincident", refs: [{ curve: 4, at: "start" }, { curve: 3, at: "end" }], driving: true },
        { id: 6, kind: "coincident", refs: [{ curve: 4, at: "end" }, { curve: 3, at: "start" }], driving: true },
    ]);
    t.run({ op: "surface", id: 5, loops: [[3, 4]], plane: 1 });
    const want = nacaArea("2412", 50, false);
    assert.ok(Math.abs(solidNow(t, "i5").area - want) <= 1e-3 * want, `surface ${solidNow(t, "i5").area}, the section ${want}`);
    t.free();
}
// refusals: each names the call, the document as it was
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 3 } });
    refused(t, airfoil({ id: 3, plane: 1, naca: [4, 0.02, 0.4, 0.12] }), /^airfoil: .*5 numbers/);
    refused(t, airfoil({ id: 3, plane: 1, chord: 0 }), /^airfoil: .*chord/);
    refused(t, airfoil({ id: 3, plane: 1, controls: 7 }), /^airfoil: .*control count 7/);
    refused(t, airfoil({ id: 3, plane: 1, closedTe: false }), /^airfoil: an open trailing edge needs an id for its line/);
    refused(t, airfoil({ id: 3, plane: 2 }), /^airfoil: #2 is not a sketch/);
    refused(t, airfoil({ id: 3, plane: 1, at: [0] }), /^airfoil: `at` is not two numbers/);
    refused(t, airfoil({ id: 3, plane: 1, angle: "x" }), /^airfoil: `angle` is not a number/);
    t.free();
}

// the airfoil re-edited: a `set` of `airfoil` writes the controls again from the meta merged
// with it (a code, a chord, the trailing edge opened and closed again); a shape set by hand
// (a drag's edit, a typed point) drops the meta, a name does not. Undo restores.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run(airfoil({ id: 2, plane: 1, at: [3, 4], angle: 30 * D }));
    t.run(airfoil({ id: 9, plane: 1, at: [3, 4], angle: 30 * D, code: "4412", naca: NACA("4412") }));
    const fresh4412 = t.item(9).shape.points;
    const before = JSON.stringify(t.nodes());
    const r = t.run({ op: "set", id: 2, airfoil: { code: "4412", naca: NACA("4412") } });
    assert.strictEqual(r.op.message, "forge: set");
    assert.deepStrictEqual(t.item(2).shape.points, fresh4412);
    assert.deepStrictEqual([t.item(2).airfoil.code, t.item(2).name], ["4412", "NURBS 1"]);
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    // a chord: the trailing edge moves out along the angle
    t.run({ op: "set", id: 2, airfoil: { chord: 80 } });
    const te = t.item(2).shape.points[0], th = 30 * Math.PI / 180;
    assert.ok(close(te, [3 + 80 * Math.cos(th), 4 + 80 * Math.sin(th)], 1e-9), `the trailing edge at ${te}`);
    // numbers with no code: the code goes
    t.run({ op: "set", id: 2, airfoil: { naca: [4, 0.03, 0.4, 0.1, 0] } });
    assert.strictEqual(t.item(2).airfoil.code, undefined);
    // opened: the line and its records; closed again: both gone
    t.run({ op: "set", id: 2, airfoil: { closedTe: false }, ids: [10] });
    assert.strictEqual(t.item(10).kind, "line");
    assert.strictEqual(t.item(2).airfoil.line, 10);
    assert.strictEqual(t.item(1).constraints.filter((k) => k.refs.some((q) => q.curve === 10)).length, 2);
    assert.strictEqual(t.item(2).ids, undefined, "`ids` is no field of the item");
    // a chord again: the line follows the ends
    t.run({ op: "set", id: 2, airfoil: { chord: 60 } });
    const pts = t.item(2).shape.points, end = pts[pts.length - 1];
    assert.deepStrictEqual(t.item(10).shape, { x0: end[0], y0: end[1], x1: pts[0][0], y1: pts[0][1] });
    t.run({ op: "set", id: 2, airfoil: { closedTe: true } });
    assert.strictEqual(t.model.items().some((it) => it.id === 10), false);
    assert.strictEqual(t.item(1).constraints.some((k) => k.refs.some((q) => q.curve === 10)), false);
    assert.strictEqual(t.item(2).airfoil.line, undefined);
    // a name keeps it; a drag's edit of the shape drops it; so does a set of the shape
    t.run({ op: "set", id: 2, name: "Blade root" });
    assert.ok(t.item(2).airfoil);
    const moved = t.item(2).shape.points.map(([x, y], i) => (i === 5 ? [x + 1, y] : [x, y]));
    t.run({ op: "edit", items: [{ id: 2, shape: { ...t.item(2).shape, points: moved } }] });
    assert.deepStrictEqual([t.item(2).airfoil, t.item(2).shape.points[5]], [undefined, moved[5]]);
    t.run({ op: "set", id: 9, shape: t.item(9).shape });
    assert.strictEqual(t.item(9).airfoil, undefined);
    // refusals: no airfoil to set; a bad set leaves the document as it was
    refused(t, { op: "set", id: 2, airfoil: { chord: 70 } }, /^set: #2 is not an airfoil/);
    t.run(airfoil({ id: 11, plane: 1 }));
    refused(t, { op: "set", id: 11, airfoil: { chord: -1 } }, /^airfoil: .*chord/);
    refused(t, { op: "set", id: 11, airfoil: { closedTe: false } }, /^airfoil: an open trailing edge needs an id for its line/);
    t.free();
}

// Expressions in direct node fields: an item's `exprs` (`{ key: "=text" }`, forge-exprs.js)
// written into the one node field its page field is, so the file is parametric for every
// reader; the page reads its numbers as before, `exprs` back off the head's meta, and the
// document builds the same geometry as from the numbers. A body's X / Y / Z is its plane's
// point plus its place's offset: the node holds `=(text) - k`, k that point's component.
{
    const params = (t, ps) => t.raw({ op: "batch", ops: Object.entries(ps).map(([name, value]) => ({ op: "param", name, value })) });
    const pageItem = (t, n) => pageItems(t.model).find((c) => c.id === n);
    const at = (nd, path) => path.reduce((v, k) => v?.[k], nd);
    const valueOf = (t, id) => {
        wasm[K + "document_evaluate"](t.doc, false);
        return JSON.parse(wasm[K + "document_value"](t.doc, id));
    };
    // `setup` run, parameters `ps` added, item `n` given `exprs`: the item's numbers kept,
    // its `exprs` read back, each `[node, path, text]` holding the text, and `geometry` (a
    // node's solid, or a frame's value) as the numbers built it. Returns the document.
    function direct(setup, ps, n, exprs, fields, geometry = [`i${n}`]) {
        const t = fresh();
        for (const cmd of setup) t.run(cmd);
        const before = pageItem(t, n);
        const was = geometry.map((id) => (id.endsWith("_frame") ? valueOf(t, id) : solidNow(t, id)));
        params(t, ps);
        t.run({ op: "set", id: n, exprs });
        const after = pageItem(t, n);
        assert.deepStrictEqual(after.exprs, exprs);
        const { exprs: _, ...rest } = after;
        assert.ok(close(rest, before, 1e-12), `#${n}: ${JSON.stringify(rest)} != ${JSON.stringify(before)}`);
        for (const [id, path, text] of fields) assert.strictEqual(at(t.node(id), path), text, `${id}.${path.join(".")}`);
        geometry.forEach((id, k) => {
            const now = id.endsWith("_frame") ? valueOf(t, id) : solidNow(t, id);
            assert.ok(close(now, was[k], 1e-9), `${id}: ${JSON.stringify(now)} != ${JSON.stringify(was[k])}`);
        });
        // A fresh model off the same document reads the same item.
        assert.deepStrictEqual(pageItems(new Model(wasm, t.doc)).find((c) => c.id === n), after);
        return t;
    }
    // Quick solids: their dims.
    direct([{ op: "primitive", id: 1, kind: "cylinder", plane: "top", dims: [3, 7] }], { r0: 3, h0: "=r0 * 2 + 1" }, 1,
        { "dims.0": "=r0", "dims.1": "=h0" }, [["i1", ["r"], "=r0"], ["i1", ["h"], "=h0"]]).free();
    direct([{ op: "primitive", id: 1, kind: "box", plane: "top", dims: [4, 6, 8] }], { a: 4, b: 6 }, 1,
        { "dims.0": "=a", "dims.1": "=b", "dims.2": "=a + b - 2" }, [["i1", ["x"], "=a"], ["i1", ["y"], "=b"], ["i1", ["z"], "=a + b - 2"]]).free();
    direct([{ op: "primitive", id: 1, kind: "coil", plane: "top", dims: [15, 2, 8, 4] }], { cr: 15, cp: 8 }, 1,
        { "dims.0": "=cr", "dims.2": "=cp", "dims.3": "=2 * 2" }, [["i1_wire", ["by", 0], "=cr"], ["i1_coil", ["pitch"], "=cp"], ["i1_coil", ["turns"], "=2 * 2"]]).free();
    // A pipe's radius and wall.
    direct([{ op: "add", id: 1, kind: "line", plane: "front", shape: { x0: 0, y0: 0, x1: 0, y1: 20 } }, { op: "pipe", id: 2, path: 1, dims: [1, 0.5] }],
        { pr: 1, pw: "=pr / 2" }, 2, { "dims.0": "=pr", "dims.1": "=pw" }, [["i2", ["radius"], "=pr"], ["i2", ["thickness"], "=pw"]]).free();
    // An extrusion's height and taper.
    const profile = [{ op: "add", id: 1, kind: "rect", plane: "top", shape: { x0: 0, y0: 0, x1: 10, y1: 6 } }, { op: "surface", id: 2, loops: [[1]], plane: "top" }];
    direct([...profile, { op: "solid", id: 3, from: 2, height: 8 }, { op: "set", id: 3, taper: 3 * D }], { hh: 8, tp: "=3 deg" }, 3,
        { height: "=hh", taper: "=tp" }, [["i3", ["distance"], "=hh"], ["i3", ["taper"], "=tp"]]).free();
    // A revolution's angle.
    direct([{ op: "add", id: 1, kind: "rect", plane: "front", shape: { x0: 20, y0: 0, x1: 24, y1: 4 } }, { op: "sweep", id: 2, source: 1, kind: "revolution", axis: [[0, 0], [0, 1]], angle: Math.PI }],
        { half: "=90 deg * 2" }, 2, { angle: "=half" }, [["i2", ["angle"], "=half"]]).free();
    // A shell's and a thicken's thickness, a fillet's radius.
    direct([{ op: "primitive", id: 1, kind: "box", plane: "top", dims: [20, 20, 20] }, { op: "shell", id: 2, source: 1, thickness: 1, open: [0] }],
        { th: 1 }, 2, { thickness: "=th" }, [["i2", ["thickness"], "=th"]]).free();
    direct([...profile, { op: "thicken", id: 3, source: 2, thickness: 2 }], { th: 2 }, 3, { thickness: "=th" }, [["i3", ["thickness"], "=th"]]).free();
    direct([{ op: "primitive", id: 1, kind: "box", plane: "top", dims: [20, 20, 20] }, { op: "fillet", id: 2, source: 1, radius: 2 }, { op: "set", id: 2, edges: [0, 1] }],
        { fr: 2 }, 2, { radius: "=fr" }, [["i2", ["radius"], "=fr"]]).free();
    // A sketch's offset and tilt: its frame node's.
    direct([{ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 }], { so: 5 }, 1, { offset: "=so" }, [["i1_frame", ["offset"], "=so"]], ["i1_frame"]).free();
    direct([{ op: "add", id: 7, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 4, y1: 0 } }, { op: "sketch", id: 4, mode: "angle", hinge: 7, tilt: 30 * D }],
        { tl: "=60 deg / 2" }, 4, { tilt: "=tl" }, [["i4_frame", ["tilt"], "=tl"]], ["i4_frame"]).free();
    // A body's X / Y / Z and its turns, on an offset plane (its point's Z is 10, -10).
    for (const off of [10, -10]) {
        const t = direct([{ op: "sketch", id: 1, mode: "offset", base: "top", offset: off }, { op: "primitive", id: 2, kind: "box", plane: 1, dims: [4, 4, 4] },
            { op: "set", id: 2, place: { offset: [5, -3, 2], turn: [0, 0, 30 * D] } }], { x0: 5, z0: off + 2, tz: "=30 deg" }, 2,
            { X: "=x0", Y: "=-3", Z: "=z0", "place.turn.2": "=tz" },
            [["i2", ["by", 0], "=x0"], ["i2", ["by", 1], "=-3"], ["i2", ["by", 2], off > 0 ? "=(z0) - 10" : "=(z0) + 10"], ["i2", ["turn", 2], "=tz"]]);
        assert.strictEqual(t.node("i2").kind, "solid.transform");
        assert.strictEqual(t.node("i2").turn_in, "world");
        // A set's `exprs` merges: null drops one key, a number goes back into the node.
        t.run({ op: "set", id: 2, place: { offset: [7, -3, 2], turn: [0, 0, 30 * D] }, exprs: { X: null } });
        assert.deepStrictEqual(t.item(2).exprs, { Y: "=-3", Z: "=z0", "place.turn.2": "=tz" });
        assert.deepStrictEqual([t.node("i2").by[0], t.item(2).place.offset[0]], [7, 7]);
        // A move sets the place by numbers: the expressions it moves go.
        t.run({ op: "move", ids: [2], pivot: [0, 0, 0], by: [0, 0, 1], turn: [0, 0, 0] });
        assert.deepStrictEqual(t.item(2).exprs, { Y: "=-3", "place.turn.2": "=tz" });
        assert.deepStrictEqual([t.node("i2").by[2], t.item(2).place.offset[2]], [3, 3]);
        t.run({ op: "set", id: 2, exprs: { Y: null, "place.turn.2": null } });
        assert.strictEqual(t.item(2).exprs, undefined);
        assert.strictEqual(t.node("i2").meta.forge.exprs, undefined);
        t.free();
    }
    // A pattern's count and angle (circular), count and spacing (along); its instances as
    // the numbers made them.
    const box1 = { op: "primitive", id: 1, kind: "box", plane: "top", dims: [4, 4, 4] };
    direct([box1, { op: "set", id: 1, place: { offset: [20, 0, 0], turn: [0, 0, 0] } }, { op: "pattern", id: 2, sources: [1], type: "circular", axis: "z", count: 4, angle: 3 * Math.PI / 2, instances: [3, 4, 5] }],
        { n: 4, ang: "=90 deg * 3" }, 2, { count: "=n", angle: "=ang" }, [["i2_at", ["count"], "=n"], ["i2_at", ["angle"], "=ang"]], ["i3", "i4", "i5"]).free();
    direct([box1, { op: "add", id: 6, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 60, y1: 0 } },
        { op: "pattern", id: 2, sources: [1], type: "along", path: 6, count: 3, spacing: 10, instances: [3, 4] }],
        { n: 3, sp: 10 }, 2, { count: "=n", spacing: "=sp" }, [["i2_at", ["count"], "=n"], ["i2_at", ["spacing"], "=sp"]], ["i3", "i4"]).free();
    // A key with no direct field (a pattern's skip, a body's scale) rides in the meta only.
    {
        const t = direct([...profile, { op: "solid", id: 3, from: 2, height: 8 }], { s: 1 }, 3, { "transform.scale": "=s" }, []);
        assert.ok(!JSON.stringify(t.nodes().filter((nd) => nd.id !== "i3")).includes("=s"));
        assert.strictEqual(t.node("i3").meta.forge.exprs["transform.scale"], "=s");
        t.free();
    }
}

// Parameters: `params` sets them (`set`: a literal, "=expr", null to remove) and writes the
// page fields they move (`values`: `{ id, key, value?, expr? }`), in one commit and one undo
// step. A rename is the page's batch: the new name, every user's expression renamed, the
// old name removed. A parameter an item's expression still names is not removed.
{
    const t = fresh();
    const params = () => JSON.parse(wasm[K + "document_params"](t.doc));
    const undo = () => t.model.refresh(wasm[K + "document_undo"](t.doc));
    // Adding one: one commit; one undo takes it out.
    const { op } = t.run({ op: "params", set: { arm_r: 275 } });
    assert.deepStrictEqual(op.ops, [{ op: "param", name: "arm_r", value: 275 }]);
    assert.strictEqual(op.message, "forge: params");
    assert.deepStrictEqual(params(), { arm_r: 275 });
    undo();
    assert.deepStrictEqual(params(), {});
    // Changing one with the fields it moves: a direct field (the box's width: its node keeps
    // the expression) and a forge-resolved one (the coil's wire: its nodes hold numbers).
    t.run({ op: "params", set: { w: 30 } });
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [30, 10, 10] });
    t.run({ op: "set", id: 1, exprs: { "dims.0": "=w" } });
    t.run({ op: "primitive", id: 2, kind: "coil", plane: "top", dims: [15, 2, 8, 4] });
    t.run({ op: "set", id: 2, exprs: { "dims.1": "=w / 15" } });
    assert.deepStrictEqual([t.node("i1").x, t.node("i2_circle").r], ["=w", 2]);
    const width = () => {
        const b = solidNow(t, "i1").bounds;
        return b[3] - b[0];
    };
    assert.ok(close(width(), 30));
    const { op: moved } = t.run({ op: "params", set: { w: 45 }, values: [{ id: 1, key: "dims.0", value: 45 }, { id: 2, key: "dims.1", value: 3 }] });
    assert.deepStrictEqual(moved.ops[0], { op: "param", name: "w", value: 45 });
    assert.deepStrictEqual([t.item(1).dims, t.node("i1").x, t.item(1).exprs], [[45, 10, 10], "=w", { "dims.0": "=w" }]);
    assert.deepStrictEqual([t.item(2).dims[1], t.node("i2_circle").r, t.item(2).exprs], [3, 3, { "dims.1": "=w / 15" }]);
    assert.ok(close(width(), 45));
    undo();
    assert.deepStrictEqual(params(), { w: 30 });
    assert.deepStrictEqual([t.item(1).dims[0], t.item(2).dims[1], t.node("i2_circle").r], [30, 2, 2]);
    assert.ok(close(width(), 30));
    // X / Y / Z rows: the plane's point plus the place's offset, as the panel shows them.
    t.run({ op: "sketch", id: 3, mode: "offset", base: "top", offset: 10 });
    t.run({ op: "primitive", id: 4, kind: "box", plane: 3, dims: [4, 4, 4] });
    t.run({ op: "params", set: { top: 25 }, values: [{ id: 4, key: "Z", value: 25, expr: "=top" }, { id: 4, key: "X", value: 7 }, { id: 4, key: "place.turn.2", value: 15 }] });
    assert.deepStrictEqual(t.item(4).place, { offset: [7, 0, 15], turn: [0, 0, 15] });
    assert.deepStrictEqual([t.item(4).exprs, t.node("i4").by], [{ Z: "=top" }, [7, 0, "=(top) - 10"]]);
    assert.ok(close(solidNow(t, "i4").bounds[2], 25));
    // A rename, as the page sends it: one commit, one undo.
    t.run({ op: "params", set: { twice: "=w * 2" } });
    t.run({ op: "set", id: 1, name: "Arm tube" });
    t.run({ op: "set", id: 2, name: "Motor mount" });
    const renamed = (e) => renameIn(e, "w", "width");
    const rename = {
        op: "params",
        set: { width: params().w, twice: renamed(params().twice), w: null },
        values: [1, 2].map((id) => ({ id, key: Object.keys(t.item(id).exprs)[0], expr: renamed(Object.values(t.item(id).exprs)[0]) })),
    };
    const rev = t.revision();
    t.run(rename);
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual(params(), { top: 25, twice: "=width * 2", width: 30 });
    assert.deepStrictEqual([t.item(1).exprs, t.node("i1").x, t.item(1).dims[0]], [{ "dims.0": "=width" }, "=width", 30]);
    assert.deepStrictEqual([t.item(2).exprs, t.item(2).dims[1]], [{ "dims.1": "=width / 15" }, 2]);
    undo();
    assert.deepStrictEqual(params(), { top: 25, twice: "=w * 2", w: 30 });
    assert.deepStrictEqual([t.item(1).exprs, t.node("i1").x], [{ "dims.0": "=w" }, "=w"]);
    t.model.refresh(wasm[K + "document_redo"](t.doc));
    // Removing one in use is refused, naming its users; one no item uses goes.
    const refusal = (cmd) => {
        try {
            commandOps(t.model, cmd, { kernel: wasm, picks: docPicks(wasm, t.doc, t.model) });
        } catch (e) {
            return e.message;
        }
        return undefined;
    };
    assert.strictEqual(refusal({ op: "params", set: { width: null } }), "width is used by Arm tube, Motor mount");
    assert.strictEqual(refusal({ op: "params", set: { top: null } }), "top is used by Box 2");
    // ... unless the same command takes its users off it.
    assert.strictEqual(refusal({ op: "params", set: { top: null }, values: [{ id: 4, key: "Z", value: 25, expr: null }] }), undefined);
    t.run({ op: "params", set: { twice: null } });
    assert.deepStrictEqual(params(), { top: 25, width: 30 });
    assert.strictEqual(refusal({ op: "params", set: { width: 1 }, values: [{ id: 99, key: "dims.0", value: 1 }] }), "params: #99 is not an item");
    assert.strictEqual(refusal({ op: "params", set: {}, values: [{ id: 1, key: "dims.0", value: "x" }] }), "params: #1 `dims.0` is not a number");
    // An expression naming no parameter is refused in so many words: the kernel would refuse
    // its node, and the command's retry would make the item a stand-in.
    const rev2 = t.revision(), before2 = JSON.stringify(t.nodes());
    assert.throws(() => t.run({ op: "set", id: 1, exprs: { "dims.1": "=nope * 2" } }), (e) => e.message === "set: `nope` is not a parameter");
    assert.throws(() => t.run({ op: "set", id: 4, exprs: { "transform.scale": "=ghost" } }), (e) => e.message === "set: `ghost` is not a parameter");
    assert.deepStrictEqual([t.revision(), JSON.stringify(t.nodes())], [rev2, before2]);
    assert.strictEqual(refusal({ op: "params", set: { a: "=width + ghost" } }), "params: `ghost` is not a parameter");
    assert.strictEqual(refusal({ op: "params", values: [{ id: 1, key: "dims.0", value: 1, expr: "=nope" }] }), "params: `nope` is not a parameter");
    assert.strictEqual(refusal({ op: "params", set: { width: null, w2: 30 }, values: [{ id: 1, key: "dims.0", value: 30, expr: "=width" }, { id: 2, key: "dims.1", value: 2, expr: null }] }), "params: `width` is not a parameter");
    // ... and one the same command makes is known: `name = value` typed in a field.
    assert.strictEqual(refusal({ op: "params", set: { d1: 12 }, values: [{ id: 1, key: "dims.1", value: 12, expr: "=d1" }] }), undefined);
    assert.strictEqual(refusal({ op: "set", id: 1, exprs: { "dims.1": "=width / 2" } }), undefined);
    t.free();
}

// A body pattern made with expressions (its dialog's fields): `pattern` takes `exprs` as
// `set` does, its node fields the text.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 4 } });
    t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [4, 4, 4] });
    t.run({ op: "set", id: 1, place: { offset: [20, 0, 0], turn: [0, 0, 0] } });
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", axis: "z", count: 4, angle: 2 * Math.PI, instances: [3, 4, 5], exprs: { count: "=n" } });
    assert.deepStrictEqual([t.item(2).count, t.item(2).exprs, t.node("i2_at").count], [4, { count: "=n" }, "=n"]);
    assert.throws(() => t.run({ op: "pattern", id: 6, sources: [1], type: "circular", axis: "z", count: 3, angle: 2 * Math.PI, instances: [7, 8], exprs: { count: "=q" } }),
        (e) => e.message === "pattern: `q` is not a parameter");
    t.free();
}

// A cut-down hexacopter (spec, "Why"): the standoff's height `top_z - plate_t`, the arm
// sketch's offset `top_z / 2 + plate_t / 2`, the motor mount's X `arm_r`; the blade angle
// `-min(atan(pitch / (2 * pi * r)), 34 deg)` (`r` a length, so the ratio is a number). arm_r
// 275 -> 320, the rows the page would send (every expression evaluated, the changed ones):
// the mount moves 45 in X, nothing else moves.
{
    const t = fresh();
    const params = { plate_t: 2.5, top_z: 36, arm_r: 275, tube_r: 10, pitch: "=4.5 in", r: "=44 mm" };
    t.run({ op: "params", set: params });
    t.run({ op: "primitive", id: 1, kind: "cylinder", plane: "top", dims: [3, 33.5] });
    t.run({ op: "set", id: 1, name: "Standoff", exprs: { "dims.1": "=top_z - plate_t" } });
    t.run({ op: "sketch", id: 2, mode: "offset", base: "top", offset: 19.25 });
    t.run({ op: "set", id: 2, name: "Arm sketch", exprs: { offset: "=top_z / 2 + plate_t / 2" } });
    t.run({ op: "primitive", id: 3, kind: "box", plane: "top", dims: [20, 20, 5] });
    t.run({ op: "set", id: 3, name: "Motor mount", place: { offset: [275, 0, 0], turn: [0, 0, 0] }, exprs: { X: "=arm_r" } });
    t.run({ op: "primitive", id: 4, kind: "cylinder", plane: 2, dims: [10, 250] });
    t.run({ op: "set", id: 4, name: "Arm tube", exprs: { "dims.0": "=tube_r" } });
    // The numbers the expressions give are the ones typed.
    const exprsOf = () => [1, 2, 3, 4].flatMap((n) => Object.entries(t.item(n).exprs ?? {}).map(([key, expr]) => ({ n, key, expr })));
    const now = evalAll(wasm, t.doc, exprsOf().map((r) => r.expr)).map((r) => r.value);
    assert.deepStrictEqual(now, [33.5, 19.25, 275, 10]);
    const [blade] = evalAll(wasm, t.doc, ["=-min(atan(pitch / (2 * pi * r)), 34 deg)"]);
    assert.ok(Math.abs(blade.value * 180 / Math.PI - -22.46) < 0.01, JSON.stringify(blade));
    const frame = () => {
        wasm[K + "document_evaluate"](t.doc, false);
        return JSON.parse(wasm[K + "document_value"](t.doc, "i2_frame"));
    };
    const before = { standoff: solidNow(t, "i1").bounds, frame: frame(), mount: solidNow(t, "i3").bounds, tube: solidNow(t, "i4").bounds };
    assert.ok(close(before.standoff[5] - before.standoff[2], 33.5));
    // arm_r 320: one commit, the mount 45 along X.
    const next = { ...params, arm_r: 320 };
    const rows = exprsOf();
    const got = evalAll(wasm, t.doc, rows.map((r) => r.expr), { arm_r: next.arm_r });
    const values = rows.map((r, k) => ({ id: r.n, key: r.key, value: got[k].value })).filter((r, k) => Math.abs(got[k].value - now[k]) > 1e-12);
    assert.deepStrictEqual(values, [{ id: 3, key: "X", value: 320 }]);
    const rev = t.revision();
    t.run({ op: "params", set: { arm_r: 320 }, values });
    assert.strictEqual(t.revision(), rev + 1);
    const mount = solidNow(t, "i3").bounds;
    assert.ok(close(mount, before.mount.map((v, i) => (i % 3 === 0 ? v + 45 : v)), 1e-9), JSON.stringify([mount, before.mount]));
    assert.ok(close(solidNow(t, "i1").bounds, before.standoff, 1e-12));
    assert.ok(close(frame(), before.frame, 1e-12));
    assert.ok(close(solidNow(t, "i4").bounds, before.tube, 1e-12));
    t.free();
}

// A duplicate keeps its source's `exprs`, a direct field's text in its own node; one change
// of the parameter moves both, forge-resolved fields too, and one undo puts both back.
{
    const t = fresh();
    t.run({ op: "params", set: { w: 30 } });
    t.run({ op: "primitive", id: 1, kind: "coil", plane: "top", dims: [15, 2, 8, 4] });
    t.run({ op: "set", id: 1, exprs: { "dims.0": "=w / 2", "dims.1": "=w / 15" } });
    t.run({ op: "duplicate", ids: [1], copies: [2] });
    assert.deepStrictEqual(t.item(2).exprs, { "dims.0": "=w / 2", "dims.1": "=w / 15" });
    assert.deepStrictEqual([t.node("i2_wire").by[0], t.node("i2_circle").r], ["=w / 2", 2]);
    t.run({ op: "params", set: { w: 45 }, values: [1, 2].flatMap((id) => [{ id, key: "dims.0", value: 22.5 }, { id, key: "dims.1", value: 3 }]) });
    for (const n of [1, 2]) assert.deepStrictEqual([t.item(n).dims.slice(0, 2), t.node(`i${n}_circle`).r], [[22.5, 3], 3]);
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.deepStrictEqual(JSON.parse(wasm[K + "document_params"](t.doc)), { w: 30 });
    for (const n of [1, 2]) assert.deepStrictEqual([t.item(n).dims.slice(0, 2), t.node(`i${n}_circle`).r, t.item(n).exprs], [[15, 2], 2, { "dims.0": "=w / 2", "dims.1": "=w / 15" }]);
    t.free();
}

// A parameter change that moves a pattern's count, angle or spacing re-makes its instances
// as a direct `set` of the same numbers would (a row's `instances`: the ids a larger count
// takes), in the one commit; one undo takes back the parameter and the instances together.
{
    const box = (t) => {
        t.run({ op: "primitive", id: 1, kind: "box", plane: "top", dims: [4, 4, 4] });
        t.run({ op: "set", id: 1, place: { offset: [20, 0, 0], turn: [0, 0, 0] } });
    };
    const listOf = (t) => t.model.items().filter((i) => i.kind === "instance").map((i) => [i.id, t.item(i.id).name, t.item(i.id).index, solidNow(t, `i${i.id}`).bounds]);
    // The same pattern made with numbers: its instances' ids, names, indices and bounds.
    const direct = (fields, instances) => {
        const r = fresh();
        box(r);
        r.run({ op: "pattern", id: 2, sources: [1], type: "circular", axis: "z", ...fields, instances });
        const out = listOf(r);
        r.free();
        return out;
    };
    const same = (got, want) => {
        assert.deepStrictEqual(got.map((r) => r.slice(0, 3)), want.map((r) => r.slice(0, 3)));
        got.forEach((r, k) => assert.ok(close(r[3], want[k][3], 1e-6), `#${r[0]}: ${JSON.stringify(r[3])} != ${JSON.stringify(want[k][3])}`));
    };
    const t = fresh();
    t.run({ op: "params", set: { n: 4, ang: "=270 deg" } });
    box(t);
    t.run({ op: "pattern", id: 2, sources: [1], type: "circular", axis: "z", count: 4, angle: 3 * Math.PI / 2, instances: [3, 4, 5], exprs: { count: "=n", angle: "=ang" } });
    const before = JSON.stringify(t.nodes());
    same(listOf(t), direct({ count: 4, angle: 3 * Math.PI / 2 }, [3, 4, 5]));
    // Up: n 4 -> 6, the row names the new ids.
    const rev = t.revision();
    t.run({ op: "params", set: { n: 6 }, values: [{ id: 2, key: "count", value: 6, instances: [3, 4, 5, 6, 7] }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.item(2).count, t.item(2).instances, t.item(2).exprs], [6, [3, 4, 5, 6, 7], { count: "=n", angle: "=ang" }]);
    same(listOf(t), direct({ count: 6, angle: 3 * Math.PI / 2 }, [3, 4, 5, 6, 7]));
    // The angle alone: the instances follow, no id changes.
    t.run({ op: "params", set: { ang: "=180 deg" }, values: [{ id: 2, key: "angle", value: Math.PI }] });
    same(listOf(t), direct({ count: 6, angle: Math.PI }, [3, 4, 5, 6, 7]));
    // Down: n 6 -> 3, the ids past the count go.
    t.run({ op: "params", set: { n: 3 }, values: [{ id: 2, key: "count", value: 3 }] });
    assert.deepStrictEqual(t.item(2).instances, [3, 4]);
    for (const m of [5, 6, 7]) assert.strictEqual(t.node(`i${m}`), undefined);
    same(listOf(t), direct({ count: 3, angle: Math.PI }, [3, 4]));
    // Up with too few ids: refused, nothing written.
    refused(t, { op: "params", set: { n: 5 }, values: [{ id: 2, key: "count", value: 5 }] }, /^pattern: fewer `instances` ids than instances/);
    // Undo, three steps: back to the pattern of 4 and its parameters.
    for (let k = 0; k < 3; k++) t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.deepStrictEqual(JSON.parse(wasm[K + "document_params"](t.doc)), { n: 4, ang: "=270 deg" });
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    same(listOf(t), direct({ count: 4, angle: 3 * Math.PI / 2 }, [3, 4, 5]));
    t.free();
}


// ---- phase 2: sketch dimensions take expressions ----

// The hexagon plate of the dimension blocks: Sketch 1 on Top, a polygon r 104 (#2) and a hole
// at (80, 0) r 11 (#3), its records fix centre (1), distance centre-vertex:0 104 (2), diameter
// 22 (3), distance centre-hole 80 (4); `exprs` (record id -> text) on the records.
const plateRecords = (exprs = {}) => [
    { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
    { id: 2, kind: "distance", refs: [{ curve: 2, at: "centre" }, { curve: 2, at: "vertex:0" }], value: 104, driving: true },
    { id: 3, kind: "diameter", refs: [{ curve: 3, at: "curve" }], value: 22, driving: true },
    { id: 4, kind: "distance", refs: [{ curve: 2, at: "centre" }, { curve: 3, at: "centre" }], value: 80, driving: true },
].map((k) => (exprs[k.id] ? { ...k, expr: exprs[k.id] } : k));
function plateDoc(params, exprs) {
    const t = fresh();
    if (params) t.run({ op: "params", set: params });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 80, cy: 0, r: 11 } });
    t.run({ op: "edit", items: [{ id: 1, constraints: plateRecords(exprs) }] });
    return t;
}
const docParams = (t) => JSON.parse(wasm[K + "document_params"](t.doc));
const undoOnce = (t) => t.model.refresh(wasm[K + "document_undo"](t.doc));

// A record's `expr` round-trips: the head's `forge_constraints` holds it, a save and a load
// give the same records.
{
    const t = plateDoc({ hole_d: 22, plate_r: 104 }, { 2: "=plate_r", 3: "=hole_d" });
    assert.strictEqual(t.item(1).constraints[1].expr, "=plate_r");
    assert.strictEqual(t.item(1).constraints[2].expr, "=hole_d");
    assert.deepStrictEqual(t.node("i1").forge_constraints.map((k) => k.expr), [undefined, "=plate_r", "=hole_d", undefined]);
    const items = pageItems(t.model);
    const again = wasm[K + "document_load"](wasm[K + "document_save"](t.doc));
    assert.deepStrictEqual(pageItems(new Model(wasm, again)), items);
    wasm[K + "document_free"](again);
    t.free();
}

// A record's `expr` is checked where it is written: a dimension that drives, a text that
// begins with =, names the document has. Refused in the command's words, nothing applied.
{
    const t = plateDoc({ hole_d: 22, plate_r: 104 });
    const edit = (records) => ({ op: "edit", items: [{ id: 1, constraints: records }] });
    const horizontal = { id: 5, kind: "horizontal", refs: [{ curve: 2, at: "centre" }, { curve: 3, at: "centre" }], expr: "=hole_d" };
    refused(t, edit([...plateRecords(), horizontal]), /^edit: Sketch 1 › horizontal 5 is not a dimension: it takes no expression$/);
    const driven = plateRecords().map((k) => (k.id === 3 ? { ...k, driving: false, expr: "=hole_d" } : k));
    refused(t, edit(driven), /^edit: Sketch 1 › diameter 3 is driven: a driven dimension takes no expression$/);
    refused(t, edit(plateRecords({ 3: "=nope" })), /^edit: `nope` is not a parameter$/);
    refused(t, edit(plateRecords({ 3: "nope" })), /^edit: Sketch 1 › diameter 3: an expression begins with =$/);
    // A parameter and the record naming it, one command: one commit, one undo takes both.
    const rev = t.revision();
    t.run({ op: "params", set: { ring: 80 }, sketchEdits: [{ id: 1, constraints: plateRecords({ 4: "=ring" }) }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([docParams(t).ring, t.item(1).constraints[3].expr], [80, "=ring"]);
    undoOnce(t);
    assert.deepStrictEqual([docParams(t).ring, t.item(1).constraints[3].expr], [undefined, undefined]);
    t.free();
}

// A record written by another client naming no parameter is not checked again while it
// stays as it is: the sketch's other edits go through. Changed, it is checked.
{
    const t = plateDoc({ hole_d: 22 });
    const ghost = plateRecords({ 3: "=ghost" });
    t.raw({ op: "set", id: "i1", fields: { forge_constraints: ghost } });
    t.run({ op: "set", id: 1, name: "Plate" });
    assert.strictEqual(t.item(1).name, "Plate");
    t.run({ op: "edit", items: [{ id: 1, constraints: ghost.map((k) => (k.id === 4 ? { ...k, value: 70 } : k)) }] });
    refused(t, { op: "edit", items: [{ id: 1, constraints: ghost.map((k) => (k.id === 3 ? { ...k, value: 20 } : k)) }] }, /^edit: `ghost` is not a parameter$/);
    t.free();
}

// A parameter change writes the parameter and nothing else: the sketch nodes re-solve in the
// document and the forge reads them back (the curves, the record values). One undo takes it
// back.
const paramOps = (op) => op.ops.every((o) => o.op === "param");
{
    const t = plateDoc({ plate_r: 104, hole_d: 22, hole_ring: 80 }, { 2: "=plate_r", 3: "=hole_d", 4: "=hole_ring" });
    const polygon = t.item(2).shape;
    const before = JSON.stringify(t.nodes()), paramsBefore = docParams(t);
    let rev = t.revision();
    const { op: one } = t.run({ op: "params", set: { hole_d: 30 } });
    assert.deepStrictEqual(one.ops, [{ op: "param", name: "hole_d", value: 30 }]);
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(near(t.item(3).shape.r, 15), JSON.stringify(t.item(3).shape));
    assert.deepStrictEqual([t.item(1).constraints[2].value, t.item(1).constraints[2].expr], [30, "=hole_d"]);
    assert.deepStrictEqual(t.item(2).shape, polygon);
    undoOnce(t);
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(docParams(t), paramsBefore);
    // Two at once.
    rev = t.revision();
    const { op: two } = t.run({ op: "params", set: { plate_r: 120, hole_ring: 70 } });
    assert.ok(paramOps(two), JSON.stringify(two.ops));
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(near(t.item(2).shape.r, 120), JSON.stringify(t.item(2).shape));
    assert.ok(near(Math.hypot(t.item(3).shape.cx, t.item(3).shape.cy), 70), JSON.stringify(t.item(3).shape));
    undoOnce(t);
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    // A value the kernel refuses: refused whole, the parameter as it was.
    refused(t, { op: "params", set: { hole_d: -4 } }, /^Sketch 1 › diameter 3 = -4: a radius or a diameter must be positive$/);
    assert.deepStrictEqual(docParams(t), paramsBefore);
    refused(t, { op: "params", set: { plate_r: "=nope + 1" } }, /^params: `nope` is not a parameter$/);
    // A rename, as the panel sends it: the record's text changes, nothing moves.
    rev = t.revision();
    const { op } = t.run({ op: "params", set: { hole_d: null, hole: 22 }, values: [{ id: 1, key: "dim:3", expr: "=hole" }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.item(1).constraints[2].expr, t.item(1).constraints[2].value], ["=hole", 22]);
    assert.strictEqual(t.node("i1").constraints.find((k) => k.kind === "diameter").value, "=hole");
    assert.ok(!op.ops.some((o) => o.op === "set" && ["i2", "i3"].includes(o.id)), JSON.stringify(op.ops));
    undoOnce(t);
    // A rename that misses the record, and a delete, are refused in the kernel's validate's
    // words (the node reads the parameter); a body on the parameter is the forge's to name.
    refused(t, { op: "params", set: { hole_d: null, hole: 22 } }, /^i1: `constraints`: unknown name `hole_d`$/);
    refused(t, { op: "params", set: { hole_d: null } }, /^i1: `constraints`: unknown name `hole_d`$/);
    t.run({ op: "primitive", id: 9, kind: "box", plane: "top", dims: [22, 10, 10] });
    t.run({ op: "set", id: 9, exprs: { "dims.0": "=hole_d" } });
    refused(t, { op: "params", set: { hole_d: null } }, /^hole_d is used by Box 1$/);
    undoOnce(t);
    undoOnce(t);
    // Replace with its value: the link goes, the value stays.
    rev = t.revision();
    t.run({ op: "params", set: { hole_d: null }, values: [{ id: 1, key: "dim:3", expr: null }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([Object.hasOwn(t.item(1).constraints[2], "expr"), t.item(1).constraints[2].value, docParams(t).hole_d], [false, 22, undefined]);
    assert.strictEqual(t.node("i1").constraints.find((k) => k.kind === "diameter").value, 22);
    undoOnce(t);
    // A dimension row's checks.
    refused(t, { op: "params", values: [{ id: 1, key: "dim:3", value: 5 }] }, /^params: a dimension's value follows its expression$/);
    refused(t, { op: "params", values: [{ id: 1, key: "dim:99", expr: "=hole_d" }] }, /^params: Sketch 1 has no dimension 99$/);
    refused(t, { op: "params", values: [{ id: 2, key: "dim:3", expr: "=hole_d" }] }, /^params: #2 is not a sketch$/);
    // A sketch with no linked record builds no session.
    t.run({ op: "sketch", id: 10, mode: "offset", base: "top", offset: 20 });
    t.run({ op: "add", id: 11, kind: "circle", plane: 10, shape: { cx: 0, cy: 0, r: 5 } });
    t.run({ op: "edit", items: [{ id: 10, constraints: [{ id: 1, kind: "radius", refs: [{ curve: 11, at: "curve" }], value: 5, driving: true }] }] });
    const made = [];
    const kernel = t.model.kernel;
    t.model.kernel = new Proxy(kernel, {
        get(k, key) {
            const v = k[key];
            return key === K + "sketch_new" ? (...a) => { const h = v(...a); made.push(h); return h; } : v;
        },
    });
    try {
        t.run({ op: "params", set: { hole_d: 24 } });
    } finally {
        t.model.kernel = kernel;
    }
    // Sketch 1's: its check at the old values and at the new (the readback's, shared)
    assert.strictEqual(made.length, 2, "only Sketch 1 is solved");
    assert.ok(near(t.item(3).shape.r, 12));
    assert.strictEqual(t.item(11).shape.r, 5);
    t.free();
}

// The bodies built on a re-solved sketch follow it, no curve written: a plate's solid over the
// polygon and its hole, hole_d 22 -> 30.
{
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    t.run({ op: "surface", id: 4, loops: [[2], [3]], plane: 1 });
    t.run({ op: "solid", id: 5, from: 4, height: 2.5 });
    const volume = (r) => (3 * Math.sqrt(3) / 2 * 104 * 104 - Math.PI * r * r) * 2.5;
    assert.ok(close(solidNow(t, "i5").volume, volume(11), 1e-6), JSON.stringify(solidNow(t, "i5")));
    const { op } = t.run({ op: "params", set: { hole_d: 30 } });
    assert.deepStrictEqual(op.ops, [{ op: "param", name: "hole_d", value: 30 }]);
    wasm[K + "document_evaluate"](t.doc, true);
    assert.ok(close(solidNow(t, "i5").volume, volume(15), 1e-6), JSON.stringify(solidNow(t, "i5")));
    t.free();
}

// A 3-4-5 triangle, its lengths `exprs`: three lines, their ends coincident; `full`: line 3's
// start fixed and line 2 horizontal, so nothing is left free.
function triangleDoc(params, exprs, full = true) {
    const t = fresh();
    t.run({ op: "params", set: params });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 4, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 4, y0: 0, x1: 4, y1: 3 } });
    t.run({ op: "add", id: 4, kind: "line", plane: 1, shape: { x0: 4, y0: 3, x1: 0, y1: 0 } });
    const at = (curve, a) => ({ curve, at: a });
    const records = [
        { id: 1, kind: "coincident", refs: [at(2, "end"), at(3, "start")] },
        { id: 2, kind: "coincident", refs: [at(3, "end"), at(4, "start")] },
        { id: 3, kind: "coincident", refs: [at(4, "end"), at(2, "start")] },
        { id: 4, kind: "length", refs: [at(2, "curve")], value: 4, driving: true, expr: exprs[0] },
        { id: 5, kind: "length", refs: [at(3, "curve")], value: 3, driving: true, expr: exprs[1] },
        { id: 6, kind: "length", refs: [at(4, "curve")], value: 5, driving: true, expr: exprs[2] },
        ...(full ? [{ id: 7, kind: "fix", refs: [at(3, "start")] }, { id: 8, kind: "horizontal", refs: [at(2, "start"), at(2, "end")] }] : []),
    ];
    t.run({ op: "edit", items: [{ id: 1, constraints: records }] });
    return t;
}
const lengthOf = (s) => Math.hypot(s.x1 - s.x0, s.y1 - s.y0);

// A change the sketch cannot take is refused whole, naming the sketch and the dimension; one
// it takes only as a whole (scaled by 4) goes through, fully defined or free to move (the
// node lands where its solve does).
{
    const t = triangleDoc({ a: 4, b: 3, c: 5 }, ["=a", "=b", "=c"]);
    refused(t, { op: "params", set: { c: 10 } }, /^Sketch 1 › length 6 = 10: the sketch does not solve near coincident 1, coincident 2$/);
    assert.strictEqual(docParams(t).c, 5);
    t.free();
    const s = triangleDoc({ k: 1 }, ["=4*k", "=3*k", "=5*k"]);
    const rev = s.revision();
    s.run({ op: "params", set: { k: 4 } });
    assert.strictEqual(s.revision(), rev + 1);
    assert.deepStrictEqual([2, 3, 4].map((n) => near(lengthOf(s.item(n).shape), [16, 12, 20][n - 2])), [true, true, true], JSON.stringify([2, 3, 4].map((n) => s.item(n).shape)));
    assert.deepStrictEqual(s.item(1).constraints.slice(3, 6).map((k) => k.value), [16, 12, 20]);
    s.free();
    const u = triangleDoc({ k: 1 }, ["=4*k", "=3*k", "=5*k"], false);
    const was = u.revision();
    u.run({ op: "params", set: { k: 4 } });
    assert.strictEqual(u.revision(), was + 1);
    assert.strictEqual(u.statusOf("i1").state, "ok");
    assert.deepStrictEqual([2, 3, 4].map((n) => near(lengthOf(u.item(n).shape), [16, 12, 20][n - 2])), [true, true, true], JSON.stringify([2, 3, 4].map((n) => u.item(n).shape)));
    u.free();
    // a dimension that would shrink a line to a point
    const v = fresh();
    v.run({ op: "params", set: { d: 10 } });
    v.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    v.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    v.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }] },
        { id: 2, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }] },
        { id: 3, kind: "horizontal_distance", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }], value: 10, driving: true, expr: "=d" }] }] });
    refused(v, { op: "params", set: { d: 0 } }, /^Sketch 1 › horizontal distance 3 = 0: it would shrink Line \d+ to a point$/);
    v.free();
}

// A plain curve the sketch would move (an ellipse on the hole's centre) cannot follow a
// parameter: refused naming the parameter and the curve.
{
    const t = plateDoc({ hole_ring: 80 }, { 4: "=hole_ring" });
    t.run({ op: "add", id: 5, kind: "ellipse", plane: 1, shape: { cx: 80, cy: 0, rx: 4, ry: 2 } });
    t.run({ op: "edit", items: [{ id: 1, constraints: [...plateRecords({ 4: "=hole_ring" }), { id: 5, kind: "coincident", refs: [{ curve: 5, at: "centre" }, { curve: 3, at: "centre" }] }] }] });
    refused(t, { op: "params", set: { hole_ring: 70 } }, /^hole_ring moves Ellipse 1, which cannot follow a parameter$/);
    t.free();
}

// An angle: its expression the language's (radians; `30 deg` for degrees), stored in radians.
{
    const t = fresh();
    t.run({ op: "params", set: { t: "=30 deg" } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10 * Math.cos(Math.PI / 6), y1: 10 * Math.sin(Math.PI / 6) } });
    const at = (curve, a) => ({ curve, at: a });
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "coincident", refs: [at(2, "start"), at(3, "start")] },
        { id: 2, kind: "fix", refs: [at(2, "start")] },
        { id: 3, kind: "horizontal", refs: [at(2, "start"), at(2, "end")] },
        { id: 4, kind: "angle", refs: [at(2, "curve"), at(3, "curve")], value: Math.PI / 6, driving: true, expr: "=t" },
    ] }] });
    t.run({ op: "params", set: { t: "=45 deg" } });
    assert.ok(Math.abs(t.item(1).constraints[3].value - Math.PI / 4) < 1e-12);
    const a = t.item(2).shape, b = t.item(3).shape;
    const deg = (Math.atan2(b.y1 - b.y0, b.x1 - b.x0) - Math.atan2(a.y1 - a.y0, a.x1 - a.x0)) * 180 / Math.PI;
    assert.ok(Math.abs(Math.abs(deg) - 45) < 1e-9, String(deg));
    t.free();
}

// An expression that does not evaluate: refused naming the dimension, in the kernel's words.
{
    const t = plateDoc({ a: 104, b: 1 }, { 2: "=a" });
    refused(t, { op: "params", set: { a: "=b", b: "=a" } }, /^Sketch 1 › distance 2: .*cycle/);
    t.free();
}

// Copy to plane keeps the records' expressions, remapped to the copy's curves: one parameter
// change re-solves both sketches, in one commit.
{
    const t = plateDoc({ plate_r: 104, hole_d: 22 }, { 2: "=plate_r", 3: "=hole_d" });
    t.run({ op: "sketch_copy", sketch: 1, id: 4, copies: [5, 6], offset: 36 });
    const ks = t.item(4).constraints;
    assert.deepStrictEqual([ks[1].expr, ks[1].refs.map((r) => r.curve), ks[2].expr, ks[2].refs.map((r) => r.curve)], ["=plate_r", [5, 5], "=hole_d", [6]]);
    const rev = t.revision();
    const { op } = t.run({ op: "params", set: { hole_d: 18 } });
    assert.ok(paramOps(op), JSON.stringify(op.ops));
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([3, 6].map((n) => near(t.item(n).shape.r, 9)), [true, true]);
    t.free();
}

// Copy to plane and the source's plane expression: an offset the command gives drops it (the
// copy sits where it was asked to), one it leaves out keeps it, a mode that reads no offset
// drops it; an expression the command gives is the copy's.
{
    const t = fresh();
    t.run({ op: "params", set: { h: 5 } });
    t.run({ op: "add", id: 9, kind: "line", plane: "top", shape: { x0: 0, y0: 0, x1: 4, y1: 0 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 5 });
    t.run({ op: "set", id: 1, exprs: { offset: "=h" } });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 0, cy: 0, r: 3 } });
    assert.strictEqual(t.node("i1_frame").offset, "=h");
    t.run({ op: "sketch_copy", sketch: 1, id: 3, copies: [4], offset: 36 });
    assert.deepStrictEqual([t.item(3).offset, t.item(3).exprs?.offset], [36, undefined]);
    assert.deepStrictEqual(t.node("i3_frame"), { id: "i3_frame", kind: "frame.offset", base: "xy", offset: 36 });
    t.run({ op: "sketch_copy", sketch: 1, id: 5, copies: [6], base: "front" });
    assert.deepStrictEqual([t.item(5).offset, t.item(5).exprs?.offset, t.node("i5_frame").offset], [5, "=h", "=h"]);
    t.run({ op: "sketch_copy", sketch: 1, id: 7, copies: [8], mode: "angle", hinge: 9, tilt: 30 * D });
    assert.strictEqual(t.item(7).exprs?.offset, undefined);
    t.run({ op: "sketch_copy", sketch: 1, id: 10, copies: [11], offset: 25, exprs: { offset: "=h * 5" } });
    assert.deepStrictEqual([t.item(10).offset, t.item(10).exprs, t.node("i10_frame").offset], [25, { offset: "=h * 5" }, "=h * 5"]);
    t.run({ op: "params", set: { h: 6 }, values: [{ id: 10, key: "offset", value: 30 }, { id: 1, key: "offset", value: 6 }, { id: 5, key: "offset", value: 6 }] });
    assert.strictEqual(t.item(10).offset, 30);
    wasm[K + "document_evaluate"](t.doc, false);
    assert.ok(close(JSON.parse(wasm[K + "document_value"](t.doc, "i10_frame")).slice(0, 3), [0, 0, 30], 1e-12), wasm[K + "document_value"](t.doc, "i10_frame"));
    refused(t, { op: "sketch_copy", sketch: 1, id: 12, copies: [13], offset: 25, exprs: { offset: "=ghost" } }, /^sketch_copy: `ghost` is not a parameter$/);
    t.free();
}

// A duplicated sketch keeps the records' expressions: one change re-solves both.
{
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    t.run({ op: "duplicate", ids: [1], copies: [4, 5, 6] });
    assert.strictEqual(t.item(4).constraints[2].expr, "=hole_d");
    assert.ok(paramOps(t.run({ op: "params", set: { hole_d: 18 } }).op));
    assert.deepStrictEqual([3, 6].map((n) => near(t.item(n).shape.r, 9)), [true, true]);
    t.free();
}

// A sketch pattern's and a mirror's copies follow the source's dimension through the records
// the session made (no `expr` of their own); the pattern's angle record takes one too.
{
    const t = plateDoc({ hole_d: 22, step: "=60 deg" }, { 3: "=hole_d" });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [3], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8, 9, 10] });
    const holes = [3, ...t.model.items().filter((it) => it.kind === "circle" && it.id !== 3).map((it) => it.id)];
    assert.strictEqual(holes.length, 6);
    assert.deepStrictEqual(t.item(1).constraints.filter((k) => k.expr !== undefined).map((k) => k.id), [3]);
    const rev = t.revision();
    assert.ok(paramOps(t.run({ op: "params", set: { hole_d: 18 } }).op));
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual(holes.map((n) => near(t.item(n).shape.r, 9)), holes.map(() => true), JSON.stringify(holes.map((n) => t.item(n).shape)));
    // The pattern's angle: linked to `step`, 60 -> 50 re-spaces the copies.
    const angle = t.item(1).constraints.find((k) => k.kind === "angle");
    t.run({ op: "edit", items: [{ id: 1, constraints: t.item(1).constraints.map((k) => (k.id === angle.id ? { ...k, expr: "=step" } : k)) }] });
    // The plate leaves the holes free to turn about the centre: the steps between them, from
    // the source on, are what the angle holds.
    const steps = () => {
        const at = holes.map((n) => Math.atan2(t.item(n).shape.cy, t.item(n).shape.cx) * 180 / Math.PI);
        return at.map((a) => Math.round(((a - at[0]) % 360 + 360) % 360 * 1e6) / 1e6).sort((x, y) => x - y);
    };
    assert.deepStrictEqual(steps(), [0, 60, 120, 180, 240, 300]);
    t.run({ op: "params", set: { step: "=50 deg" } });
    assert.deepStrictEqual(steps(), [0, 50, 100, 150, 200, 250]);
    t.free();
    // A mirror about a line.
    const m = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    m.run({ op: "add", id: 4, kind: "line", plane: 1, shape: { x0: 0, y0: -50, x1: 0, y1: 50 } });
    m.run({ op: "sketch_mirror", sketch: 1, ids: [3], line: 4, copies: [5] });
    assert.ok(paramOps(m.run({ op: "params", set: { hole_d: 18 } }).op));
    assert.deepStrictEqual([3, 5].map((n) => near(m.item(n).shape.r, 9)), [true, true], JSON.stringify([3, 5].map((n) => m.item(n).shape)));
    m.free();
}

// The hexacopter's top plate as the tutorial builds it (the phase 1 block above has the rest):
// a hexagon r `plate_r`, a hole `hole_d` at `hole_ring` patterned six times about the centre,
// a surface over them and a solid `plate_t` thick. plate_r 110 and hole_d 18 together: one
// commit re-solves the sketch and rebuilds the plate; one undo puts all of it back.
{
    const t = plateDoc({ plate_r: 104, hole_d: 22, hole_ring: 80, plate_t: 2.5 }, { 2: "=plate_r", 3: "=hole_d", 4: "=hole_ring" });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [3], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8, 9, 10] });
    const holes = [3, ...t.model.items().filter((it) => it.kind === "circle" && it.id !== 3).map((it) => it.id)];
    assert.strictEqual(holes.length, 6);
    t.run({ op: "surface", id: 11, loops: [[2], ...holes.map((n) => [n])], plane: 1 });
    t.run({ op: "solid", id: 12, from: 11, height: 2.5 });
    t.run({ op: "set", id: 12, exprs: { height: "=plate_t" } });
    const volume = (R, r) => (3 * Math.sqrt(3) / 2 * R * R - 6 * Math.PI * r * r) * 2.5;
    const xs = (b) => [b[0], b[3]];
    const before = solidNow(t, "i12"), nodes = JSON.stringify(t.nodes()), params = docParams(t);
    assert.ok(close(xs(before.bounds), [-104, 104], 1e-6), JSON.stringify(before.bounds));
    assert.ok(close(before.volume, volume(104, 11), 1e-6), JSON.stringify(before));
    const rev = t.revision();
    t.run({ op: "params", set: { plate_r: 110, hole_d: 18 } });
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(near(t.item(2).shape.r, 110), JSON.stringify(t.item(2).shape));
    for (const n of holes) {
        const s = t.item(n).shape;
        assert.ok(near(s.r, 9) && near(Math.hypot(s.cx, s.cy), 80), `#${n} ${JSON.stringify(s)}`);
    }
    const after = solidNow(t, "i12");
    assert.ok(close(xs(after.bounds), [-110, 110], 1e-6), JSON.stringify(after.bounds));
    assert.ok(close(after.volume, volume(110, 9), 1e-6), JSON.stringify(after));
    undoOnce(t);
    assert.deepStrictEqual(docParams(t), params);
    assert.strictEqual(JSON.stringify(t.nodes()), nodes);
    const back = solidNow(t, "i12");
    assert.ok(close(back.bounds, before.bounds, 1e-9) && close(back.volume, before.volume, 1e-9), JSON.stringify(back));
    t.free();
}
// ---- phase 3: a field follows a body; renames through the kernel ----

// A rename is the kernel's `param_rename`, first in the one commit, and the forge's own records
// (`meta.forge.exprs`, a sketch record's `expr`) renamed beside it: a direct node field, a
// record, a forge-resolved key, another parameter and a variant all follow; one undo puts every
// byte back. (Phase 2's rename removed the old parameter, which a variant naming it refused.)
{
    const t = plateDoc({ hole_d: 22, b: "=hole_d + 1" }, { 3: "=hole_d" });
    t.run({ op: "primitive", id: 10, kind: "box", plane: "top", dims: [44, 10, 10] });
    t.run({ op: "set", id: 10, exprs: { "dims.0": "=hole_d * 2" } });
    t.run({ op: "primitive", id: 11, kind: "coil", plane: "top", dims: [15, 2, 8, 4] });
    t.run({ op: "set", id: 11, exprs: { "dims.1": "=hole_d / 11" } });
    t.raw({ op: "variants", variants: [{ name: "big", params: { hole_d: 30 } }] });
    const variants = () => JSON.parse(wasm[K + "document_save"](t.doc)).configurations;
    const nodes0 = JSON.stringify(t.nodes()), params0 = docParams(t), variants0 = JSON.stringify(variants());
    const rev = t.revision();
    const { op } = t.run({ op: "params", rename: { from: "hole_d", to: "hole" } });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual(op.ops[0], { op: "param_rename", from: "hole_d", to: "hole" });
    assert.ok(!op.ops.some((o) => o.op === "param"), JSON.stringify(op.ops));
    assert.deepStrictEqual(docParams(t), { hole: 22, b: "=hole + 1" });
    assert.deepStrictEqual([t.node("i10").x, t.item(10).exprs, t.node("i10").meta.forge.exprs], ["=hole * 2", { "dims.0": "=hole * 2" }, { "dims.0": "=hole * 2" }]);
    assert.strictEqual(t.item(1).constraints.find((k) => k.id === 3).expr, "=hole");
    assert.deepStrictEqual([t.item(11).exprs, t.node("i11_circle").r], [{ "dims.1": "=hole / 11" }, 2]);
    assert.deepStrictEqual(variants()[0].params, { hole: 30 });
    undoOnce(t);
    assert.deepStrictEqual([JSON.stringify(t.nodes()), docParams(t), JSON.stringify(variants())], [nodes0, params0, variants0]);
    t.model.refresh(wasm[K + "document_redo"](t.doc));
    // Refused in the kernel's words: a name taken, a function's, a node's; and with a `set` of
    // either name in the same command.
    refused(t, { op: "params", rename: { from: "hole", to: "b" } }, /^params: .*`b` is already a parameter$/);
    refused(t, { op: "params", rename: { from: "hole", to: "max" } }, /^params: .*`max` is a function name or keyword/);
    refused(t, { op: "params", rename: { from: "hole", to: "i3" } }, /^params: .*`i3` is both a parameter and a node$/);
    refused(t, { op: "params", rename: { from: "nope", to: "x" } }, /^params: .*no parameter `nope`$/);
    refused(t, { op: "params", rename: { from: "hole", to: "h2" }, set: { hole: 3 } }, /^params: a rename and a `set` of `hole`/);
    refused(t, { op: "params", rename: { from: "hole", to: "h2" }, set: { h2: 3 } }, /^params: a rename and a `set` of `h2`/);
    refused(t, { op: "params", rename: { from: "hole" } }, /^params: `rename` takes `from` and `to`/);
    t.free();
}

// A direct field's expression is read off its node, the meta's only where the node holds a
// number: a rename by another client (a raw `param_rename`, which leaves `meta.forge.exprs`
// as it was) shows. X / Y / Z come back out of the `=(text) - k` the node holds, on both sides
// of the plane's point.
{
    for (const off of [5, -5]) {
        const t = fresh();
        t.run({ op: "params", set: { arm_r: 275, w: 20 } });
        t.run({ op: "sketch", id: 1, mode: "offset", base: "right", offset: off });
        t.run({ op: "primitive", id: 2, kind: "box", plane: 1, dims: [20, 20, 5] });
        t.run({ op: "set", id: 2, place: { offset: [270, 0, 0], turn: [0, 0, 0] }, exprs: { X: "=arm_r", "dims.0": "=w" } });
        assert.strictEqual(t.node("i2").by[0], off > 0 ? "=(arm_r) - 5" : "=(arm_r) + 5");
        assert.deepStrictEqual(t.item(2).exprs, { X: "=arm_r", "dims.0": "=w" });
        t.raw({ op: "param_rename", from: "arm_r", to: "arm" });
        t.raw({ op: "param_rename", from: "w", to: "width" });
        assert.deepStrictEqual(t.node("i2").meta.forge.exprs, { X: "=arm_r", "dims.0": "=w" });
        assert.deepStrictEqual(t.item(2).exprs, { X: "=arm", "dims.0": "=width" });
        assert.deepStrictEqual(pageItems(t.model).find((c) => c.id === 2).exprs, { X: "=arm", "dims.0": "=width" });
        // A command writing the item writes the meta from what it read: the two agree again.
        t.run({ op: "set", id: 2, name: "Mount" });
        assert.deepStrictEqual(t.node("i2").meta.forge.exprs, { X: "=arm", "dims.0": "=width" });
        assert.strictEqual(t.node("i2").by[0], off > 0 ? "=(arm) - 5" : "=(arm) + 5");
        t.free();
    }
    // The wrapper's inverse, both signs of k; anything else is not the wrapper.
    for (const k of [5, -5, 2.5, -0.125]) assert.strictEqual(inverseOfPlaced(k < 0 ? `=(a + (b)) + ${-k}` : `=(a + (b)) - ${k}`, k), "=a + (b)");
    assert.strictEqual(inverseOfPlaced("=(a) - 5", -5), undefined);
    assert.strictEqual(inverseOfPlaced("=(a) - 5", 4), undefined);
    assert.strictEqual(inverseOfPlaced("=a - 5", 5), undefined);
    assert.strictEqual(inverseOfPlaced("=(a) - 5"), "=a");
}

// Two plates and a standoff between them, the standoff's height following the plates: the
// bottom plate 2.5 thick on Top, the top plate at Z `top_z`.
function plates({ top_z = 36 } = {}) {
    const t = fresh();
    t.run({ op: "params", set: { top_z } });
    t.run({ op: "primitive", id: 20, kind: "box", plane: "top", dims: [60, 60, 2.5] });
    t.run({ op: "set", id: 20, name: "Bottom plate" });
    t.run({ op: "primitive", id: 21, kind: "box", plane: "top", dims: [60, 60, 2.5] });
    t.run({ op: "set", id: 21, name: "Top plate", place: { offset: [0, 0, top_z], turn: [0, 0, 0] }, exprs: { Z: "=top_z" } });
    t.run({ op: "primitive", id: 22, kind: "cylinder", plane: "top", dims: [3, 30] });
    t.run({ op: "set", id: 22, name: "Standoff", place: { offset: [20, 0, 2.5], turn: [0, 0, 0] } });
    return t;
}
const zSpan = (t, id) => {
    const b = solidNow(t, id).bounds;
    return [b[2], b[5]];
};

// A direct field may follow bodies: the node holds the text, the document builds it after the
// plates (its dependency edges), and a parameter that moves a plate moves the standoff's top
// with no row of its own.
{
    const t = plates();
    t.run({ op: "set", id: 22, exprs: { "dims.1": "=i21.min.z - i20.max.z" } });
    assert.strictEqual(t.node("i22_inner")?.h ?? t.node("i22").h ?? t.nodes().find((n) => n.id.startsWith("i22") && n.h !== undefined).h, "=i21.min.z - i20.max.z");
    wasm[K + "document_evaluate"](t.doc, false);
    assert.ok(close(zSpan(t, "i22"), [2.5, 36], 1e-9), JSON.stringify(zSpan(t, "i22")));
    const rev = t.revision();
    t.run({ op: "params", set: { top_z: 40 }, values: [{ id: 21, key: "Z", value: 40 }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(close(zSpan(t, "i22"), [2.5, 40], 1e-9), JSON.stringify(zSpan(t, "i22")));
    assert.deepStrictEqual(t.item(22).exprs, { "dims.1": "=i21.min.z - i20.max.z" });
    t.free();
}

// A forge-resolved field may not follow a body (the forge would have to re-solve and commit it
// after every rebuild): a sketch dimension, directly or through a parameter, and an `exprs` key
// with no node field of its own. Refused naming the field and the path.
{
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    const withExpr = (expr) => t.item(1).constraints.map((k) => (k.id === 2 ? { ...k, expr } : k));
    refused(t, { op: "edit", items: [{ id: 1, constraints: withExpr("=i3.max.z") }] }, /^edit: Sketch 1 › distance 2 follows parameters, not a body \(i3\.max\.z\)$/);
    t.run({ op: "params", set: { h: "=i3.min.z" } });
    refused(t, { op: "edit", items: [{ id: 1, constraints: withExpr("=h") }] }, /^edit: Sketch 1 › distance 2 follows parameters, not a body \(i3\.min\.z\)$/);
    t.run({ op: "primitive", id: 5, kind: "coil", plane: "top", dims: [15, 2, 8, 4] });
    refused(t, { op: "set", id: 5, exprs: { "dims.1": "=i3.max.z / 10" } }, /^set: Coil 1 wire follows parameters, not a body \(i3\.max\.z\)$/);
    refused(t, { op: "params", values: [{ id: 5, key: "dims.1", value: 2, expr: "=h" }] }, /^params: Coil 1 wire follows parameters, not a body \(i3\.min\.z\)$/);
    refused(t, { op: "params", values: [{ id: 1, key: "dim:2", expr: "=h * 2" }] }, /^params: Sketch 1 › distance 2 follows parameters, not a body \(i3\.min\.z\)$/);
    // A parameter changed to read a body, while a dimension uses it, is refused the same way.
    t.run({ op: "params", set: { g: 104 } });
    t.run({ op: "edit", items: [{ id: 1, constraints: withExpr("=g") }] });
    refused(t, { op: "params", set: { g: "=i3.max.x" } }, /^params: Sketch 1 › distance 2 follows parameters, not a body \(i3\.max\.x\)$/);
    t.free();
}

// A field may not follow its own item, nor a body built from it.
{
    const t = plates();
    refused(t, { op: "set", id: 21, exprs: { "dims.2": "=i21.max.z" } }, /^set: Top plate cannot follow itself$/);
    t.run({ op: "primitive", id: 23, kind: "box", plane: "top", dims: [4, 4, 4] });
    t.run({ op: "join", id: 24, parts: [22, 23] });
    refused(t, { op: "set", id: 22, exprs: { "dims.1": "=i24.max.z" } }, /^set: Join 1 is built from Standoff: Standoff cannot follow it$/);
    t.free();
}

// Deleting a body a field follows is refused, naming the fields; `replace` rows write each
// follower's value (its expression dropped) and the delete goes, in one commit.
{
    const t = plates();
    t.run({ op: "set", id: 22, exprs: { "dims.1": "=i21.min.z - i20.max.z" } });
    t.run({ op: "params", set: { gap: "=i21.min.z - i20.max.z" } });
    wasm[K + "document_evaluate"](t.doc, false);
    refused(t, { op: "delete", ids: [21] }, /^Top plate is followed by Standoff height, gap$/);
    refused(t, { op: "delete", ids: [21], replace: [{ id: 22, key: "dims.1", value: 33.5 }] }, /^Top plate is followed by gap$/);
    const rev = t.revision();
    t.run({ op: "delete", ids: [21], replace: [{ id: 22, key: "dims.1", value: 33.5 }, { param: "gap", value: 33.5 }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.strictEqual(t.node("i21"), undefined);
    assert.deepStrictEqual([t.item(22).exprs, t.item(22).dims[1]], [undefined, 33.5]);
    assert.deepStrictEqual(docParams(t), { top_z: 36, gap: 33.5 });
    assert.ok(close(zSpan(t, "i22"), [2.5, 36], 1e-9), JSON.stringify(zSpan(t, "i22")));
    // A body nothing follows deletes as before.
    t.run({ op: "delete", ids: [20] });
    assert.strictEqual(t.node("i20"), undefined);
    t.free();
}
// The cut-down hexacopter of phase 1 with its two plates: the standoff's height follows them
// (`=i<top>.min.z - i<bottom>.max.z`, not `top_z - plate_t`). After a full evaluate it is 33.5;
// top_z 36 -> 40, one `params` commit with the rows the page sends (no row for the standoff:
// it reads a body), puts it at 37.5; one undo puts both back.
{
    const t = fresh();
    const params = { plate_t: 2.5, top_z: 36, arm_r: 275, tube_r: 10, pitch: "=4.5 in", r: "=44 mm" };
    t.run({ op: "params", set: params });
    t.run({ op: "primitive", id: 5, kind: "box", plane: "top", dims: [200, 200, 2.5] });
    t.run({ op: "set", id: 5, name: "Bottom plate", exprs: { "dims.2": "=plate_t" } });
    t.run({ op: "primitive", id: 6, kind: "box", plane: "top", dims: [200, 200, 2.5] });
    t.run({ op: "set", id: 6, name: "Top plate", place: { offset: [0, 0, 36], turn: [0, 0, 0] }, exprs: { "dims.2": "=plate_t", Z: "=top_z" } });
    t.run({ op: "primitive", id: 1, kind: "cylinder", plane: "top", dims: [3, 33.5] });
    t.run({ op: "set", id: 1, name: "Standoff", place: { offset: [80, 0, 2.5], turn: [0, 0, 0] }, exprs: { "dims.1": "=i6.min.z - i5.max.z" } });
    t.run({ op: "sketch", id: 2, mode: "offset", base: "top", offset: 19.25 });
    t.run({ op: "set", id: 2, name: "Arm sketch", exprs: { offset: "=top_z / 2 + plate_t / 2" } });
    t.run({ op: "primitive", id: 3, kind: "box", plane: "top", dims: [20, 20, 5] });
    t.run({ op: "set", id: 3, name: "Motor mount", place: { offset: [275, 0, 0], turn: [0, 0, 0] }, exprs: { X: "=arm_r" } });
    const height = () => {
        const b = solidNow(t, "i1").bounds;
        return b[5] - b[2];
    };
    wasm[K + "document_evaluate"](t.doc, false);
    assert.ok(close(height(), 33.5, 1e-9), String(height()));
    assert.deepStrictEqual(evalAll(wasm, t.doc, ["=i6.min.z - i5.max.z"]), [{ value: 33.5 }]);
    const nodes = JSON.stringify(t.nodes()), rev = t.revision();
    // The rows the page sends (forge.js `recomputeFor`): every expression that reads no body,
    // evaluated under top_z 40, the changed ones -- the plate's Z and the arm sketch's offset.
    const rows = [5, 6, 1, 2, 3].flatMap((n) => Object.entries(t.item(n).exprs ?? {}).map(([key, expr]) => ({ n, key, expr })));
    const moved = rows.filter((r) => !readsGeometry(r.expr, docParams(t)));
    const got = evalAll(wasm, t.doc, moved.map((r) => r.expr), { top_z: 40 });
    const values = moved.map((r, k) => ({ id: r.n, key: r.key, value: got[k].value, was: evalAll(wasm, t.doc, [r.expr])[0].value })).filter((r) => r.value !== r.was).map(({ was, ...r }) => r);
    assert.deepStrictEqual(values, [{ id: 6, key: "Z", value: 40 }, { id: 2, key: "offset", value: 21.25 }]);
    t.run({ op: "params", set: { top_z: 40 }, values });
    assert.strictEqual(t.revision(), rev + 1);
    assert.ok(close(height(), 37.5, 1e-9), String(height()));
    assert.deepStrictEqual(t.item(1).exprs, { "dims.1": "=i6.min.z - i5.max.z" });
    undoOnce(t);
    assert.deepStrictEqual(docParams(t).top_z, 36);
    assert.strictEqual(JSON.stringify(t.nodes()), nodes);
    assert.ok(close(height(), 33.5, 1e-9), String(height()));
    t.free();
}
// ---- phase 4: sketches on the node ----

// The plate's node lists, as the forge's session of Sketch 1 gives them (`sketchLists`): its
// polygon and hole, the curve entities construction, the polygon's own constraints, then the
// applied records, `distance 2` as its expression.
const PLATE_IDS = [["2:centre", false], ["2:ring", true], ...[0, 1, 2, 3, 4, 5].map((i) => [`2:vertex:${i}`, false]),
    ...[0, 1, 2, 3, 4, 5].map((i) => [`2:side:${i}`, true]), ["3:centre", false], ["3:curve", true]];
const PLATE_CONSTRAINTS = [
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ kind: "point_on_circle", point: `2:vertex:${i}`, circle: "2:ring" })),
    ...[1, 2, 3, 4, 5].map((i) => ({ kind: "equal_length", a: "2:side:0", b: `2:side:${i}` })),
    { kind: "fix", entity: "2:centre" },
    { kind: "distance", a: "2:centre", b: "2:vertex:0", value: "=plate_r" },
    { kind: "diameter", circle: "3:curve", value: 22 },
    { kind: "distance", a: "2:centre", b: "3:centre", value: 80 }];
const statusOn = (t, id) => JSON.parse(wasm[K + "document_evaluate"](t.doc, true)).find((s) => s.id === id);
const pointsOf = (node) => Object.fromEntries((node.entities ?? []).filter((e) => e.point).map((e) => [e.id, e.point]));
{
    const t = plateDoc({ plate_r: 104 }, { 2: "=plate_r" });
    const i1 = t.node("i1");
    assert.deepStrictEqual(i1.entities.map((e) => [e.id, e.construction === true]), PLATE_IDS);
    assert.deepStrictEqual(i1.constraints, PLATE_CONSTRAINTS);
    assert.deepStrictEqual(i1.forge_constraints, plateRecords({ 2: "=plate_r" }));
    assert.deepStrictEqual(pointsOf(i1)["3:centre"], [80, 0]);
    assert.deepStrictEqual(pointsOf(i1)["2:centre"], [0, 0]);
    assert.strictEqual(statusOn(t, "i1").state, "ok", JSON.stringify(statusOn(t, "i1")));
    // A move: the hole's shape alone, as a drag commits it, rewrites its centre in that commit.
    const rev = t.revision();
    const { op } = t.run({ op: "edit", items: [{ id: 3, shape: { cx: 70, cy: 0, r: 11 } }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual(pointsOf(t.node("i1"))["3:centre"], [70, 0]);
    assert.ok(op.ops.some((o) => o.op === "set" && o.id === "i1" && o.fields.entities), JSON.stringify(op.ops));
    // Untouched: a body on Top names no sketch node.
    const box = t.run({ op: "primitive", id: 9, kind: "box", plane: "top", dims: [10, 10, 10] });
    assert.ok(!box.op.ops.some((o) => o.id === "i1"), JSON.stringify(box.op.ops));
    // A red record: a second distance to the hole's centre, 90 while distance 4 holds it at
    // 80, stays a record and is not a constraint.
    const red = { id: 5, kind: "distance", refs: [{ curve: 2, at: "centre" }, { curve: 3, at: "centre" }], value: 90, driving: true };
    t.run({ op: "edit", items: [{ id: 1, constraints: [...plateRecords({ 2: "=plate_r" }), red] }] });
    assert.deepStrictEqual(t.node("i1").forge_constraints.at(-1), red);
    assert.deepStrictEqual(t.node("i1").constraints, PLATE_CONSTRAINTS);
    assert.strictEqual(statusOn(t, "i1").state, "ok");
    // Another client sets the parameter: the node still solves.
    t.raw({ op: "param", name: "plate_r", value: 120 });
    assert.strictEqual(statusOn(t, "i1").state, "ok", JSON.stringify(statusOn(t, "i1")));
    t.free();
}
// No records: a sketch with curves and no records keeps no lists, its node as phase 3 wrote it.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 20, cy: 0, r: 4 } });
    assert.strictEqual(JSON.stringify(t.node("i1")), '{"id":"i1","kind":"sketch","name":"Sketch 1","meta":{"forge":{"kind":"sketch","mode":"offset","hinge":null,"path":null,"face":null,"mid":null,"points":null}},"frame":"i1_frame"}');
    // records, then none again: the lists go
    t.run({ op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }] }] }] });
    assert.strictEqual(t.node("i1").entities.length, 5);
    t.run({ op: "edit", items: [{ id: 1, constraints: [] }] });
    assert.deepStrictEqual([t.node("i1").entities, t.node("i1").constraints], [undefined, undefined]);
    t.free();
}
// The guard: the kernel refuses a sketch the forge's session holds (a line 1e-10 long, which
// the forge's collapse test skips as tiny to begin with and the kernel's does not): the command
// is refused in the forge's words, nothing applied.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 20, y0: 0, x1: 20 + 1e-10, y1: 0 } });
    refused(t, { op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }] }] }] },
        /^Sketch 1: the document cannot hold the sketch the forge solved: fix 1 shrinks Line 2 to a point$/);
    t.free();
}
// A curve a record names reads the sketch's solved node: `curve.from_sketch` (one entity) or
// `curve.from_sketch_chain` (its sides), the whole shape in `meta.forge.shape`; the page reads
// the same items.
const IDENTITY = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const beziersOf = (t, id) => {
    wasm[K + "document_evaluate"](t.doc, true);
    return Float32Array.from(wasm[K + "document_result_beziers"](t.doc, id, IDENTITY));
};
const curveItems = (t) => pageItems(t.model).filter((c) => c.kind !== "sketch");
{
    const t = fresh();
    t.run({ op: "params", set: { plate_r: 104 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 80, cy: 0, r: 11 } });
    const items = curveItems(t);
    t.run({ op: "edit", items: [{ id: 1, constraints: plateRecords({ 2: "=plate_r" }) }] });
    assert.deepStrictEqual(t.node("i2"), {
        id: "i2", kind: "curve.from_sketch_chain", name: "Polygon 1", sketch: "i1",
        entities: [0, 1, 2, 3, 4, 5].map((i) => `2:side:${i}`), closed: true,
        meta: { forge: { kind: "polygon", shape: { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 } } },
    });
    assert.deepStrictEqual(t.node("i3"), {
        id: "i3", kind: "curve.from_sketch", name: "Circle 1", sketch: "i1", entity: "3:curve",
        meta: { forge: { kind: "circle", shape: { cx: 80, cy: 0, r: 11 } } },
    });
    assert.deepStrictEqual(curveItems(t), items);
    // Back: the hole's last record goes, and it is a plain circle again, in that commit.
    const rev = t.revision();
    t.run({ op: "edit", items: [{ id: 1, constraints: plateRecords({ 2: "=plate_r" }).slice(0, 2) }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.node("i3").kind, t.item(3).shape, t.node("i2").kind], ["curve.circle", { cx: 80, cy: 0, r: 11 }, "curve.from_sketch_chain"]);
    t.free();
}
// Nothing moves on the switch: each kind that switches, one curve on a sketch, draws the same
// beziers (as f32, bit for bit) before a record names it and after; the closed ones' solids
// keep their faces, edges and volume.
{
    const cases = [
        ["line", { x0: 1, y0: 2, x1: 13.3, y1: -4.7 }, "start", "curve.from_sketch"],
        ["arc", { x0: 10, y0: 0, xm: 7.07, ym: 7.07, x1: 0, y1: 10 }, "centre", "curve.from_sketch"],
        ["arc", { x0: 0, y0: 10, xm: 7.07, ym: 7.07, x1: 10, y1: 0 }, "centre", "curve.from_sketch", true],
        ["circle", { cx: 3, cy: -2, r: 7.5 }, "centre", "curve.from_sketch"],
        ["rect", { x0: -3, y0: -1, x1: 12, y1: 8 }, "corner:0", "curve.from_sketch_chain"],
        ["polygon", { cx: 5, cy: 2, r: 13, sides: 5, angle: 17 * D }, "centre", "curve.from_sketch_chain"],
        ["polyline", { points: [[0, 0], [10, 2], [12, 9]], closed: false }, "vertex:0", "curve.from_sketch_chain"],
        ["polyline", { points: [[0, 0], [10, 2], [12, 9]], closed: true }, "vertex:0", "curve.from_sketch_chain"],
        ["nurbs", { points: [[0, 0], [5, 5], [10, 0], [15, 5]], degree: 3, closed: false }, "vertex:0", "curve.from_sketch"],
        ["nurbs", { points: [[0, 0], [5, 5], [10, 0], [15, 5], [20, 1]], degree: 3, weights: [1, 2, 1, 0.5, 1], closed: false }, "vertex:0", "curve.from_sketch"],
    ];
    for (const [kind, shape, at, head, reversed] of cases) {
        const what = `${kind} ${JSON.stringify(shape)}`;
        const t = fresh();
        t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
        t.run({ op: "add", id: 2, kind, plane: 1, shape });
        const closed = ["circle", "rect", "polygon"].includes(kind) || shape.closed === true;
        if (closed) {
            t.run({ op: "surface", id: 4, loops: [[2]], plane: 1 });
            t.run({ op: "solid", id: 5, from: 4, height: 3 });
        }
        const before = beziersOf(t, "i2"), solid = closed ? solidNow(t, "i5") : undefined;
        t.run({ op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "fix", refs: [{ curve: 2, at }] }] }] });
        assert.strictEqual(t.node("i2").kind, head, what);
        assert.strictEqual(t.statusOf("i2").state, "ok", what);
        const after = beziersOf(t, "i2");
        assert.ok(after.length === before.length && after.every((x, i) => Object.is(x, before[i])), `${what}: ${before} / ${after}`);
        assert.strictEqual(t.node("i2").reversed, reversed, what);
        if (closed) {
            const now = solidNow(t, "i5");
            assert.deepStrictEqual([now.kind, now.faces, now.edges], [solid.kind, solid.faces, solid.edges], what);
            assert.ok(close(now.volume, solid.volume, 1e-9), `${what}: ${now.volume} / ${solid.volume}`);
        }
        t.free();
    }
}
// A reversed arc: a sketch plane hinged on a clockwise arc stands where it stood.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "arc", plane: 1, shape: { x0: 0, y0: 10, xm: 7.07, ym: 7.07, x1: 10, y1: 0 } });
    t.run({ op: "sketch", id: 3, mode: "angle", hinge: 2, tilt: 30 * D });
    const frame = () => {
        wasm[K + "document_evaluate"](t.doc, false);
        return JSON.parse(wasm[K + "document_value"](t.doc, "i3_frame"));
    };
    const before = frame();
    t.run({ op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] }] }] });
    assert.deepStrictEqual([t.node("i2").kind, t.node("i2").reversed], ["curve.from_sketch", true]);
    assert.deepStrictEqual(frame(), before);
    t.free();
}
// Plain: an ellipse, a closed NURBS and an open polycurve that records name stay plain nodes.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "ellipse", plane: 1, shape: { cx: 0, cy: 0, rx: 8, ry: 4 } });
    t.run({ op: "add", id: 3, kind: "nurbs", plane: 1, shape: { points: [[20, 0], [25, 5], [30, 0], [25, -5]], degree: 3, closed: true } });
    t.run({ op: "add", id: 4, kind: "polycurve", plane: 1, shape: { pieces: [{ kind: "line", shape: { x0: 40, y0: 0, x1: 50, y1: 0 } }, { kind: "line", shape: { x0: 50, y0: 0, x1: 50, y1: 8 } }], closed: false } });
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
        { id: 2, kind: "fix", refs: [{ curve: 3, at: "vertex:0" }] },
        { id: 3, kind: "fix", refs: [{ curve: 4, at: "start" }] }] }] });
    assert.deepStrictEqual([2, 3, 4].map((n) => t.node(`i${n}`).kind), ["curve.ellipse", "curve.spline", "curve.polycurve"]);
    t.free();
}
// Copies: a sketch copy and a duplicate of the plate switch the copies' curves on the copy.
{
    const t = plateDoc({ plate_r: 104 }, { 2: "=plate_r" });
    t.run({ op: "sketch_copy", sketch: 1, id: 4, copies: [5, 6], offset: 36 });
    t.run({ op: "duplicate", ids: [1], copies: [7, 8, 9] });
    for (const [s, p, h] of [[4, 5, 6], [7, 8, 9]]) {
        assert.deepStrictEqual([t.node(`i${p}`).kind, t.node(`i${p}`).sketch, t.node(`i${h}`).kind, t.node(`i${h}`).entity],
            ["curve.from_sketch_chain", `i${s}`, "curve.from_sketch", `${h}:curve`], `copy ${s}`);
        assert.strictEqual(t.statusOf(`i${h}`).state, "ok");
    }
    t.free();
}
// The readback: another client moves a sketch (a raw parameter op): the forge reads each record
// with an expression at its evaluated value, and the switched curves where a session built at
// those values puts them -- the node's own solve -- with no command run.
const sameF32 = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
{
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    t.raw({ op: "param", name: "hole_d", value: 30 });
    assert.ok(near(t.item(3).shape.r, 15), JSON.stringify(t.item(3).shape));
    assert.strictEqual(t.item(1).constraints[2].value, 30);
    const got = beziersOf(t, "i3");
    const doc = wasm[K + "document_new"](UNITS);
    try {
        wasm[K + "document_apply"](doc, JSON.stringify({ op: "add", node: { id: "c", kind: "curve.circle", ...t.item(3).shape } }), undefined);
        wasm[K + "document_evaluate"](doc, true);
        const want = Float32Array.from(wasm[K + "document_result_beziers"](doc, "c", IDENTITY));
        assert.ok(sameF32(got, want), `${got} / ${want}`);
    } finally {
        wasm[K + "document_free"](doc);
    }
    t.free();
}
// An angle: raw t 30 deg -> 45 deg, the record reads pi/4 and the lines stand 45 degrees apart.
{
    const t = fresh();
    t.run({ op: "params", set: { t: "=30 deg" } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 3, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 10 * Math.cos(Math.PI / 6), y1: 10 * Math.sin(Math.PI / 6) } });
    const at = (curve, a) => ({ curve, at: a });
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "coincident", refs: [at(2, "start"), at(3, "start")] },
        { id: 2, kind: "fix", refs: [at(2, "start")] },
        { id: 3, kind: "horizontal", refs: [at(2, "start"), at(2, "end")] },
        { id: 4, kind: "angle", refs: [at(2, "curve"), at(3, "curve")], value: Math.PI / 6, driving: true, expr: "=t" },
    ] }] });
    t.raw({ op: "param", name: "t", value: "=45 deg" });
    assert.ok(Math.abs(t.item(1).constraints[3].value - Math.PI / 4) < 1e-12, String(t.item(1).constraints[3].value));
    const a = t.item(2).shape, b = t.item(3).shape;
    const deg = (Math.atan2(b.y1 - b.y0, b.x1 - b.x0) - Math.atan2(a.y1 - a.y0, a.x1 - a.x0)) * 180 / Math.PI;
    assert.ok(Math.abs(Math.abs(deg) - 45) < 1e-9, String(deg));
    t.free();
}
// Only where needed: no session for sketches with no "=" value; one for two reads in a row of
// one with an expression.
{
    const counted = (t, f) => {
        const made = [];
        const kernel = t.model.kernel;
        t.model.kernel = new Proxy(kernel, { get(k, key) { const v = k[key]; return key === K + "sketch_new" ? (...a) => { const h = v(...a); made.push(h); return h; } : v; } });
        try {
            f();
        } finally {
            t.model.kernel = kernel;
        }
        return made.length;
    };
    const plain = plateDoc({ plate_r: 104 });
    assert.strictEqual(counted(plain, () => pageItems(plain.model)), 0);
    plain.free();
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    t.raw({ op: "param", name: "hole_d", value: 30 });
    assert.strictEqual(counted(t, () => { pageItems(t.model); pageItems(t.model); }), 1);
    t.free();
}
// Foreign text: a record expression naming what the document lacks (another client's) leaves
// the sketch's raw shapes and stored values, and nothing throws.
{
    const t = plateDoc({ hole_d: 22 }, { 3: "=hole_d" });
    const ghost = plateRecords({ 3: "=hole_d", 4: "=ghost" });
    t.raw({ op: "set", id: "i1", fields: { forge_constraints: ghost } });
    const items = pageItems(t.model);
    assert.deepStrictEqual([items.find((c) => c.id === 3).shape, items.find((c) => c.id === 1).constraints[3].value], [{ cx: 80, cy: 0, r: 11 }, 80]);
    t.free();
}
// ---- the Risks (spec) ----

// The hexacopter, its arms and its top plate in one document. arm_r 275 -> 320 reaches no
// sketch: one commit, every sketch node's lists byte for byte and every switched curve's
// drawing bit for bit as they were, the motor mount 45 along X. The plate's own parameters in
// one large jump land where ten small steps do (`sameBranch`), every hole and the polygon's
// first vertex at the angles they had.
{
    const t = plateDoc({ plate_r: 104, hole_d: 22, hole_ring: 80, plate_t: 2.5, top_z: 36, arm_r: 275, tube_r: 10 }, { 2: "=plate_r", 3: "=hole_d", 4: "=hole_ring" });
    t.run({ op: "sketch_pattern", sketch: 1, ids: [3], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8, 9, 10] });
    const holes = [3, ...t.model.items().filter((it) => it.kind === "circle" && it.id !== 3).map((it) => it.id)];
    assert.strictEqual(holes.length, 6);
    t.run({ op: "surface", id: 11, loops: [[2], ...holes.map((n) => [n])], plane: 1 });
    t.run({ op: "solid", id: 12, from: 11, height: 2.5 });
    t.run({ op: "set", id: 12, exprs: { height: "=plate_t" } });
    t.run({ op: "primitive", id: 13, kind: "cylinder", plane: "top", dims: [3, 33.5] });
    t.run({ op: "set", id: 13, name: "Standoff", exprs: { "dims.1": "=top_z - plate_t" } });
    t.run({ op: "sketch", id: 14, mode: "offset", base: "top", offset: 19.25 });
    t.run({ op: "set", id: 14, name: "Arm sketch", exprs: { offset: "=top_z / 2 + plate_t / 2" } });
    t.run({ op: "primitive", id: 15, kind: "box", plane: "top", dims: [20, 20, 5] });
    t.run({ op: "set", id: 15, name: "Motor mount", place: { offset: [275, 0, 0], turn: [0, 0, 0] }, exprs: { X: "=arm_r" } });
    t.run({ op: "primitive", id: 16, kind: "cylinder", plane: 14, dims: [10, 250] });
    t.run({ op: "set", id: 16, name: "Arm tube", exprs: { "dims.0": "=tube_r" } });

    const lists = () => JSON.stringify(t.nodes().filter((n) => n.kind === "sketch").map((n) => [n.id, n.entities, n.constraints]));
    const switched = t.nodes().filter((n) => n.kind.startsWith("curve.from_sketch")).map((n) => n.id);
    assert.ok(switched.length >= 7, JSON.stringify(switched));
    const drawings = () => switched.map((id) => Buffer.from(beziersOf(t, id).buffer).toString("hex"));
    const sketchesBefore = lists(), drawnBefore = drawings(), mount = solidNow(t, "i15").bounds;
    const rev = t.revision();
    t.run({ op: "params", set: { arm_r: 320 } });
    assert.strictEqual(t.revision(), rev + 1);
    assert.strictEqual(lists(), sketchesBefore);
    assert.deepStrictEqual(drawings(), drawnBefore);
    assert.ok(close(solidNow(t, "i15").bounds, mount.map((v, i) => (i % 3 === 0 ? v + 45 : v)), 1e-9), JSON.stringify([solidNow(t, "i15").bounds, mount]));

    // one jump against ten steps
    const angle = (s) => Math.atan2(s.cy, s.cx);
    const holeAngles = holes.map((n) => angle(t.item(n).shape)), turn = t.item(2).shape.angle;
    const { failures, jump } = sameBranch(wasm, t.doc, { plate_r: 200, hole_ring: 150, hole_d: 40 }, 10);
    try {
        assert.deepStrictEqual(failures, []);
        const at = (n) => readItem(new Draft(jump.model), n).shape;
        assert.ok(near(at(2).r, 200) && near(Math.hypot(at(3).cx, at(3).cy), 150) && near(at(3).r, 20), JSON.stringify([at(2), at(3)]));
        holes.forEach((n, k) => assert.ok(near(angle(at(n)), holeAngles[k]), `#${n}: ${angle(at(n))} vs ${holeAngles[k]}`));
        assert.ok(near(at(2).angle, turn), JSON.stringify(at(2)));
    } finally {
        jump.free();
    }
    t.free();
}

// ---- live sketch patterns ----
// A `sketch_pattern` with `live: true` is a group item and one `pattern_copy` curve item per
// copy, each copy reading the sketch node's copy by its place name ("<source entity>#<k>").
// The copies are checked through the document's evaluated curves and the bodies built on
// them.

// A curve node's evaluated control points, [x, y] each (the document evaluated first).
const controlPoints = (t, id) => {
    const b = beziersOf(t, id), out = [];
    for (let k = 0; k < b.length; k += 4) out.push([b[k] / b[k + 3], b[k + 1] / b[k + 3]]);
    return out;
};
// A circle node's centre and radius: the circumcentre of its first three Bezier starts.
const circleOf = (t, id) => {
    const p = controlPoints(t, id);
    const [a, b, c] = [p[0], p[4], p[8]];
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    const s = (v) => v[0] * v[0] + v[1] * v[1];
    const o = [(s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d, (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d];
    return { cx: o[0], cy: o[1], r: Math.hypot(a[0] - o[0], a[1] - o[1]) };
};
const notOk = (t) => JSON.parse(wasm[K + "document_evaluate"](t.doc, false)).filter((s) => s.state !== "ok");

// 1. Circular, about the sketch origin: the group, five copies named after their source, each
//    reading `2:curve#k`; the node's feature counts 6; every node evaluates and copy k sits at
//    60 degrees times k. 4. Undo takes it back byte for byte.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    const before = JSON.stringify(t.nodes());
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8] });
    assert.strictEqual(t.model.item(3).kind, "sketch_pattern");
    const group = t.item(3);
    assert.deepStrictEqual([group.name, group.plane, group.instances], ["Pattern 1", 1, [4, 5, 6, 7, 8]]);
    for (let k = 1; k <= 5; k++) {
        const m = 3 + k;
        assert.strictEqual(t.model.item(m).kind, "pattern_copy", `#${m}`);
        const c = t.item(m);
        assert.deepStrictEqual([c.pattern, c.index, c.source, c.name, c.plane, c.kind], [3, k, 2, `Circle 1 ${k + 1}`, 1, "circle"]);
        const head = t.node(`i${m}`);
        assert.deepStrictEqual([head.kind, head.sketch, head.entity], ["curve.from_sketch", "i1", `2:curve#${k}`]);
    }
    assert.strictEqual(t.node("i1").features[0].count, 6);
    assert.deepStrictEqual(notOk(t), []);
    for (let k = 1; k <= 5; k++) {
        const got = circleOf(t, `i${3 + k}`), a = Math.PI / 3 * k;
        assert.ok(near(got.cx, 10 * Math.cos(a), 1e-6) && near(got.cy, 10 * Math.sin(a), 1e-6) && near(got.r, 3, 1e-6), `copy ${k}: ${JSON.stringify(got)}`);
    }
    t.model.refresh(wasm[K + "document_undo"](t.doc));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// 2. Rectangular, 3 x 2 of a line: five copies, each one's `index` the place name it reads,
//    its evaluated ends at its grid offset.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 2, y1: 1 } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "rectangular", d1: [1, 0], count1: 3, spacing1: 5, d2: [0, 1], count2: 2, spacing2: 4, copies: [4, 5, 6, 7, 8] });
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6, 7, 8]);
    assert.deepStrictEqual(notOk(t), []);
    const offsets = [[5, 0], [10, 0], [0, 4], [5, 4], [10, 4]];
    for (let m = 4; m <= 8; m++) {
        const c = t.item(m);
        assert.strictEqual(t.node(`i${m}`).entity, `2:curve#${c.index}`, `#${m}`);
        const [dx, dy] = offsets[c.index - 1];
        const p = controlPoints(t, `i${m}`), [a, b] = [p[0], p[p.length - 1]];
        assert.ok(near(a[0], dx, 1e-6) && near(a[1], dy, 1e-6) && near(b[0], 2 + dx, 1e-6) && near(b[1], 1 + dy, 1e-6), `#${m} (index ${c.index}): ${JSON.stringify([a, b])}`);
    }
    t.free();
}

// 3. A rectangle copied circularly: a closed polyline reading its sides' copies `2:side:i#k`;
//    an extrusion of one copy is a box of six faces.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "rect", plane: 1, shape: { x0: 20, y0: 0, x1: 24, y1: 2 } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8] });
    const c = t.item(5);
    assert.deepStrictEqual([c.kind, c.shape.closed, c.index], ["polyline", true, 2]);
    const head = t.node("i5");
    assert.deepStrictEqual([head.kind, head.entities, head.closed], ["curve.from_sketch_chain", [0, 1, 2, 3].map((i) => `2:side:${i}#2`), true]);
    t.run({ op: "solid", id: 9, from: 5, height: 5 });
    assert.deepStrictEqual(notOk(t), []);
    const s = solidNow(t, "i9");
    assert.deepStrictEqual([s.kind, s.faces], ["solid", 6]);
    assert.ok(close(s.volume, 40, 1e-5), `volume ${s.volume}`);
    t.free();
}

// 5. Refusals, each in the forge's words with nothing written: count 1, too few `copies`
//    ids, a copy of a copy, a polygon whose sides follow an expression.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 6 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    const circ = { op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8] };
    refused(t, { ...circ, count: 1 }, /^sketch_pattern: `count` must be a whole number, 2 or more$/);
    refused(t, { ...circ, copies: [4, 5, 6] }, /^Pattern 1: fewer `copies` ids than copies$/);
    t.run(circ);
    refused(t, { ...circ, id: 9, ids: [4], copies: [10, 11, 12, 13, 14] }, /^sketch_pattern: Circle 1 2 is a pattern's copy, which cannot be patterned$/);
    t.run({ op: "add", id: 15, kind: "polygon", plane: 1, shape: { cx: -20, cy: 0, r: 4, sides: 6, angle: 0 } });
    t.run({ op: "set", id: 15, exprs: { sides: "=n" } });
    refused(t, { ...circ, id: 16, ids: [15], copies: [17, 18, 19, 20, 21] }, /^Pattern: a polygon with a sides expression cannot be patterned yet$/);
    t.free();
}

// ---- sketch pattern counts that change ----
// `sketch_pattern_edit` rewrites the group (fields left out kept); the sketch node and the
// copies follow in the same command: copies past the count go, and what read them stands in.

// A circle at (10, 0) r 3 patterned 6 times about the origin (#3, copies #4-#8), its source
// held by nothing: the document's re-solve of a changed count leaves a free source in place.
function countedPattern(t, more = {}) {
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8], ...more });
}
// Each copy of pattern 3 at its place on the circle of r 10, `count` copies round.
const copiesRound = (t, count) => {
    for (const m of t.item(3).instances) {
        const c = t.item(m), got = circleOf(t, `i${m}`), a = 2 * Math.PI / count * c.index;
        assert.ok(near(got.cx, 10 * Math.cos(a), 1e-6) && near(got.cy, 10 * Math.sin(a), 1e-6) && near(got.r, 3, 1e-6), `#${m} (index ${c.index} of ${count}): ${JSON.stringify(got)}`);
    }
};
const COPIES = [4, 5, 6, 7, 8, 9, 10];

// 1. Count 6 -> 8 -> 3 with a body on copy 5 (#8): 8 adds #9 and #10 and leaves the body's
//    nodes and volume as they were; 3 removes #6-#10 and the body stands in, saying #8 is
//    gone; two undos take the document back byte for byte.
{
    const t = fresh();
    countedPattern(t);
    t.run({ op: "solid", id: 20, from: 8, height: 5 });
    assert.deepStrictEqual(notOk(t), []);
    const vol = solidNow(t, "i20").volume;
    assert.ok(close(vol, Math.PI * 9 * 5, 1e-4), `volume ${vol}`);
    const before = JSON.stringify(t.nodes());
    const bodyNodes = () => JSON.stringify(t.nodes().filter((n) => /^i20(_|$)/.test(n.id)));
    const body = bodyNodes();
    t.run({ op: "sketch_pattern_edit", id: 3, count: 8, copies: COPIES });
    assert.deepStrictEqual(t.item(3).instances, COPIES);
    assert.strictEqual(t.node("i1").features[0].count, 8);
    for (const [m, k] of [[9, 6], [10, 7]]) {
        assert.strictEqual(t.model.item(m).kind, "pattern_copy", `#${m}`);
        const c = t.item(m);
        assert.deepStrictEqual([c.pattern, c.index, c.source, c.name], [3, k, 2, `Circle 1 ${k + 1}`]);
    }
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 8);
    assert.strictEqual(bodyNodes(), body);
    assert.ok(close(solidNow(t, "i20").volume, vol, 1e-6));
    t.run({ op: "sketch_pattern_edit", id: 3, count: 3, copies: COPIES });
    assert.deepStrictEqual(t.item(3).instances, [4, 5]);
    for (const m of [6, 7, 8, 9, 10]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    copiesRound(t, 3);
    const src = t.node("i20_src");
    assert.deepStrictEqual([src.kind, src.type, src.why], ["value.unresolved", "profile", "i20_src: curve #8 is gone"]);
    assert.deepStrictEqual([t.statusOf("i20").state, t.statusOf("i20_src").state, t.statusOf("i20_src").error], ["blocked", "error", "i20_src: curve #8 is gone"]);
    undoOnce(t);
    undoOnce(t);
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// 2. A count expression: `=holes` with holes 4 gives 3 copies, the node's count the text.
//    3. holes set to 2.5 by another client: the document refuses the sketch node, the pattern
//    reads back with that error in the forge's words, and the copies keep their last shapes.
{
    const t = fresh();
    t.run({ op: "params", set: { holes: 4 } });
    countedPattern(t);
    t.run({ op: "sketch_pattern_edit", id: 3, exprs: { count: "=holes" }, copies: COPIES });
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6]);
    for (const m of [7, 8]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    assert.strictEqual(t.node("i1").features[0].count, "=holes");
    assert.strictEqual(t.item(3).exprs.count, "=holes");
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 4);
    const shapes = [4, 5, 6].map((m) => JSON.stringify(t.node(`i${m}`).meta.forge.shape));
    // holes 6 set by another client: the sketch holds an expression (its count), so the copy
    // items read back where the node solves them, 60 degrees apart
    t.raw({ op: "param", name: "holes", value: 6 });
    for (const m of [4, 5, 6]) {
        const s = t.item(m).shape, a = Math.PI / 3 * (m - 3);
        assert.ok(near(s.cx, 10 * Math.cos(a), 1e-6) && near(s.cy, 10 * Math.sin(a), 1e-6), `#${m}: ${JSON.stringify(s)}`);
    }
    t.raw({ op: "param", name: "holes", value: 2.5 });
    const st = JSON.parse(wasm[K + "document_evaluate"](t.doc, false)).find((s) => s.id === "i1");
    assert.strictEqual(st.state, "error", JSON.stringify(st));
    const g = t.item(3);
    assert.ok(typeof g.error === "string" && /^Pattern 1's count is 2\.5: /.test(g.error), JSON.stringify(g.error));
    assert.strictEqual(t.item(2).error, undefined, "only the pattern the document names");
    assert.deepStrictEqual([4, 5, 6].map((m) => JSON.stringify(t.node(`i${m}`).meta.forge.shape)), shapes);
    t.free();
}

// 4. A record on a copy: a reference distance from copy 2's centre (#5) to its source's binds
//    to the node's copy-2 centre (the feature's second copy, at 120 degrees), applies, and
//    still holds after a count change that keeps the copy (now at 240 degrees). The node's
//    constraints name the copy's entity by the file's id: they know no place names.
{
    const t = fresh();
    countedPattern(t);
    const span = 2 * 10 * Math.sin(Math.PI / 3);
    const records = [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
        { id: 2, kind: "distance", refs: [{ curve: 5, at: "centre" }, { curve: 2, at: "centre" }], value: span, driving: false },
    ];
    t.run({ op: "edit", items: [{ id: 1, constraints: records }] });
    const holds = (deg) => {
        const nd = t.node("i1"), k = nd.constraints.find((x) => x.kind === "distance");
        assert.ok(k, JSON.stringify(nd.constraints));
        assert.strictEqual(k.b, "2:centre");
        assert.strictEqual(k.a, nd.features[0].copies[1][0], "copy 2's centre");
        const p = pointsOf(nd)[k.a], a = deg * Math.PI / 180;
        assert.ok(near(p[0], 10 * Math.cos(a), 1e-6) && near(p[1], 10 * Math.sin(a), 1e-6), `${k.a} at ${JSON.stringify(p)}`);
        assert.ok(near(k.value, span, 1e-9) && k.driving === false, JSON.stringify(k));
    };
    holds(120);
    assert.deepStrictEqual(notOk(t), []);
    t.run({ op: "sketch_pattern_edit", id: 3, count: 3, copies: COPIES });
    assert.deepStrictEqual(t.item(3).instances, [4, 5]);
    holds(240);
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 3);
    t.free();
}

// 5. A record on a copy that moves the source, no record holding the source: line #9's start
//    fixed at (0, 20) and coincident with copy 1's centre (#4), the node moves the source to
//    (20, 0). The source's evaluated circle and its read-back shape are where the node put
//    it, and each copy sits a quarter turn on from the last, round it. 6. A driving radius on
//    a copy (#5), `=rr`, sizes the source and every copy, and still does when another client
//    sets rr: the source reads the node.
{
    const t = fresh();
    t.run({ op: "params", set: { rr: 4 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "add", id: 9, kind: "line", plane: 1, shape: { x0: 0, y0: 20, x1: 5, y1: 30 } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 4, angle: 2 * Math.PI, copies: [4, 5, 6] });
    const records = [
        { id: 1, kind: "fix", refs: [{ curve: 9, at: "start" }] },
        { id: 2, kind: "coincident", refs: [{ curve: 9, at: "start" }, { curve: 4, at: "centre" }] },
    ];
    const agree = (r) => {
        assert.deepStrictEqual(notOk(t), []);
        const src = circleOf(t, "i2");
        assert.ok(near(src.cx, 20, 1e-6) && near(src.cy, 0, 1e-6) && near(src.r, r, 1e-6), `source ${JSON.stringify(src)}`);
        const s = t.item(2).shape;
        assert.ok(near(s.cx, src.cx, 1e-6) && near(s.cy, src.cy, 1e-6) && near(s.r, src.r, 1e-6), `source item ${JSON.stringify(s)}`);
        for (const m of [4, 5, 6]) {
            const k = t.item(m).index, a = Math.PI / 2 * k, got = circleOf(t, `i${m}`);
            const want = [src.cx * Math.cos(a) - src.cy * Math.sin(a), src.cx * Math.sin(a) + src.cy * Math.cos(a)];
            assert.ok(near(got.cx, want[0], 1e-6) && near(got.cy, want[1], 1e-6) && near(got.r, r, 1e-6), `#${m} (index ${k}): ${JSON.stringify(got)}`);
        }
    };
    t.run({ op: "edit", items: [{ id: 1, constraints: records }] });
    agree(3);
    t.run({ op: "edit", items: [{ id: 1, constraints: [...records, { id: 3, kind: "radius", refs: [{ curve: 5, at: "curve" }], value: 4, expr: "=rr", driving: true }] }] });
    agree(4);
    t.raw({ op: "param", name: "rr", value: 5 });
    agree(5);
    t.free();
}

// 7. The curve a circular pattern's centre is on goes, and the pattern and its copies go with
//    it, as with a source: by a delete, a trim (`snip`) or a merge. The source stays, and
//    every node evaluates.
for (const how of ["delete", "snip", "merge"]) {
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "add", id: 9, kind: "line", plane: 1, shape: { x0: 1, y0: 1, x1: 2, y1: 5 } });
    t.run({ op: "add", id: 10, kind: "line", plane: 1, shape: { x0: 2, y0: 5, x1: 4, y1: 7 } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: { curve: 9, at: "start" }, count: 4, angle: 2 * Math.PI, copies: [4, 5, 6] });
    assert.deepStrictEqual(notOk(t), []);
    if (how === "delete") t.run({ op: "delete", ids: [9] });
    else if (how === "snip") t.run({ op: "snip", id: 9, ids: [20], items: [{ kind: "line", shape: { x0: 1, y0: 1, x1: 1.5, y1: 3 } }] });
    else t.run({ op: "merge", id: 20, ids: [9, 10], plane: 1, pieces: [{ kind: "line", shape: { x0: 1, y0: 1, x1: 2, y1: 5 } }, { kind: "line", shape: { x0: 2, y0: 5, x1: 4, y1: 7 } }], closed: false, ends: [[1, 1], [4, 7]] });
    for (const m of [3, 4, 5, 6, 9]) assert.strictEqual(t.model.item(m), undefined, `${how}: #${m} is gone`);
    assert.strictEqual(t.model.item(2)?.kind, "circle", `${how}: the source stays`);
    assert.strictEqual(t.node("i1").features, undefined, `${how}: the node has no features`);
    assert.deepStrictEqual(notOk(t), [], how);
    const src = circleOf(t, "i2");
    assert.ok(near(src.cx, 10, 1e-6) && near(src.cy, 0, 1e-6) && near(src.r, 3, 1e-6), `${how}: source ${JSON.stringify(src)}`);
    t.free();
}

// ---- polygon sides as an expression ----
// A polygon whose `sides` follows an expression is a live polygon of the sketch node: its
// outline reads the node's sides by place name ("<ring>#side<k>"), its `sides` the evaluated
// count; taking the expression off makes it a plain polygon again.

// A regular polygon's area, circumradius r.
const polygonArea = (n, r) => n / 2 * r * r * Math.sin(2 * Math.PI / n);
// Polygon #n's evaluated outline is the regular polygon of `sides` about (cx, cy), r, angle
// 0: each of its corners is a control point, and every control point lies between the
// polygon's incircle and its circumcircle.
const sidesAt = (t, n, sides, { cx = 0, cy = 0, r = 10 } = {}) => {
    const p = controlPoints(t, `i${n}`), apothem = r * Math.cos(Math.PI / sides);
    for (let k = 0; k < sides; k++) {
        const a = 2 * Math.PI / sides * k, x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        assert.ok(p.some((q) => near(q[0], x, 1e-4) && near(q[1], y, 1e-4)), `#${n}: corner ${k} of ${sides} at ${x}, ${y}`);
    }
    for (const q of p) {
        const d = Math.hypot(q[0] - cx, q[1] - cy);
        assert.ok(d <= r + 1e-4 && d >= apothem - 1e-4, `#${n}: ${JSON.stringify(q)} is off the polygon of ${sides}`);
    }
};

// n = 5 -> 8 -> (2 refused) -> the expression off. The polygon's centre is held by nothing.
{
    const t = fresh();
    const POLY = { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 };
    t.run({ op: "params", set: { n: 5 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: POLY });
    t.run({ op: "set", id: 2, exprs: { sides: "=n" } });
    const chain = (sides) => {
        const head = t.node("i2");
        assert.deepStrictEqual([head.kind, head.sketch, head.entities, head.closed],
            ["curve.from_sketch_chain", "i1", Array.from({ length: sides }, (_, k) => `2:ring#side${k}`), true]);
    };
    chain(5);
    assert.strictEqual(t.item(2).shape.sides, 5);
    assert.strictEqual(t.node("i1").features[0].count, "=n");
    t.run({ op: "solid", id: 3, from: 2, height: 5 });
    assert.deepStrictEqual(notOk(t), []);
    sidesAt(t, 2, 5);
    let s = solidNow(t, "i3");
    assert.deepStrictEqual([s.kind, s.faces], ["solid", 7]);
    assert.ok(close(s.volume, polygonArea(5, 10) * 5, 1e-5), `volume ${s.volume}`);
    t.run({ op: "params", set: { n: 8 } });
    chain(8);
    assert.strictEqual(t.item(2).shape.sides, 8);
    assert.deepStrictEqual(notOk(t), []);
    sidesAt(t, 2, 8);
    s = solidNow(t, "i3");
    assert.deepStrictEqual([s.kind, s.faces], ["solid", 10]);
    assert.ok(close(s.volume, polygonArea(8, 10) * 5, 1e-5), `volume ${s.volume}`);
    refused(t, { op: "params", set: { n: 2 } }, /^Polygon 1: `sides` must be a whole number, 3 or more$/);
    refused(t, { op: "params", set: { n: 6.5 } }, /^Polygon 1: `sides` must be a whole number, 3 or more$/);
    // The expression off: a plain polygon of 8 sides, its nodes what a plain one writes. A fix
    // record on both gives each sketch lists, so the polygon is written as sketch entities.
    const FIX = [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] }];
    t.run({ op: "edit", items: [{ id: 1, constraints: FIX }] });
    t.run({ op: "set", id: 2, exprs: { sides: null } });
    assert.deepStrictEqual([t.item(2).exprs, t.item(2).shape.sides], [undefined, 8]);
    const plain = fresh();
    plain.run({ op: "params", set: { n: 8 } });
    plain.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    plain.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { ...POLY, sides: 8 } });
    plain.run({ op: "edit", items: [{ id: 1, constraints: FIX }] });
    plain.run({ op: "solid", id: 3, from: 2, height: 5 });
    assert.strictEqual(JSON.stringify(t.node("i1")), JSON.stringify(plain.node("i1")));
    assert.strictEqual(JSON.stringify(t.node("i2")), JSON.stringify(plain.node("i2")));
    assert.strictEqual(t.node("i1").features, undefined);
    assert.deepStrictEqual(t.node("i2").entities, Array.from({ length: 8 }, (_, k) => `2:side:${k}`));
    assert.deepStrictEqual(notOk(t), []);
    assert.strictEqual(solidNow(t, "i3").faces, 10);
    plain.free();
    t.free();
}

// Two live features on one sketch: a circular pattern of a circle and a polygon whose sides
// follow `n`. The node's features and constraints are matched to items by position: the node
// evaluates, each copy and each side is at its place, and each count changes alone.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 5 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "circle", plane: 1, shape: { cx: 10, cy: 0, r: 3 } });
    t.run({ op: "add", id: 9, kind: "polygon", plane: 1, shape: { cx: 30, cy: 0, r: 4, sides: 6, angle: 0 } });
    t.run({ op: "set", id: 9, exprs: { sides: "=n" } });
    t.run({ op: "sketch_pattern", live: true, id: 3, sketch: 1, ids: [2], type: "circular", centre: null, count: 6, angle: 2 * Math.PI, copies: [4, 5, 6, 7, 8] });
    const POLY9 = { cx: 30, cy: 0, r: 4 };
    const counts = () => Object.fromEntries(t.node("i1").features.map((f) => [f.circumcircle ? "polygon" : "pattern", f.count]));
    assert.deepStrictEqual(counts(), { pattern: 6, polygon: "=n" });
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 6);
    sidesAt(t, 9, 5, POLY9);
    t.run({ op: "sketch_pattern_edit", id: 3, count: 4, copies: COPIES });
    assert.deepStrictEqual(counts(), { pattern: 4, polygon: "=n" });
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 4);
    sidesAt(t, 9, 5, POLY9);
    t.run({ op: "params", set: { n: 7 } });
    assert.deepStrictEqual(counts(), { pattern: 4, polygon: "=n" });
    assert.strictEqual(t.node("i9").entities.length, 7);
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 4);
    sidesAt(t, 9, 7, POLY9);
    t.free();
}

// ---- params: sketch counts ----
// `params` rows `count` / `count2` on a sketch pattern and `sides` on a polygon go through the
// item's `exprs`; a row's `copies` are the ids a larger count takes. A rename reaches the
// counts, a parameter a count reads cannot be removed, and a count a parameter makes bad is
// refused in the forge's words.

// Pattern #3 (`countedPattern`) and polygon #12 (r 4 at (30, 0), 6 sides) on sketch 1, both
// held by nothing; holes 4, n 5.
function countsDoc() {
    const t = fresh();
    t.run({ op: "params", set: { holes: 4, n: 5 } });
    countedPattern(t);
    t.run({ op: "add", id: 12, kind: "polygon", plane: 1, shape: { cx: 30, cy: 0, r: 4, sides: 6, angle: 0 } });
    return t;
}
const POLY12 = { cx: 30, cy: 0, r: 4 };

// Rows: `count` on the pattern (=holes, 4 -> 3 copies) and `sides` on the polygon (=n, 5)
// both apply in one command; `count2` on a circular pattern is refused.
{
    const t = countsDoc();
    t.run({ op: "params", values: [{ id: 3, key: "count", expr: "=holes", copies: COPIES }, { id: 12, key: "sides", expr: "=n" }] });
    assert.strictEqual(t.item(3).exprs.count, "=holes");
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6]);
    for (const m of [7, 8]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    assert.strictEqual(t.item(12).exprs.sides, "=n");
    assert.strictEqual(t.item(12).shape.sides, 5);
    const counts = Object.fromEntries(t.node("i1").features.map((f) => [f.circumcircle ? "polygon" : "pattern", f.count]));
    assert.deepStrictEqual(counts, { pattern: "=holes", polygon: "=n" });
    assert.deepStrictEqual(t.node("i12").entities, Array.from({ length: 5 }, (_, k) => `12:ring#side${k}`));
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 4);
    sidesAt(t, 12, 5, POLY12);
    refused(t, { op: "params", values: [{ id: 3, key: "count2", expr: "=holes" }] }, /^params: Pattern 1 has no `count2`$/);
    t.free();
}

// Bad counts by a parameter, refused with nothing written: holes 2.5 (the pattern), n 2 and
// n 65 (the polygon: the page's 3-64).
{
    const t = countsDoc();
    t.run({ op: "params", values: [{ id: 3, key: "count", expr: "=holes", copies: COPIES }, { id: 12, key: "sides", expr: "=n" }] });
    refused(t, { op: "params", set: { holes: 2.5 } }, /^Pattern 1: `count` must be a whole number, 2 or more$/);
    refused(t, { op: "params", set: { holes: 1 } }, /^Pattern 1: `count` must be a whole number, 2 or more$/);
    refused(t, { op: "params", set: { n: 2 } }, /^Polygon 1: `sides` must be a whole number, 3 or more$/);
    refused(t, { op: "params", set: { n: 65 } }, /^Polygon 1: `sides` must be at most 64$/);
    t.run({ op: "params", set: { n: 64 } });
    assert.strictEqual(t.node("i12").entities.length, 64);
    t.free();
}

// Rename: holes -> bolts rewrites the group's `exprs`, its head's value and the node's count;
// one undo takes the document back byte for byte. Removing a parameter a count reads is
// refused.
{
    const t = countsDoc();
    t.run({ op: "params", values: [{ id: 3, key: "count", expr: "=holes", copies: COPIES }] });
    refused(t, { op: "params", set: { holes: null } }, /^holes is used by Pattern 1$/);
    const before = JSON.stringify(t.nodes());
    t.run({ op: "params", rename: { from: "holes", to: "bolts" } });
    assert.strictEqual(t.item(3).exprs.count, "=bolts");
    assert.strictEqual(t.node("i3").value, "=bolts");
    assert.strictEqual(t.node("i1").features[0].count, "=bolts");
    assert.ok(!JSON.stringify(t.nodes()).includes("holes"), "no node names holes");
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 4);
    undoOnce(t);
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.deepStrictEqual(t.model.nodes(), t.nodes());
    t.free();
}

// Growing: holes 4 -> 7 takes three more copies. Without the extra ids (no row, or a row
// without `copies`) it is refused (Correction 6); with them, six copies at 360/7 each.
{
    const t = countsDoc();
    t.run({ op: "params", values: [{ id: 3, key: "count", expr: "=holes", copies: COPIES }] });
    refused(t, { op: "params", set: { holes: 7 } }, /^Pattern 1: fewer `copies` ids than copies$/);
    refused(t, { op: "params", set: { holes: 7 }, values: [{ id: 3, key: "count", expr: "=holes" }] }, /^Pattern 1: fewer `copies` ids than copies$/);
    const grown = [4, 5, 6, 20, 21, 22];
    t.run({ op: "params", set: { holes: 7 }, values: [{ id: 3, key: "count", expr: "=holes", copies: grown }] });
    assert.deepStrictEqual(t.item(3).instances, grown);
    for (const [m, k] of [[20, 4], [21, 5], [22, 6]]) {
        assert.strictEqual(t.model.item(m).kind, "pattern_copy", `#${m}`);
        assert.deepStrictEqual([t.item(m).pattern, t.item(m).index, t.item(m).name], [3, k, `Circle 1 ${k + 1}`]);
    }
    assert.strictEqual(t.node("i1").features[0].count, "=holes");
    assert.deepStrictEqual(notOk(t), []);
    copiesRound(t, 7);
    // and back down to 4 with no row: the copies past the count go
    t.run({ op: "params", set: { holes: 4 } });
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6]);
    for (const m of [20, 21, 22]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    copiesRound(t, 4);
    t.free();
}

// A polygon off a sketch with a `sides` expression is a plain item expression: its `sides`
// takes the value, and its curve is that many sides.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 5 } });
    t.run({ op: "add", id: 1, kind: "polygon", plane: "top", shape: { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 } });
    t.run({ op: "set", id: 1, exprs: { sides: "=n" } });
    assert.strictEqual(t.item(1).shape.sides, 5);
    sidesAt(t, 1, 5);
    t.run({ op: "params", set: { n: 7 } });
    assert.strictEqual(t.item(1).shape.sides, 7);
    assert.deepStrictEqual(notOk(t), []);
    sidesAt(t, 1, 7);
    refused(t, { op: "params", set: { n: 100 } }, /^Polygon 1: `sides` must be at most 64$/);
    t.free();
}

// ---- sketch patterns: explode, delete, load ----
// Explode leaves a live pattern as the one-shot does: plain curves held by the session's
// records. A delete takes a pattern's copies along with it, and a copy goes only with its
// pattern. A file whose counts another client changed is caught up when it opens.

// Explode: the copies are plain curves where they were, held by the session's records (four
// rotations, a driving angle, the origin fixed at the first step line's start), the group
// gone and the node's features with it; a record on a copy still binds that curve; the body
// on copy 5 keeps its volume; the angle record re-spaces the copies.
{
    const t = fresh();
    countedPattern(t);
    const span = 2 * 10 * Math.sin(Math.PI / 3);
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
        { id: 2, kind: "distance", refs: [{ curve: 5, at: "centre" }, { curve: 2, at: "centre" }], value: span, driving: false },
    ] }] });
    t.run({ op: "solid", id: 20, from: 8, height: 5 });
    assert.deepStrictEqual(notOk(t), []);
    const vol = solidNow(t, "i20").volume;
    const placed = new Map([4, 5, 6, 7, 8].map((m) => [m, circleOf(t, `i${m}`)]));
    refused(t, { op: "explode", id: 3, ids: [21] }, /^explode: fewer ids than pieces$/);
    t.run({ op: "explode", id: 3, ids: [21, 22] });
    assert.strictEqual(t.model.item(3), undefined, "the group is gone");
    assert.strictEqual(t.node("i3"), undefined);
    for (const m of [4, 5, 6, 7, 8]) {
        assert.strictEqual(t.model.item(m).kind, "circle", `#${m}`);
        const c = t.item(m);
        assert.deepStrictEqual([c.pattern, c.index, c.source, c.name, c.plane], [undefined, undefined, undefined, `Circle 1 ${m - 2}`, 1]);
        assert.ok(close(circleOf(t, `i${m}`), placed.get(m), 1e-6), `#${m}: ${JSON.stringify([circleOf(t, `i${m}`), placed.get(m)])}`);
    }
    assert.deepStrictEqual([21, 22].map((n) => [t.item(n).kind, t.item(n).construction]), [["line", true], ["line", true]]);
    const nd = t.node("i1");
    assert.ok(!nd.features?.length, JSON.stringify(nd.features));
    const records = t.item(1).constraints;
    const kinds = records.map((k) => k.kind);
    assert.strictEqual(kinds.filter((k) => k === "rotated").length, 4, JSON.stringify(kinds));
    const angle = records.filter((k) => k.kind === "angle");
    assert.ok(angle.length === 1 && near(angle[0].value, Math.PI / 3) && angle[0].driving === true, JSON.stringify(angle));
    assert.ok(records.some((k) => k.kind === "fix" && k.refs[0].curve === 21 && k.refs[0].at === "start"), "the origin is the first step line's start, fixed");
    assert.deepStrictEqual(records.map((k) => k.id), records.map((_, i) => i + 1));
    const dist = records.find((k) => k.kind === "distance");
    assert.deepStrictEqual(dist.refs, [{ curve: 5, at: "centre" }, { curve: 2, at: "centre" }]);
    const k = nd.constraints.find((x) => x.kind === "distance");
    assert.deepStrictEqual([k.a, k.b], ["5:centre", "2:centre"]);
    assert.deepStrictEqual(notOk(t), []);
    assert.ok(close(solidNow(t, "i20").volume, vol, 1e-6), `volume ${solidNow(t, "i20").volume} vs ${vol}`);
    // the sketch as stored solves where the pattern put it, and the angle record drives it
    for (const [id, shape] of solvedSketch(t, 1)) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    const spaced = solvedSketch(t, 1, (m) => assert.ok(setValue(wasm, m, angle[0].id, Math.PI / 6).ok));
    for (const m of [4, 5, 6, 7, 8]) {
        const a = Math.PI / 6 * (m - 3), s = spaced.get(m);
        assert.ok(near(s.cx, 10 * Math.cos(a), 1e-6) && near(s.cy, 10 * Math.sin(a), 1e-6), `#${m} re-spaced: ${JSON.stringify(s)}`);
    }
    t.free();
}

// Explode with a driving distance on copy 2 (#5) to its source: the record stays driving on
// the now plain curve, every node evaluates, the copies stay where they were, and the stored
// sketch re-solves with every record applying and the distance held.
{
    const t = fresh();
    countedPattern(t);
    const span = 2 * 10 * Math.sin(Math.PI / 3);
    t.run({ op: "edit", items: [{ id: 1, constraints: [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
        { id: 2, kind: "distance", refs: [{ curve: 5, at: "centre" }, { curve: 2, at: "centre" }], value: span, driving: true },
    ] }] });
    assert.deepStrictEqual(notOk(t), []);
    const placed = new Map([4, 5, 6, 7, 8].map((m) => [m, circleOf(t, `i${m}`)]));
    t.run({ op: "explode", id: 3, ids: [21, 22] });
    const dist = t.item(1).constraints.find((k) => k.kind === "distance");
    assert.deepStrictEqual([dist.refs, dist.driving], [[{ curve: 5, at: "centre" }, { curve: 2, at: "centre" }], true]);
    const k = t.node("i1").constraints.find((x) => x.kind === "distance");
    assert.deepStrictEqual([k.a, k.b, k.driving !== false], ["5:centre", "2:centre", true]);   // the node leaves `driving` out when true
    assert.deepStrictEqual(notOk(t), []);
    for (const m of [4, 5, 6, 7, 8]) assert.ok(close(circleOf(t, `i${m}`), placed.get(m), 1e-6), `#${m}: ${JSON.stringify([circleOf(t, `i${m}`), placed.get(m)])}`);
    const solved = solvedSketch(t, 1);
    for (const [id, shape] of solved) assert.ok(close(shape, t.item(id).shape, 1e-9), `#${id} moved on a re-solve`);
    const a = solved.get(5), b = solved.get(2);
    assert.ok(near(Math.hypot(a.cx - b.cx, a.cy - b.cy), span, 1e-9), "the distance holds");
    t.free();
}

// Delete: a copy alone is refused with nothing written; the group takes its copies along and
// the body on copy 5 stands in; the source takes the group and its copies along.
{
    const t = fresh();
    countedPattern(t);
    t.run({ op: "solid", id: 20, from: 8, height: 5 });
    refused(t, { op: "delete", ids: [5] }, /^Circle 1 3: a pattern's copy goes with its pattern — change the count or explode it$/);
    const before = JSON.stringify(t.nodes());
    t.run({ op: "delete", ids: [3] });
    for (const m of [3, 4, 5, 6, 7, 8]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    assert.strictEqual(t.model.item(2).kind, "circle");
    assert.ok(!t.node("i1").features?.length, JSON.stringify(t.node("i1").features));
    const src = t.node("i20_src");
    assert.deepStrictEqual([src.kind, src.why], ["value.unresolved", "i20_src: curve #8 is gone"]);
    assert.deepStrictEqual(notOk(t).map((s) => s.id).sort(), ["i20", "i20_src"]);
    undoOnce(t);
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    // the source: its record pruned as the page prunes it
    t.run({ op: "delete", ids: [2], sketchConstraints: [{ sketch: 1, constraints: [] }] });
    for (const m of [2, 3, 4, 5, 6, 7, 8]) assert.strictEqual(t.model.item(m), undefined, `#${m} is gone`);
    assert.ok(!t.node("i1").features?.length, JSON.stringify(t.node("i1").features));
    assert.deepStrictEqual(notOk(t).map((s) => s.id).sort(), ["i20", "i20_src"]);
    t.free();
}

// Load (Correction 5): a file saved at holes 6, then holes 8 set by another client. Opened,
// its sketch is listed for the upgrade, which needs two more copy ids (refused without
// them); with them it makes seven copies at 45 degrees and the document evaluates.
{
    const t = fresh();
    t.run({ op: "params", set: { holes: 6 } });
    countedPattern(t);
    t.run({ op: "sketch_pattern_edit", id: 3, exprs: { count: "=holes" }, copies: COPIES });
    assert.deepStrictEqual(t.item(3).instances, [4, 5, 6, 7, 8]);
    t.raw({ op: "param", name: "holes", value: 8 });
    const text = wasm[K + "document_save"](t.doc);
    t.free();
    const o = fresh(text);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), [1]);
    assert.strictEqual(copiesToUpgrade(o.model), 2);
    refused(o, { op: "upgrade_sketches" }, /^Pattern 1: fewer `copies` ids than copies$/);
    o.run({ op: "upgrade_sketches", copies: [30, 31] });
    assert.deepStrictEqual(o.item(3).instances, [4, 5, 6, 7, 8, 30, 31]);
    assert.strictEqual(o.model.items().filter((it) => it.kind === "pattern_copy").length, 7);
    for (const [m, k] of [[30, 6], [31, 7]]) assert.deepStrictEqual([o.item(m).pattern, o.item(m).index, o.item(m).name], [3, k, `Circle 1 ${k + 1}`]);
    assert.strictEqual(o.node("i1").features[0].count, "=holes");
    assert.deepStrictEqual(notOk(o), []);
    copiesRound(o, 8);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), []);
    assert.strictEqual(copiesToUpgrade(o.model), 0);
    o.free();
}

// Load, the count down: holes 6 -> 4 by another client, with a body on the last copy (#8).
// Opened and upgraded (no ids wanted), #7 and #8 go, the body stands in naming #8, and the
// rest evaluates.
{
    const t = fresh();
    t.run({ op: "params", set: { holes: 6 } });
    countedPattern(t);
    t.run({ op: "sketch_pattern_edit", id: 3, exprs: { count: "=holes" }, copies: COPIES });
    t.run({ op: "solid", id: 20, from: 8, height: 5 });
    assert.deepStrictEqual(notOk(t), []);
    t.raw({ op: "param", name: "holes", value: 4 });
    const text = wasm[K + "document_save"](t.doc);
    t.free();
    const o = fresh(text);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), [1]);
    assert.strictEqual(copiesToUpgrade(o.model), 0);
    o.run({ op: "upgrade_sketches" });
    assert.deepStrictEqual(o.item(3).instances, [4, 5, 6]);
    for (const m of [7, 8]) assert.strictEqual(o.model.item(m), undefined, `#${m} is gone`);
    const src = o.node("i20_src");
    assert.deepStrictEqual([src.kind, src.why], ["value.unresolved", "i20_src: curve #8 is gone"]);
    assert.deepStrictEqual(notOk(o).map((s) => s.id).sort(), ["i20", "i20_src"]);
    copiesRound(o, 4);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), []);
    o.free();
}

// The upgrade's re-run past a sketch the probe refuses keeps its `copies`: an old sketch (#40,
// records in its head only, a line 1e-10 long beside a fixed one, as forge-document.mjs's)
// is skipped, and pattern 1 still takes its two new ids.
{
    const t = fresh();
    t.run({ op: "params", set: { holes: 6 } });
    countedPattern(t);
    t.run({ op: "sketch_pattern_edit", id: 3, exprs: { count: "=holes" }, copies: COPIES });
    t.run({ op: "sketch", id: 40, mode: "offset", base: "top", offset: 5 });
    t.run({ op: "add", id: 41, kind: "line", plane: 40, shape: { x0: 0, y0: 0, x1: 10, y1: 0 } });
    t.run({ op: "add", id: 42, kind: "line", plane: 40, shape: { x0: 20, y0: 0, x1: 20 + 1e-10, y1: 0 } });
    t.raw({ op: "batch", ops: [{ op: "set", id: "i40", fields: { forge_constraints: [{ id: 1, kind: "fix", refs: [{ curve: 41, at: "start" }] }] } }, { op: "param", name: "holes", value: 8 }], message: "another client" });
    const text = wasm[K + "document_save"](t.doc);
    t.free();
    const o = fresh(text);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), [1, 40]);
    const { skipped } = o.run({ op: "upgrade_sketches", copies: [50, 51] });
    assert.deepStrictEqual(skipped, [o.item(40).name]);
    assert.deepStrictEqual(o.item(3).instances, [4, 5, 6, 7, 8, 50, 51]);
    copiesRound(o, 8);
    assert.strictEqual(o.node("i40").entities, undefined);
    o.free();
}

// The same for a live polygon's chain: n 7 -> 5 by another client leaves its outline naming
// sides the node no longer has; the upgrade on load names five, and the document evaluates.
{
    const t = fresh();
    t.run({ op: "params", set: { n: 7 } });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "polygon", plane: 1, shape: { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 } });
    t.run({ op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] }] }] });
    t.run({ op: "set", id: 2, exprs: { sides: "=n" } });
    assert.strictEqual(t.node("i2").entities.length, 7);
    t.raw({ op: "param", name: "n", value: 5 });
    const text = wasm[K + "document_save"](t.doc);
    t.free();
    const o = fresh(text);
    assert.ok(notOk(o).some((s) => s.id === "i2"), "the outline names a side the node lost");
    assert.deepStrictEqual(sketchesToUpgrade(o.model), [1]);
    assert.strictEqual(copiesToUpgrade(o.model), 0);
    o.run({ op: "upgrade_sketches" });
    assert.deepStrictEqual(o.node("i2").entities, Array.from({ length: 5 }, (_, k) => `2:ring#side${k}`));
    assert.strictEqual(o.item(2).shape.sides, 5);
    assert.deepStrictEqual(notOk(o), []);
    sidesAt(o, 2, 5);
    assert.deepStrictEqual(sketchesToUpgrade(o.model), []);
    o.free();
}

// An old file with nothing live loads as it is: nothing to upgrade, no ids wanted.
{
    const o = fresh(readFileSync(new URL("./fixtures/forge-tilted.json", import.meta.url), "utf8"));
    assert.deepStrictEqual(sketchesToUpgrade(o.model), []);
    assert.strictEqual(copiesToUpgrade(o.model), 0);
    o.free();
}

// The census: every file with forge records (the examples, the fixtures, the golden corpus's
// documents), upgraded: every sketch node evaluates, every switched curve draws as a plain
// curve of its read-back shape, every body as before.
{
    const roots = [["examples"], ["test", "fixtures"], ["test", "fixtures", "golden", "documents"]];
    const files = roots.flatMap((r) => readdirSync(new URL(`../${r.join("/")}/`, import.meta.url)).filter((f) => f.endsWith(".json")).map((f) => `${r.join("/")}/${f}`));
    let withRecords = 0, sketches = 0, curves = 0;
    for (const file of files) {
        const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
        if (!text.includes("\"forge_constraints\"") || !text.includes("\"cadaclysm-blacksmith\"")) continue;
        withRecords++;
        const got = census(wasm, text);
        assert.deepStrictEqual(got.failures, [], file);
        assert.ok(got.sketches > 0 && got.curves > 0, `${file}: ${JSON.stringify(got)}`);
        sketches += got.sketches;
        curves += got.curves;
    }
    assert.ok(withRecords >= 2, `${withRecords} files with records`);
    console.log(`census: ${withRecords} files, ${sketches} sketches, ${curves} switched curves`);
}

// A surface over one curve of a sketch hides that curve and leaves the sketch shown while it
// has others still to use (construction curves aside); the last one used hides it.
{
    const t = fresh();
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind: "rect", plane: 1, shape: { x0: 0, y0: 0, x1: 60, y1: 30 } });
    t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: 15, cy: 15, r: 5 } });
    t.run({ op: "add", id: 4, kind: "circle", plane: 1, shape: { cx: 45, cy: 15, r: 5 } });
    t.run({ op: "add", id: 5, kind: "line", plane: 1, shape: { x0: 0, y0: 0, x1: 60, y1: 30 } });
    t.run({ op: "set", id: 5, construction: true });
    t.run({ op: "surface", id: 6, loops: [[3]], plane: 1 });
    assert.deepStrictEqual([1, 2, 3, 4].map((n) => t.item(n).hidden === true), [false, false, true, false]);
    t.run({ op: "surface", id: 7, loops: [[2], [4]], plane: 1 });
    assert.deepStrictEqual([1, 2, 4].map((n) => t.item(n).hidden === true), [true, true, true]);
    t.free();
}

console.log("forge-commands: ok");
