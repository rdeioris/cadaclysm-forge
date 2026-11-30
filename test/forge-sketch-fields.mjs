// A sketch curve's fields take expressions: a number, a parameter, `name = value`, any
// document expression. Each curve kind's fields hold their numbers in the sketch node
// ("=text" in its entities, which the kernel holds in every solve); a parameter change moves
// the curve and what is built on it in one commit, one undo; a rename rewrites the texts, a
// delete of a used parameter is refused; a field that fights a constraint is refused naming it.
//
//     node test/forge-sketch-fields.mjs
import assert from "node:assert";
import { loadWasm } from "./package.mjs";
import { Model, UNITS } from "../forge-model.js";
import { command, readItem, Draft } from "../forge-commands.js";
import { buildModel, writeBack, freeModel } from "../forge-constraints.js";

const wasm = await loadWasm();
const K = "cadaclysm_blacksmith_";

function fresh() {
    const doc = wasm[K + "document_new"](UNITS);
    const model = new Model(wasm, doc);
    const run = (cmd) => {
        wasm[K + "document_evaluate"](doc, false);
        return command(wasm, model, doc, cmd);
    };
    const nodes = () => JSON.parse(wasm[K + "document_nodes"](doc, null));
    const node = (id) => nodes().find((n) => n.id === id);
    const item = (n) => readItem(new Draft(model), n);
    const revision = () => wasm[K + "document_revision"](doc);
    const undo = () => model.refresh(wasm[K + "document_undo"](doc));
    const states = () => JSON.parse(wasm[K + "document_evaluate"](doc, false));
    return { doc, model, run, nodes, node, item, revision, undo, states, free: () => wasm[K + "document_free"](doc) };
}

const near = (a, b, what = "") => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} vs ${b}`);
function refused(t, cmd, words) {
    const before = JSON.stringify(t.nodes()), rev = t.revision();
    assert.throws(() => t.run(cmd), (e) => e instanceof Error && words.test(e.message), JSON.stringify(cmd));
    assert.strictEqual(JSON.stringify(t.nodes()), before);
    assert.strictEqual(t.revision(), rev);
}
// Every node evaluates.
const allOk = (t) => {
    const bad = t.states().filter((s) => s.state !== "ok");
    assert.deepStrictEqual(bad, [], JSON.stringify(bad));
};
// The sketch node's entity `id`.
const entity = (t, id) => (t.node("i1").entities ?? []).find((e) => e.id === id);

// A document with parameters `params`, Sketch 1 on Top, and curve 2 of `kind` and `shape` on it.
function withCurve(params, kind, shape) {
    const t = fresh();
    t.run({ op: "params", set: params });
    t.run({ op: "sketch", id: 1, mode: "offset", base: "top", offset: 0 });
    t.run({ op: "add", id: 2, kind, plane: 1, shape });
    return t;
}

// The fields of each kind, typed as expressions: the item's numbers are their values, the
// node holds the texts, a parameter change moves the curve (one commit, one undo), every node
// evaluates.
const KINDS = [
    { kind: "line", shape: { x0: 0, y0: 0, x1: 10, y1: 0 }, exprs: { "shape.x0": "=a", "shape.y0": "=a / 2", "shape.x1": "=b", "shape.y1": "=b - a" },
      node: [["2:start", "point", ["=a", "=a / 2"]], ["2:end", "point", ["=b", "=b - a"]]] },
    { kind: "rect", shape: { x0: 0, y0: 0, x1: 10, y1: 5 }, exprs: { "shape.x0": "=a", "shape.y1": "=b" },
      node: [["2:corner:0", "point", ["=a", 0]], ["2:corner:2", "point", [10, "=b"]]] },
    { kind: "circle", shape: { cx: 0, cy: 0, r: 5 }, exprs: { "shape.cx": "=a", "shape.cy": "=-a", "shape.r": "=b / 4" },
      node: [["2:centre", "point", ["=a", "=-a"]], ["2:curve", "circle", ["2:centre", "=b / 4"]]] },
    { kind: "arc", shape: { x0: 10, y0: 0, xm: 0, ym: 10, x1: -10, y1: 0 }, exprs: { "shape.x0": "=b", "shape.x1": "=-b" },
      node: [["2:start", "point", ["=b", 0]], ["2:end", "point", ["=-b", 0]]] },
    { kind: "arc", shape: { x0: 10, y0: 0, xm: 0, ym: 10, x1: -10, y1: 0 }, exprs: { "shape.x0": "=b - 2", "shape.ym": "=b - 2", "shape.x1": "=2 - b" },
      node: [["2:mid", "point", [0, "=b - 2"]], ["2:chord:0", "line", ["2:start", "2:mid"]]] },
    { kind: "polygon", shape: { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 }, exprs: { "shape.cx": "=a", "shape.r": "=b" },
      node: [["2:centre", "point", ["=a", 0]], ["2:ring", "circle", ["2:centre", "=b"]]] },
    { kind: "ellipse", shape: { cx: 0, cy: 0, rx: 8, ry: 4 }, exprs: { "shape.cx": "=a", "shape.rx": "=b", "shape.ry": "=b / 3" },
      node: [["2:centre", "point", ["=a", 0]], ["2:curve", "ellipse", ["2:centre", "2:major", "2:minor"]]] },
    { kind: "polyline", shape: { points: [[0, 0], [10, 0], [10, 10]], closed: false }, exprs: { "shape.points.1.0": "=b", "shape.points.2.1": "=a" },
      node: [["2:vertex:1", "point", ["=b", 0]], ["2:vertex:2", "point", [10, "=a"]]] },
    { kind: "nurbs", shape: { points: [[0, 0], [5, 5], [10, 0], [15, 5]], degree: 3, weights: [1, 1, 1, 1], closed: false }, exprs: { "shape.points.0.1": "=a", "shape.points.3.0": "=b" },
      node: [["2:vertex:0", "point", [0, "=a"]], ["2:vertex:3", "point", ["=b", 5]]] },
];
const value = (text, p) => Function("a", "b", `return ${text.slice(1)};`)(p.a, p.b);
const at = (shape, key) => key.split(".").slice(1).reduce((v, k) => v[Array.isArray(v) ? Number(k) : k], shape);
for (const k of KINDS) {
    const t = withCurve({ a: 2, b: 12 }, k.kind, k.shape);
    t.run({ op: "set", id: 2, exprs: k.exprs });
    for (const [key, text] of Object.entries(k.exprs)) near(at(t.item(2).shape, key), value(text, { a: 2, b: 12 }), `${k.kind} ${key}`);
    assert.deepStrictEqual(t.item(2).exprs, k.exprs);
    for (const [id, field, want] of k.node) assert.deepStrictEqual(entity(t, id)?.[field], want, `${k.kind} ${id}: ${JSON.stringify(t.node("i1").entities)}`);
    allOk(t);
    // a parameter change: one commit, the curve follows, one undo puts it back
    const before = JSON.stringify(t.nodes()), rev = t.revision();
    const { op } = t.run({ op: "params", set: { a: 3, b: 14 } });
    assert.ok(op.ops.every((o) => o.op === "param"), `${k.kind}: ${JSON.stringify(op.ops)}`);
    assert.strictEqual(t.revision(), rev + 1);
    for (const [key, text] of Object.entries(k.exprs)) near(at(t.item(2).shape, key), value(text, { a: 3, b: 14 }), `${k.kind} ${key} after the change`);
    allOk(t);
    t.undo();
    assert.strictEqual(JSON.stringify(t.nodes()), before, `${k.kind}: one undo`);
    for (const [key, text] of Object.entries(k.exprs)) near(at(t.item(2).shape, key), value(text, { a: 2, b: 12 }), `${k.kind} ${key} undone`);
    // a number over an expression makes the field plain again
    const first = Object.keys(k.exprs)[0];
    t.run({ op: "set", id: 2, exprs: { [first]: null } });
    assert.ok(!Object.hasOwn(t.item(2).exprs ?? {}, first), `${k.kind}: ${first} plain again`);
    allOk(t);
    t.free();
}

// A held ellipse is the kernel's: its node is `curve.from_sketch`, its semi-axes the values of
// its own distances; a semi-axis that is not positive is refused.
{
    const t = withCurve({ a: 2, b: 12 }, "ellipse", { cx: 0, cy: 0, rx: 8, ry: 4 });
    t.run({ op: "set", id: 2, exprs: { "shape.rx": "=b", "shape.ry": "=b / 3" } });
    assert.strictEqual(t.node("i2").kind, "curve.from_sketch");
    const values = t.node("i1").constraints.filter((k) => k.kind === "distance").map((k) => k.value);
    assert.deepStrictEqual(values, ["=b", "=b / 3"]);
    refused(t, { op: "params", set: { b: -3 } }, /^Ellipse 1 rx = -3: a semi-axis must be positive$/);
    t.run({ op: "set", id: 2, exprs: { "shape.rx": null, "shape.ry": null } });
    assert.strictEqual(t.node("i2").kind, "curve.ellipse");
    allOk(t);
    t.free();
}

// A polygon's angle holds the spoke to its first corner at that angle (radians) to a level
// axis; its sides then take a number, and its angle a number while its sides follow one.
{
    const t = withCurve({ a: 2, n: 5 }, "polygon", { cx: 0, cy: 0, r: 10, sides: 6, angle: 0 });
    t.run({ op: "set", id: 2, exprs: { "shape.angle": "=a * 5 deg" } });
    near(t.item(2).shape.angle, 10 * Math.PI / 180, "angle");
    assert.deepStrictEqual(t.node("i1").constraints.filter((k) => k.kind === "angle").map((k) => k.value), ["=a * 5 deg"]);
    t.run({ op: "params", set: { a: 3 } });
    near(t.item(2).shape.angle, 15 * Math.PI / 180, "angle after the change");
    allOk(t);
    refused(t, { op: "set", id: 2, exprs: { sides: "=n" } }, /^set: Polygon 1 sides take a number while its angle follows a parameter$/);
    t.free();
}

// `name = value` as the field sends it: the parameter and the link in one commit, one undo.
{
    const t = withCurve({}, "circle", { cx: 0, cy: 0, r: 5 });
    const rev = t.revision();
    t.run({ op: "params", set: { hole_r: 7 }, values: [{ id: 2, key: "shape.r", value: 7, expr: "=hole_r" }] });
    assert.strictEqual(t.revision(), rev + 1);
    assert.deepStrictEqual([t.item(2).shape.r, t.item(2).exprs], [7, { "shape.r": "=hole_r" }]);
    assert.deepStrictEqual(entity(t, "2:curve").circle, ["2:centre", "=hole_r"]);
    t.undo();
    assert.deepStrictEqual([t.item(2).shape.r, t.item(2).exprs], [5, undefined]);
    t.free();
}

// A rename rewrites the field's text, in the item and in the node; a delete of a parameter a
// field reads is refused naming the curve; any document expression goes (units, functions).
{
    const t = withCurve({ w: 40 }, "circle", { cx: 0, cy: 0, r: 5 });
    t.run({ op: "set", id: 2, exprs: { "shape.cx": "=w / 2", "shape.r": "=1 in" } });
    near(t.item(2).shape.cx, 20, "cx");
    near(t.item(2).shape.r, 25.4, "1 in");
    t.run({ op: "params", rename: { from: "w", to: "width" } });
    assert.deepStrictEqual(t.item(2).exprs, { "shape.cx": "=width / 2", "shape.r": "=1 in" });
    assert.deepStrictEqual(entity(t, "2:centre").point, ["=width / 2", 0]);
    refused(t, { op: "params", set: { width: null } }, /width is used by Circle 1|unknown name `width`/);
    t.run({ op: "set", id: 2, exprs: { "shape.cy": "=sin(30 deg) * width" } });
    near(t.item(2).shape.cy, 20, "sin(30 deg) * width");
    allOk(t);
    t.free();
}

// What is built on the curve follows: a disc extruded from the circle grows with its radius.
{
    const t = withCurve({ r: 5 }, "circle", { cx: 0, cy: 0, r: 5 });
    t.run({ op: "set", id: 2, exprs: { "shape.r": "=r" } });
    t.run({ op: "surface", id: 3, loops: [[2]], plane: 1 });
    t.run({ op: "solid", id: 4, from: 3, height: 2 });
    const volume = () => {
        wasm[K + "document_evaluate"](t.doc, false);
        const s = wasm[K + "document_result_solid"](t.doc, "i4");
        try { return wasm[K + "mass_properties"](s, 1e-9)[6]; } finally { wasm[K + "solid_free"](s); }
    };
    assert.ok(Math.abs(volume() - Math.PI * 25 * 2) < 1e-3, `volume at r 5: ${volume()}`);
    t.run({ op: "params", set: { r: 8 } });
    assert.ok(Math.abs(volume() - Math.PI * 64 * 2) < 1e-3, `volume at r 8: ${volume()}`);
    allOk(t);
    t.free();
}

// Refusals: a field that fights a dimension names it; a text that does not evaluate, a
// radius that is not positive, a closed spline's points, a body's figure.
{
    const t = withCurve({ r: 8 }, "circle", { cx: 0, cy: 0, r: 5 });
    t.run({ op: "edit", items: [{ id: 1, constraints: [{ id: 1, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 5, driving: true }] }] });
    refused(t, { op: "set", id: 2, exprs: { "shape.r": "=r" } }, /^Circle 1 r: over-constrained: it fights Sketch 1 › radius 1$/);
    refused(t, { op: "set", id: 2, exprs: { "shape.cx": "=nope" } }, /^set: `nope` is not a parameter$/);
    refused(t, { op: "set", id: 2, exprs: { "shape.cx": "=r +" } }, /^Circle 1 cx: /);
    t.run({ op: "set", id: 2, exprs: { "shape.cx": "=r" } });
    refused(t, { op: "params", set: { r: "=r * 0 - 1" } }, /./);
    t.free();
}
{
    const t = withCurve({ r: 8 }, "circle", { cx: 0, cy: 0, r: 5 });
    t.run({ op: "set", id: 2, exprs: { "shape.r": "=r" } });
    refused(t, { op: "params", set: { r: -2 } }, /^Circle 1 r = -2: a radius must be positive$/);
    near(t.item(2).shape.r, 8, "r kept");
    t.free();
}
{
    const t = withCurve({ a: 3 }, "nurbs", { points: [[0, 0], [5, 5], [10, 0], [5, -5]], degree: 3, weights: [1, 1, 1, 1], closed: true });
    refused(t, { op: "set", id: 2, exprs: { "shape.points.0.0": "=a" } }, /^set: NURBS 1 point 1 x takes a number: a closed spline cannot follow a parameter$/);
    t.free();
}

// Round on a rectangle on a sketch: it stays a rectangle, its fields keep their expressions,
// its corners the sketch fillet's (an arc tangent to both sides, the corner kept as a point),
// the radius `shape.r` a field that takes an expression too. The extrusion's volume is the
// rounded outline's: (w h - (4 - pi) r^2) * height.
{
    const volume = (t, id) => {
        t.states();
        const s = wasm[K + "document_result_solid"](t.doc, id);
        try { return wasm[K + "mass_properties"](s, 1e-9)[6]; } finally { wasm[K + "solid_free"](s); }
    };
    const rounded = (w, h, r) => (w * h - (4 - Math.PI) * r * r) * 3;
    const nearVolume = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6 * b, `${what}: ${a} vs ${b}`);
    for (const [x0, x1] of [[0, 20], [20, 0]]) {   // counter-clockwise and clockwise corners
        const t = withCurve({ h: 10 }, "rect", { x0, y0: 0, x1, y1: 10 });
        t.run({ op: "set", id: 2, exprs: { "shape.y0": "=-h * 2", "shape.y1": "=h" } });
        t.run({ op: "sweep", id: 3, source: 2, kind: "solid", height: 3 });
        t.run({ op: "round", ids: [2], radius: 2 });
        const c = t.item(2);
        assert.strictEqual(c.kind, "rect");
        assert.deepStrictEqual(c.exprs, { "shape.y0": "=-h * 2", "shape.y1": "=h" });
        near(c.shape.r, 2, "r");
        assert.strictEqual(t.node("i2").kind, "curve.from_sketch_chain");
        assert.strictEqual(t.node("i2").entities.length, 8);
        assert.deepStrictEqual(entity(t, "2:corner:0").point, [x0, "=-h * 2"]);
        assert.ok(entity(t, "2:round:0").arc, JSON.stringify(t.node("i1").entities));
        const radii = (t.node("i1").constraints ?? []).filter((k) => /_distance$/.test(k.kind)).map((k) => Math.abs(k.value));
        assert.deepStrictEqual(radii, Array(8).fill(2));
        allOk(t);
        nearVolume(volume(t, "i3"), rounded(20, 30, 2), "volume");
        // the radius as an expression, then a parameter change: one commit, one undo
        t.run({ op: "set", id: 2, exprs: { "shape.r": "=h / 4" } });
        near(t.item(2).shape.r, 2.5, "r = h / 4");
        assert.deepStrictEqual(new Set((t.node("i1").constraints ?? []).filter((k) => /_distance$/.test(k.kind)).map((k) => k.value)), new Set(["=h / 4", "=-(h / 4)"]));
        nearVolume(volume(t, "i3"), rounded(20, 30, 2.5), "volume at r = h / 4");
        const before = JSON.stringify(t.nodes()), rev = t.revision();
        t.run({ op: "params", set: { h: 6 } });
        assert.strictEqual(t.revision(), rev + 1);
        near(t.item(2).shape.r, 1.5, "r after the change");
        near(t.item(2).shape.y0, -12, "y0 after the change");
        allOk(t);
        nearVolume(volume(t, "i3"), rounded(20, 18, 1.5), "volume after the change");
        t.undo();
        assert.strictEqual(JSON.stringify(t.nodes()), before, "one undo");
        // a radius that does not fit is refused, typed or by a parameter
        refused(t, { op: "round", ids: [2], radius: 10 }, /^round: Rectangle 1: a corner radius of 10 needs sides longer than 20$/);
        refused(t, { op: "params", set: { h: 40 } }, /^Rectangle 1: a corner radius of 10 needs sides longer than 20$/);
        refused(t, { op: "set", id: 2, exprs: { "shape.r": "=-h" } }, /a corner radius cannot be negative/);
        // round again: the new radius, its expression gone
        t.run({ op: "round", ids: [2], radius: 1 });
        assert.deepStrictEqual(t.item(2).exprs, { "shape.y0": "=-h * 2", "shape.y1": "=h" });
        nearVolume(volume(t, "i3"), rounded(20, 30, 1), "volume at r = 1");
        // r 0: square corners again
        t.run({ op: "set", id: 2, shape: { ...t.item(2).shape, r: 0 } });
        assert.strictEqual(t.node("i2").entities.length, 4);
        nearVolume(volume(t, "i3"), 20 * 30 * 3, "square volume");
        allOk(t);
        t.free();
    }
}

// Round on a rectangle the records bind to a circle: a record on a side still names the side
// corner to corner (a length, a midpoint, a tangent), so nothing moves -- not in the
// document's solve, not in the page's -- counter-clockwise and clockwise.
{
    const R = (at) => ({ curve: 2, at }), C = (at) => ({ curve: 3, at });
    const bounds = (t, id) => {
        t.states();
        const s = wasm[K + "document_result_solid"](t.doc, id);
        try { const b = Array.from(wasm[K + "bounds64"](s, 0.01)); return [b[0], b[1], b[3], b[4]].map((v) => +v.toFixed(6)); } finally { wasm[K + "solid_free"](s); }
    };
    const pageMoves = (t) => {
        const curves = [t.item(2), t.item(3)];
        const m = buildModel(wasm, readItem(new Draft(t.model), 1, { raw: true }), curves, {});
        try {
            assert.deepStrictEqual(m.refused, [], "refused records");
            return writeBack(wasm, m, new Map(curves.map((c) => [c.id, c]))).filter((x) => JSON.stringify(x.shape) !== JSON.stringify(curves.find((c) => c.id === x.id).shape));
        } finally { freeModel(wasm, m); }
    };
    for (const [x0, x1] of [[0, 40], [40, 0]]) {
        const cases = {
            length: [{ cx: 10, cy: 10 }, [{ id: 1, kind: "length", refs: [R("side:0")], value: 40, driving: true }]],
            midpoint: [{ cx: 20, cy: 0 }, [{ id: 1, kind: "midpoint", refs: [C("centre"), R("side:0")], driving: true }]],
            mixed: [{ cx: x1 - 5 * Math.sign(x1 - x0), cy: 15 }, [
                { id: 1, kind: "tangent", refs: [R("side:2"), C("curve")], driving: true },
                { id: 2, kind: "tangent", refs: [R("side:1"), C("curve")], driving: true },
                { id: 3, kind: "radius", refs: [C("curve")], value: 5, driving: true },
                { id: 4, kind: "length", refs: [R("side:0")], value: 40, driving: true },
                { id: 5, kind: "length", refs: [R("side:1")], value: 20, driving: true },
                { id: 6, kind: "fix", refs: [R("corner:0")], driving: true }]],
        };
        for (const [name, [at, records]] of Object.entries(cases)) {
            const t = withCurve({}, "rect", { x0, y0: 0, x1, y1: 20 });
            t.run({ op: "add", id: 3, kind: "circle", plane: 1, shape: { cx: at.cx, cy: at.cy, r: 5 } });
            t.run({ op: "set", id: 1, constraints: records });
            t.run({ op: "sweep", id: 4, source: 2, kind: "solid", height: 1 });
            t.run({ op: "sweep", id: 5, source: 3, kind: "solid", height: 1 });
            const want = [[Math.min(x0, x1), 0, Math.max(x0, x1), 20], [at.cx - 5, at.cy - 5, at.cx + 5, at.cy + 5]];
            t.run({ op: "round", ids: [2], radius: 2 });
            allOk(t);
            assert.deepStrictEqual([bounds(t, "i4"), bounds(t, "i5")], want, `${name} ${x0}->${x1}: the document's solve`);
            assert.deepStrictEqual(pageMoves(t), [], `${name} ${x0}->${x1}: the page's solve`);
            t.free();
        }
    }
}

console.log("forge-sketch-fields: ok");
