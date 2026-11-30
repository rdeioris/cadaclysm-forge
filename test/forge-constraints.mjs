// The forge's constraint layer against the real wasm (run `npm run setup` first).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWasm } from "./package.mjs";
import { KINDS, DIMENSIONS, spotsOf, buildModel, freeModel, writeBack, rebase } from "../forge-constraints.js";
import { inferForCurve, migrateCoincidences, pruneConstraints } from "../forge-constraints.js";
import { solveModel, dragModel, diagnoseModel, addConstraint, removeConstraint, setValue, setDriving, measure, nextConstraintId } from "../forge-constraints.js";
import { placeSpot } from "../forge-constraints.js";
import { stackMarks } from "../forge-constraints.js";
import { retryRefused, revertRetried, isConflictRefusal } from "../forge-constraints.js";
import { mergedEnds, remapMerged, remapExploded } from "../forge-constraints.js";
import { dimensionValue, constraintRows, spotName } from "../forge-constraints.js";
import { geometryOf } from "../forge-constraints.js";
import { curveEntities, recordConstraint, sketchLists } from "../forge-constraints.js";
import { Model, openDocument, UNITS } from "../forge-model.js";
import { pageItems } from "../forge-commands.js";

const here = dirname(fileURLToPath(import.meta.url));
const w = await loadWasm();

const sketch = (constraints) => ({ id: 1, kind: "sketch", constraints });
const curve = (id, kind, shape) => ({ id, kind, plane: 1, shape });
const byId = (cs) => new Map(cs.map((c) => [c.id, c]));

// 30 kinds in code order, 11 dimensions
assert.equal(KINDS.length, 30);
assert.equal(KINDS[0], "coincident");
assert.equal(KINDS[26], "diameter");
assert.deepEqual(KINDS.slice(27), ["smooth", "translated", "rotated"]);
assert.equal(DIMENSIONS.size, 11);

// spots per kind
assert.deepEqual(spotsOf(curve(2, "line", { x0: 0, y0: 0, x1: 1, y1: 0 })), ["start", "end", "curve"]);
assert.deepEqual(spotsOf(curve(2, "rect", { x0: 0, y0: 0, x1: 1, y1: 1 })), ["corner:0", "corner:1", "corner:2", "corner:3", "side:0", "side:1", "side:2", "side:3"]);
assert.deepEqual(spotsOf(curve(2, "polyline", { points: [[0, 0], [1, 0], [1, 1]], closed: false })), ["vertex:0", "vertex:1", "vertex:2", "side:0", "side:1", "start", "end"]);

// an unconstrained build writes nothing back
{
    const cs = [
        curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 1 }),
        curve(3, "arc", { x0: 10, y0: 0, xm: 13, ym: 3, x1: 10, y1: 6 }),
        curve(4, "circle", { cx: 20, cy: 20, r: 4 }),
        curve(5, "rect", { x0: 30, y0: 0, x1: 40, y1: 8 }),
        curve(6, "polygon", { cx: 0, cy: 30, r: 5, sides: 6, angle: 15 * Math.PI / 180 }),
        curve(7, "nurbs", { points: [[0, 50], [5, 55], [10, 50], [15, 55]], weights: null, degree: 3, closed: false }),
        curve(8, "ellipse", { cx: 50, cy: 50, rx: 6, ry: 3 }),
    ];
    const m = buildModel(w, sketch([]), cs);
    assert.deepEqual(m.stale, []);
    assert.deepEqual(m.refused, []);
    w.cadaclysm_blacksmith_sketch_solve(m.h);
    assert.deepEqual(writeBack(w, m, byId(cs)), [], "a solved, unconstrained sketch moves nothing");
    freeModel(w, m);
}

// a clockwise 3-point arc round-trips with its direction kept
{
    const arc = curve(2, "arc", { x0: 0, y0: 6, xm: 3, ym: 3, x1: 0, y1: 0 });
    const m = buildModel(w, sketch([]), [arc]);
    assert.equal(m.parts.get(2).reversed, true);
    const s = m.entity.get("2:start");
    w.cadaclysm_blacksmith_sketch_drag(m.h, Uint32Array.of(s), Float64Array.of(0, 7));
    const [moved] = writeBack(w, m, byId([arc]));
    assert.equal(moved.id, 2);
    assert.ok(Math.abs(moved.shape.x0) < 1e-9 && Math.abs(moved.shape.y0 - 7) < 1e-9, JSON.stringify(moved.shape));
    // the through-point stays on the arc between its ends, on the side it was drawn
    const c = w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:centre"));
    const r = Math.hypot(moved.shape.x0 - c[0], moved.shape.y0 - c[1]);
    assert.ok(Math.abs(Math.hypot(moved.shape.xm - c[0], moved.shape.ym - c[1]) - r) < 1e-9);
    assert.ok(moved.shape.xm > c[0], "the through-point is still on the arc's own side");
    freeModel(w, m);
}

// a dragged polygon vertex keeps it regular
{
    const poly = curve(2, "polygon", { cx: 0, cy: 0, r: 5, sides: 5, angle: 0 });
    const m = buildModel(w, sketch([]), [poly]);
    w.cadaclysm_blacksmith_sketch_drag(m.h, Uint32Array.of(m.entity.get("2:vertex:0")), Float64Array.of(8, 0));
    const [moved] = writeBack(w, m, byId([poly]));
    assert.equal(moved.shape.sides, 5);
    assert.ok(Math.abs(moved.shape.r - Math.hypot(8 - moved.shape.cx, 0 - moved.shape.cy)) < 1e-9);
    freeModel(w, m);
}

// stored constraints bind spots; a missing spot is stale, not an error
{
    const a = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    const b = curve(3, "line", { x0: 10, y0: 0, x1: 10, y1: 5 });
    const m = buildModel(w, sketch([
        { id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "start" }] },
        { id: 2, kind: "length", refs: [{ curve: 3, at: "curve" }], value: 5, driving: true },
        { id: 3, kind: "horizontal", refs: [{ curve: 9, at: "start" }, { curve: 2, at: "end" }] },
    ]), [a, b]);
    assert.deepEqual(m.stale, [3]);
    assert.equal(m.kernelOf.size, 2);
    freeModel(w, m);
}
// a rectangle fixed at a corner with both sizes is fully defined; its free curves go away
{
    const r = curve(2, "rect", { x0: 0, y0: 0, x1: 40, y1: 30 });
    const m = buildModel(w, sketch([]), [r]);
    assert.equal(diagnoseModel(w, m).state, "under");
    assert.ok(diagnoseModel(w, m).freeCurves.has(2));
    assert.ok(addConstraint(w, m, { id: 1, kind: "fix", refs: [{ curve: 2, at: "corner:0" }] }).ok);
    assert.ok(addConstraint(w, m, { id: 2, kind: "length", refs: [{ curve: 2, at: "side:0" }], value: 60, driving: true }).ok);
    assert.ok(addConstraint(w, m, { id: 3, kind: "length", refs: [{ curve: 2, at: "side:1" }], value: 30, driving: true }).ok);
    const d = diagnoseModel(w, m);
    assert.equal(d.state, "full");
    assert.equal(d.freeCurves.size, 0);
    const [moved] = writeBack(w, m, byId([r]));
    assert.ok(Math.abs(moved.shape.x1 - 60) < 1e-9);
    // a conflicting diagonal is refused, names what it fights, and changes nothing
    const refused = addConstraint(w, m, { id: 4, kind: "distance", refs: [{ curve: 2, at: "corner:0" }, { curve: 2, at: "corner:2" }], value: 10, driving: true });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /over-constrained/);
    assert.ok(refused.with.includes(2) && refused.with.includes(3), JSON.stringify(refused.with));
    assert.ok(!refused.with.includes(4));
    assert.equal(m.kernelOf.has(4), false);
    assert.ok(Math.abs(measure(w, m, 2) - 60) < 1e-9);
    // a dimension edit moves the geometry
    assert.ok(setValue(w, m, 2, 50).ok);
    assert.ok(Math.abs(writeBack(w, m, byId([r]))[0].shape.x1 - 50) < 1e-9);
    // a driven dimension reports; made driving again it holds what it measures
    const driven = setDriving(w, m, 3, false);
    assert.ok(driven.ok && driven.report.status === "converged", JSON.stringify(driven));
    assert.equal(diagnoseModel(w, m).state, "under");
    assert.ok(setDriving(w, m, 3, true).ok);
    assert.equal(diagnoseModel(w, m).state, "full");
    // removing a constraint frees what it held
    removeConstraint(w, m, 1);
    assert.equal(m.kernelOf.has(1), false);
    assert.equal(diagnoseModel(w, m).state, "under");
    const unknown = setValue(w, m, 1, 5);
    assert.equal(unknown.ok, false);
    freeModel(w, m);
}

// a drag through a coincident joint carries the other line along
{
    const a = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    const b = curve(3, "line", { x0: 10, y0: 0, x1: 10, y1: 5 });
    const m = buildModel(w, sketch([{ id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "start" }] }]), [a, b]);
    const rep = dragModel(w, m, [{ curve: 2, at: "end", x: 12, y: 1 }]);
    assert.equal(rep.status, "converged");
    assert.ok(Array.isArray(rep.ids) && Number.isFinite(rep.iterations) && Number.isFinite(rep.residual));
    const moved = new Map(writeBack(w, m, byId([a, b])).map((c) => [c.id, c.shape]));
    assert.ok(Math.abs(moved.get(3).x0 - 12) < 1e-9 && Math.abs(moved.get(3).y0 - 1) < 1e-9);
    assert.equal(solveModel(w, m).status, "converged");
    freeModel(w, m);
}
assert.equal(nextConstraintId(sketch([])), 1);
assert.equal(nextConstraintId(sketch(undefined)), 1);
assert.equal(nextConstraintId(sketch([{ id: 4 }, { id: 9 }])), 10);

// a polygon whose session vertices fold out of order is not written, and says so
{
    const sq = curve(2, "polygon", { cx: 0, cy: 0, r: 5, sides: 4, angle: 0 });
    const m = buildModel(w, sketch([]), [sq]);
    // +x, -y, -x, +y: every side still equal and on the ring, but run clockwise
    w.cadaclysm_blacksmith_sketch_set_point(m.h, m.entity.get("2:vertex:1"), 0, -5);
    w.cadaclysm_blacksmith_sketch_set_point(m.h, m.entity.get("2:vertex:3"), 0, 5);
    assert.equal(solveModel(w, m).status, "converged");
    assert.deepEqual(writeBack(w, m, byId([sq])), []);
    assert.deepEqual(m.withheld.map((x) => x.id), [2], JSON.stringify(m.withheld));
    assert.match(m.withheld[0].error, /polygon 2/);
    freeModel(w, m);
}
// a regular drag leaves nothing withheld
{
    const poly = curve(2, "polygon", { cx: 0, cy: 0, r: 5, sides: 5, angle: 0 });
    const m = buildModel(w, sketch([]), [poly]);
    dragModel(w, m, [{ curve: 2, at: "vertex:0", x: 8, y: 0 }]);
    assert.equal(writeBack(w, m, byId([poly])).length, 1);
    assert.deepEqual(m.withheld, []);
    freeModel(w, m);
}

// a curve refused part way leaves none of its entities behind
{
    const a = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    const c = curve(3, "circle", { cx: 5, cy: 5, r: 0 });
    const m = buildModel(w, sketch([]), [a, c]);
    assert.equal(m.refused.length, 1);
    assert.equal(diagnoseModel(w, m).free, 4);
    assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_entities(m.h)).length, 3);
    freeModel(w, m);
}

// unknown sense or end names are refused, not defaulted
{
    const a = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    const b = curve(3, "line", { x0: 0, y0: 0, x1: 10, y1: 5 });
    const m = buildModel(w, sketch([
        { id: 1, kind: "angle", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }], value: 0.4, driving: true, sense: "sideways" },
        { id: 2, kind: "parallel", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }], end: "middle" },
    ]), [a, b]);
    assert.deepEqual(m.refused.map((x) => x.id).sort(), [1, 2], JSON.stringify(m.refused));
    assert.equal(m.kernelOf.size, 0);
    const added = addConstraint(w, m, { id: 3, kind: "angle", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }], value: 0.4, driving: true, sense: "up" });
    assert.equal(added.ok, false);
    assert.match(added.error, /sense/);
    freeModel(w, m);
}
// ---- inference, migration, pruning ----
{
    const ang = (deg) => ({ x0: 0, y0: 0, x1: 10 * Math.cos(deg * Math.PI / 180), y1: 10 * Math.sin(deg * Math.PI / 180) });
    const kinds = (c, snaps = [], others = []) => inferForCurve(c, snaps, byId([c, ...others]), 5).map((k) => k.kind);
    assert.deepEqual(kinds(curve(2, "line", ang(2.5))), ["horizontal"]);
    assert.deepEqual(kinds(curve(2, "line", ang(3.5))), []);
    assert.deepEqual(kinds(curve(2, "line", ang(87.5))), ["vertical"]);
    assert.deepEqual(kinds(curve(2, "line", ang(86.5))), []);
    assert.deepEqual(kinds(curve(2, "line", { x0: 1, y0: 1, x1: 1, y1: 1 })), []);
    assert.deepEqual(kinds(curve(2, "line", { x0: 1, y0: 1, x1: 1 + 1e-10, y1: 1 })), []);
    const hk = inferForCurve(curve(2, "line", ang(1)), [], byId([]), 7);
    assert.deepEqual(hk[0].refs, [{ curve: 2, at: "start" }, { curve: 2, at: "end" }]);
    assert.equal(hk[0].id, 7);

    // coincident from snaps
    const l1 = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 5 });
    const l2 = curve(3, "line", { x0: 10, y0: 5, x1: 20, y1: 20 });
    const co = inferForCurve(l2, [{ at: "start", target: { curve: 2, at: "end" } }], byId([l1, l2]), 1);
    assert.deepEqual(co.map((k) => k.kind), ["coincident"]);
    assert.deepEqual(co[0].refs, [{ curve: 3, at: "start" }, { curve: 2, at: "end" }]);
    const rc = curve(4, "rect", { x0: 0, y0: 0, x1: 3, y1: 3 });
    assert.deepEqual(kinds(l2, [{ at: "end", target: { curve: 4, at: "corner:2" } }], [rc]), ["coincident"]);
    assert.deepEqual(kinds(l2, [{ at: "curve", target: { curve: 2, at: "end" } }], [l1]), []);

    // concentric
    const c1 = curve(2, "circle", { cx: 5, cy: 5, r: 2 });
    const c2 = curve(3, "circle", { cx: 5, cy: 5, r: 4 });
    const cc = inferForCurve(c2, [{ at: "centre", target: { curve: 2, at: "centre" } }], byId([c1, c2]), 1);
    assert.deepEqual(cc.map((k) => k.kind), ["concentric"]);
    assert.deepEqual(cc[0].refs, [{ curve: 3, at: "curve" }, { curve: 2, at: "curve" }]);
    const pg = curve(4, "polygon", { cx: 5, cy: 5, r: 3, sides: 5, angle: 0 });
    const cp = inferForCurve(c2, [{ at: "centre", target: { curve: 4, at: "centre" } }], byId([pg, c2]), 1);
    assert.deepEqual(cp.map((k) => k.kind), ["coincident"]);
    assert.deepEqual(cp[0].refs, [{ curve: 3, at: "centre" }, { curve: 4, at: "centre" }]);

    // tangent: a line along +x ending at (10, 0); an arc starting there, leaving at `deg` from +x
    const ln = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    const arcAt = (deg, dir = 1) => {
        const t = deg * Math.PI / 180, r = 5;
        // a circle through (10,0) whose tangent there is (cos t, sin t); dir -1 runs it clockwise
        const o = [10 - dir * r * Math.sin(t), dir * r * Math.cos(t)];
        const a0 = Math.atan2(-o[1], 10 - o[0]);
        const pt = (a) => [o[0] + r * Math.cos(a), o[1] + r * Math.sin(a)];
        const m = pt(a0 + dir * 0.6), e = pt(a0 + dir * 1.2);
        return curve(3, "arc", { x0: 10, y0: 0, xm: m[0], ym: m[1], x1: e[0], y1: e[1] });
    };
    const snapEnd = [{ at: "start", target: { curve: 2, at: "end" } }];
    const t4 = inferForCurve(arcAt(4), snapEnd, byId([ln]), 1);
    assert.deepEqual(t4.map((k) => k.kind), ["coincident", "tangent"]);
    assert.deepEqual(t4[1].refs, [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }]);
    assert.equal(t4[1].sense, "auto");
    assert.deepEqual(inferForCurve(arcAt(6), snapEnd, byId([ln]), 1).map((k) => k.kind), ["coincident"]);
    // a clockwise arc leaving at 4 degrees, and at 6
    assert.deepEqual(inferForCurve(arcAt(4, -1), snapEnd, byId([ln]), 1).map((k) => k.kind), ["coincident", "tangent"]);
    assert.deepEqual(inferForCurve(arcAt(6, -1), snapEnd, byId([ln]), 1).map((k) => k.kind), ["coincident"]);
    // a cusp (the arc doubles back along the line) is only coincident
    for (const dir of [1, -1]) for (const d of [176, 184]) {
        assert.deepEqual(inferForCurve(arcAt(d, dir), snapEnd, byId([ln]), 1).map((k) => k.kind), ["coincident"], `cusp ${d} ${dir}`);
    }
    // at the line's START the line travels in along -d: carrying on along -d is tangent
    const ls = curve(2, "line", { x0: 10, y0: 0, x1: 20, y1: 0 });
    const snapStart = [{ at: "start", target: { curve: 2, at: "start" } }];
    for (const dir of [1, -1]) {
        assert.deepEqual(inferForCurve(arcAt(176, dir), snapStart, byId([ls]), 1).map((k) => k.kind), ["coincident", "tangent"]);
        assert.deepEqual(inferForCurve(arcAt(4, dir), snapStart, byId([ls]), 1).map((k) => k.kind), ["coincident"]);
    }
    // never between two spots of one curve
    assert.deepEqual(inferForCurve(arcAt(0), [{ at: "start", target: { curve: 3, at: "end" } }], byId([arcAt(0)]), 1), []);
    // no snap, no tangent
    assert.deepEqual(inferForCurve(arcAt(4), [], byId([ln]), 1), []);
}
{
    const mk = (cs) => migrateCoincidences({ id: 1, kind: "sketch" }, cs);
    const a = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 5 });
    const b = curve(3, "line", { x0: 10, y0: 5, x1: 20, y1: 0 });
    const m2 = mk([a, b]);
    assert.equal(m2.length, 1);
    assert.deepEqual(m2[0], { id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "start" }], driving: true });
    const c = curve(4, "line", { x0: 30, y0: 30, x1: 10, y1: 5 });
    const m3 = mk([a, b, c]);
    assert.equal(m3.length, 2);
    assert.deepEqual(m3.map((k) => k.id), [1, 2]);
    assert.ok(m3.every((k) => k.refs[0].curve === 2 && k.refs[0].at === "end"));
    assert.equal(mk([a, curve(3, "line", { x0: 10, y0: 5 + 1e-9, x1: 20, y1: 0 })]).length, 0);
    const pl = curve(5, "polyline", { points: [[0, 0], [4, 4]], closed: false });
    assert.equal(mk([a, pl]).length, 1);
    assert.equal(migrateCoincidences({ id: 1, kind: "sketch", constraints: [] }, [a, b]).length, 0);
}
{
    const l = curve(2, "line", { x0: 0, y0: 0, x1: 1, y1: 0 });
    const p = curve(3, "polyline", { points: [[0, 0], [1, 0], [1, 1]], closed: false });
    const keep = { id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "vertex:2" }] };
    const gone = { id: 2, kind: "horizontal", refs: [{ curve: 9, at: "start" }, { curve: 2, at: "end" }] };
    const vtx = { id: 3, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "vertex:3" }] };
    const r = pruneConstraints([keep, gone, vtx], byId([l, p]));
    assert.deepEqual(r.kept.map((k) => k.id), [1]);
    assert.deepEqual(r.dropped.map((k) => k.id), [2, 3]);
}
// base is read before the stored constraints go in. An arc whose through-point
// is off its mid-angle and a polygon at -30 degrees (its angle radians), untouched by an unrelated constraint,
// are not written; a line the constraint moved at build time is; a rebased curve is
// skipped until it moves again.
{
    const arc = curve(2, "arc", { x0: 10, y0: 0, xm: 0, ym: 10, x1: -6, y1: -8 });   // the through-point is not at the mid-angle
    const poly = curve(3, "polygon", { cx: 40, cy: 0, r: 5, sides: 6, angle: -30 * Math.PI / 180 });
    const a = curve(4, "line", { x0: 0, y0: 30, x1: 10, y1: 30 });
    const b = curve(5, "line", { x0: 12, y0: 31, x1: 20, y1: 40 });
    const m = buildModel(w, sketch([{ id: 1, kind: "coincident", refs: [{ curve: 4, at: "end" }, { curve: 5, at: "start" }] }]), [arc, poly, a, b]);
    assert.equal(solveModel(w, m).status, "converged");
    const out = writeBack(w, m, byId([arc, poly, a, b]));
    assert.deepEqual(out.map((c) => c.id).filter((id) => id === 2 || id === 3), [], "untouched arc and polygon are not rewritten");
    assert.ok(out.some((c) => c.id === 4 || c.id === 5), "the line pair the coincident moved at build time is written");
    const after = [arc, poly, a, b].map((c) => ({ ...c, shape: out.find((o) => o.id === c.id)?.shape ?? c.shape }));
    rebase(w, m, after);
    assert.deepEqual(writeBack(w, m, byId(after)), [], "rebased curves are skipped");
    freeModel(w, m);
}
// a typed radius held exactly by a throwaway driving radius while the
// rest solves (the forge's typed-r path); refused, naming the dimension, where one holds it.
{
    const circ = curve(2, "circle", { cx: 0, cy: 10, r: 10 });
    const ln = curve(3, "line", { x0: -20, y0: 0, x1: 20, y1: 0 });
    const m = buildModel(w, sketch([{ id: 1, kind: "tangent", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }] }]), [circ, ln]);
    const tmp = addConstraint(w, m, { id: -1, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 12, driving: true });
    assert.equal(tmp.ok, true, JSON.stringify(tmp));
    assert.equal(solveModel(w, m).status, "converged");
    const out = new Map(writeBack(w, m, byId([circ, ln])).map((c) => [c.id, c.shape]));
    removeConstraint(w, m, -1);
    assert.ok(Math.abs(out.get(2)?.r - 12) <= 1e-9 * 12, `r lands exactly: ${JSON.stringify(out.get(2))}`);
    assert.ok(out.has(3), "the free line moves to stay tangent");
    assert.ok(!m.kernelOf.has(-1));
    freeModel(w, m);
}
{
    const circ = curve(2, "circle", { cx: 0, cy: 0, r: 10 });
    const m = buildModel(w, sketch([{ id: 4, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 10, driving: true }]), [circ]);
    const tmp = addConstraint(w, m, { id: -1, kind: "radius", refs: [{ curve: 2, at: "curve" }], value: 12, driving: true });
    assert.equal(tmp.ok, false);
    assert.deepEqual(tmp.with, [4]);
    assert.deepEqual(writeBack(w, m, byId([circ])), [], "a refused radius changes nothing");
    freeModel(w, m);
}
// a polycurve's fixed end placed (a block carried by the gizmo): what is held to it follows
// at the next drag, and the end stays where it was put.
{
    const pc = curve(2, "polycurve", { pieces: [{ kind: "line", shape: { x0: 0, y0: 0, x1: 10, y1: 0 } }], closed: false, ends: [[0, 0], [10, 0]] });
    const ln = curve(3, "line", { x0: 10, y0: 0, x1: 20, y1: 5 });
    const m = buildModel(w, sketch([{ id: 1, kind: "coincident", refs: [{ curve: 3, at: "start" }, { curve: 2, at: "end" }] }]), [pc, ln]);
    placeSpot(w, m, 2, "end", 10, 4);
    assert.equal(dragModel(w, m, [{ curve: 3, at: "end", x: 20, y: 5 }]).status, "converged");
    const out = new Map(writeBack(w, m, byId([pc, ln])).map((c) => [c.id, c.shape]));
    assert.ok(Math.hypot(out.get(3).x0 - 10, out.get(3).y0 - 4) < 1e-9, JSON.stringify(out.get(3)));
    assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:end"))), [10, 4]);
    assert.throws(() => placeSpot(w, m, 2, "curve", 0, 0));
    freeModel(w, m);
}
// a build that throws part way frees the session it made (no leaked handle)
{
    let made = 0, freed = 0;
    const leaky = new Proxy(w, { get: (t, k) => k === "cadaclysm_blacksmith_sketch_new" ? () => { made++; return t[k](); }
        : k === "cadaclysm_blacksmith_sketch_free" ? (h) => { freed++; return t[k](h); }
        : k === "cadaclysm_blacksmith_sketch_point" ? () => { throw new Error("no point"); } : t[k] });
    assert.throws(() => buildModel(leaky, sketch([]), [curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 })]), /no point/);
    assert.deepEqual([made, freed], [1, 1], "the handle is freed");
}
// the glyphs' stacking: the old linear placement, kept here as the oracle
function stackLinear(anchors) {
    const slots = [], boxes = [];
    return anchors.map((p) => {
        if (!p) return null;
        let slot = slots.find((s) => Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) < 12);
        if (!slot) { slot = { p, n: 0 }; slots.push(slot); }
        let x = slot.p[0] + 12 + 16 * slot.n;
        const y = slot.p[1] - 12;
        while (boxes.some((b) => Math.abs(b[0] - x) < 15 && Math.abs(b[1] - y) < 15)) { x += 16; slot.n++; }
        slot.n++;
        boxes.push([x, y]);
        return [x, y];
    });
}
{
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let trial = 0; trial < 20; trial++) {
        const centres = Array.from({ length: 30 }, () => [rnd() * 800, rnd() * 600]);
        const anchors = Array.from({ length: 400 }, () => rnd() < 0.05 ? null : (([x, y]) => [x + rnd() * 20 - 10, y + rnd() * 20 - 10])(centres[Math.floor(rnd() * 30)]));
        assert.deepEqual(stackMarks(anchors), stackLinear(anchors), `trial ${trial}`);
    }
    // clusters far and near, fractional and whole pixels, strongly negative ones, gaps (null),
    // and anchors off any finite pixel (NaN, Infinity): never blocked, never blocking
    for (let trial = 0; trial < 300; trial++) {
        const spread = [50, 200, 2000][trial % 3], jit = [3, 12, 30][Math.floor(trial / 3) % 3];
        const far = trial % 5 === 0 ? -1e6 : 0;
        const centres = Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => [far + rnd() * spread - spread / 2, far + rnd() * spread - spread / 2]);
        const anchors = Array.from({ length: 600 }, () => {
            const r = rnd();
            if (r < 0.03) return null;
            if (r < 0.04) return [NaN, 5];
            if (r < 0.045) return [Infinity, -Infinity];
            const [x, y] = centres[Math.floor(rnd() * centres.length)];
            const q = [x + rnd() * jit * 2 - jit, y + rnd() * jit * 2 - jit];
            return trial % 2 ? q.map(Math.round) : q;
        });
        assert.deepEqual(stackMarks(anchors), stackLinear(anchors), `cluster trial ${trial}`);
    }
    // anchors on exact pitches: the 12 px slot, the 15 px box and the 16 px step each met on the nose
    for (let trial = 0; trial < 50; trial++) {
        const [px, py] = [[12, 15], [15, 12], [16, 9], [3, 3]][trial % 4];
        const anchors = Array.from({ length: 500 }, () => [Math.floor(rnd() * 20) * px, Math.floor(rnd() * 20) * py]);
        assert.deepEqual(stackMarks(anchors), stackLinear(anchors), `pitch trial ${trial}`);
    }
    // a big sketch's marks: well under the linear scan's time
    const many = Array.from({ length: 20000 }, (_, i) => [(i % 200) * 9, Math.floor(i / 200) * 9]);
    const t = performance.now();
    stackMarks(many);
    assert.ok(performance.now() - t < 250, `stackMarks took ${performance.now() - t} ms`);
}
// a point held on a circle while it sits at the centre is refused (the kernel reads the
// degenerate geometry as over-constrained); dragged off the centre, it applies
{
    const ln = curve(2, "line", { x0: 0, y0: 0, x1: 20, y1: 0 });
    const circ = curve(3, "circle", { cx: 0, cy: 0, r: 5 });
    const cons = [{ id: 1, kind: "fix", refs: [{ curve: 3, at: "curve" }] }, { id: 2, kind: "fix", refs: [{ curve: 2, at: "end" }] },
                  { id: 3, kind: "point_on_circle", refs: [{ curve: 2, at: "start" }, { curve: 3, at: "curve" }], driving: true }];
    const m = buildModel(w, sketch(cons), [ln, circ]);
    assert.deepEqual(m.refused.map((r) => r.id), [3]);
    assert.ok(isConflictRefusal(m.refused[0].error), m.refused[0].error);
    assert.deepEqual(retryRefused(w, m, sketch(cons)), [], "still degenerate: still refused");
    assert.equal(dragModel(w, m, [{ curve: 2, at: "start", x: 3, y: 1 }]).status, "converged");
    // applied, then taken out again: refused as it was, the start back where the drag left it
    const startAt = () => Array.from(w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:start")));
    const dragged = startAt();
    assert.deepEqual(retryRefused(w, m, sketch(cons)), [3]);
    assert.ok(Math.abs(Math.hypot(...startAt()) - 5) < 1e-9, `${startAt()}`);
    const was = m.refused.length;
    revertRetried(w, m);
    assert.equal(was, 0);
    assert.deepEqual(m.refused.map((r) => r.id), [3]);
    assert.ok(isConflictRefusal(m.refused[0].error) && !m.kernelOf.has(3));
    assert.deepEqual(startAt(), dragged);
    assert.equal(solveModel(w, m).status, "converged");
    assert.deepEqual(startAt(), dragged, "the record is out of the session: a solve leaves the start alone");
    assert.deepEqual(retryRefused(w, m, sketch(cons)), [3]);
    assert.deepEqual(m.refused, []);
    const s = new Map(writeBack(w, m, byId([ln, circ])).map((c) => [c.id, c.shape])).get(2);
    assert.ok(Math.abs(Math.hypot(s.x0, s.y0) - 5) < 1e-9, JSON.stringify(s));
    freeModel(w, m);
}
// a structural conflict and a grey refusal are never applied by a retry
{
    const ln = curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 10 });
    const cons = [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }] }, { id: 2, kind: "fix", refs: [{ curve: 2, at: "end" }] },
                  { id: 3, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }] }, { id: 4, kind: "bogus", refs: [{ curve: 2, at: "end" }] }];
    const m = buildModel(w, sketch(cons), [ln]);
    assert.deepEqual(m.refused.map((r) => r.id).sort(), [3, 4]);
    assert.deepEqual(retryRefused(w, m, sketch(cons)), []);
    assert.deepEqual(m.refused.map((r) => r.id).sort(), [3, 4]);
    freeModel(w, m);
}
// a grey refusal is never tried, even where its record would now apply: only a conflict
// is judged again; and a refused id with no record left in the sketch is not tried
{
    const ln = curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 10 });
    const fix = { id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }] };
    const m = buildModel(w, sketch([]), [ln]);
    m.refused.push({ id: 1, error: "constraint 1: unknown end 'tip'" });
    assert.ok(!isConflictRefusal(m.refused[0].error));
    assert.deepEqual(retryRefused(w, m, sketch([fix])), []);
    assert.deepEqual(m.refused.map((r) => r.id), [1]);
    assert.equal(m.kernelOf.size, 0);
    m.refused[0].error = "sketch_constrain: over-constrained: conflicts with []";
    assert.deepEqual(retryRefused(w, m, sketch([])), []);
    assert.deepEqual(retryRefused(w, m, sketch([fix])), [1], "a conflict whose record stands is tried");
    freeModel(w, m);
}
// merge: the outer ends' records move to the polycurve; interior ones are left to the prune
{
    const a = curve(3, "line", { x0: 30, y0: 0.1, x1: 30, y1: 20 });
    const b = curve(4, "line", { x0: 10.1, y0: 25.3, x1: 30, y1: 20 });   // runs back to the joint
    const ends = mergedEnds([a, b], [[Math.fround(30), Math.fround(0.1)], [Math.fround(10.1), Math.fround(25.3)]]);
    assert.deepEqual(ends, [[30, 0.1], [10.1, 25.3]], "exact, not Float32");
    const recs = [
        { id: 1, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "start" }] },
        { id: 2, kind: "coincident", refs: [{ curve: 3, at: "end" }, { curve: 4, at: "end" }] },
        { id: 3, kind: "fix", refs: [{ curve: 4, at: "start" }] },
        { id: 4, kind: "vertical", refs: [{ curve: 3, at: "start" }, { curve: 3, at: "end" }] },
    ];
    const out = remapMerged(recs, [a, b], 5, ends);
    assert.deepEqual(out[0].refs, [{ curve: 2, at: "end" }, { curve: 5, at: "start" }]);
    assert.deepEqual(out[2].refs, [{ curve: 5, at: "end" }]);
    assert.deepEqual(out[1].refs, recs[1].refs, "the joint is not an end");
    assert.deepEqual(out[3].refs, [{ curve: 5, at: "start" }, { curve: 3, at: "end" }], "pruned later: 3 is gone");
    // a run end with no picked end near it is kept as given; a closed merge remaps nothing
    assert.deepEqual(mergedEnds([a, b], [[0, 0], ends[1]]), [[0, 0], [10.1, 25.3]]);
    assert.deepEqual(remapMerged(recs, [a, b], 5, null), recs);
    // only refs exactly at an end move: the Float32 run's end is not the picked end
    assert.deepEqual(remapMerged(recs, [a, b], 5, [[Math.fround(30), Math.fround(0.1)], ends[1]])[0].refs, recs[0].refs);
}
// explode: the polycurve's ends to the pieces' ends at those points, whichever way a piece runs
{
    const pc = curve(3, "polycurve", { pieces: [{ kind: "line", shape: { x0: 0, y0: 20, x1: 15, y1: 20 } }, { kind: "line", shape: { x0: 30, y0: 30, x1: 15, y1: 20 } }],
                                       closed: false, ends: [[0, 20], [30, 30]] });
    const pieces = pc.shape.pieces.map((p, k) => ({ id: 5 + k, kind: p.kind, shape: p.shape }));
    const out = remapExploded([{ id: 1, kind: "coincident", refs: [{ curve: 4, at: "start" }, { curve: 3, at: "end" }] },
                               { id: 2, kind: "fix", refs: [{ curve: 3, at: "start" }] }], pc, pieces);
    assert.deepEqual(out.map((k) => k.refs), [[{ curve: 4, at: "start" }, { curve: 6, at: "start" }], [{ curve: 5, at: "start" }]]);
}
// explode, ties: where pieces meet at the polycurve's start the first piece takes it, where
// they meet at its end the last piece does, and one piece end is never given to both
{
    const line = (x0, y0, x1, y1) => ({ kind: "line", shape: { x0, y0, x1, y1 } });
    const explodeEnds = (pcs, ends) => {
        const pc = curve(3, "polycurve", { pieces: pcs, closed: false, ends });
        const pieces = pcs.map((p, k) => ({ id: 5 + k, kind: p.kind, shape: p.shape }));
        return remapExploded([{ id: 1, kind: "fix", refs: [{ curve: 3, at: "start" }] }, { id: 2, kind: "fix", refs: [{ curve: 3, at: "end" }] }], pc, pieces)
            .map((k) => k.refs[0]);
    };
    // back through its start: pieces 7 and 8 meet there too
    assert.deepEqual(explodeEnds([line(10, 0, 20, 0), line(20, 0, 20, 10), line(20, 10, 10, 0), line(10, 0, 0, 0)], [[10, 0], [0, 0]]),
                     [{ curve: 5, at: "start" }, { curve: 8, at: "end" }]);
    // back to its first joint: the end is piece 7's, not piece 5's end there
    assert.deepEqual(explodeEnds([line(0, 0, 10, 0), line(10, 0, 20, 0), line(20, 0, 10, 0)], [[0, 0], [10, 0]]),
                     [{ curve: 5, at: "start" }, { curve: 7, at: "end" }]);
    // both ends at one place (an open run back to its start): two different piece ends
    assert.deepEqual(explodeEnds([line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 0)], [[0, 0], [0, 0]]),
                     [{ curve: 5, at: "start" }, { curve: 7, at: "end" }]);
}
// far out (1e6): the Float32 run's ends are ~0.03 off, inside 1e-6 of |p|, and the exact ends win
{
    const a = curve(3, "line", { x0: 1e6 + 0.1, y0: 2e6 + 0.3, x1: 1e6 + 20, y1: 2e6 });
    const b = curve(4, "line", { x0: 1e6 + 20, y0: 2e6, x1: 1e6 + 40.7, y1: 2e6 + 5.9 });
    const f = (x, y) => [Math.fround(x), Math.fround(y)];
    const ends = mergedEnds([a, b], [f(1e6 + 0.1, 2e6 + 0.3), f(1e6 + 40.7, 2e6 + 5.9)]);
    assert.deepEqual(ends, [[1e6 + 0.1, 2e6 + 0.3], [1e6 + 40.7, 2e6 + 5.9]]);
    const pc = curve(5, "polycurve", { pieces: [a, b].map((c) => ({ kind: c.kind, shape: c.shape })), closed: false, ends });
    const pieces = [a, b].map((c, k) => ({ id: 6 + k, kind: c.kind, shape: c.shape }));
    assert.deepEqual(remapExploded([{ id: 1, kind: "fix", refs: [{ curve: 5, at: "end" }] }], pc, pieces)[0].refs, [{ curve: 7, at: "end" }]);
}
// a centre placed on a line's end: coincident (a circle's, a polygon's, an ellipse's)
{
    const ln = curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 });
    for (const [kind, shape] of [["circle", { cx: 10, cy: 0, r: 4 }], ["polygon", { cx: 10, cy: 0, r: 4, sides: 6, angle: 0 }], ["ellipse", { cx: 10, cy: 0, rx: 4, ry: 2 }]]) {
        const c = curve(3, kind, shape);
        const got = inferForCurve(c, [{ at: "centre", target: { curve: 2, at: "end" } }], byId([ln, c]), 1);
        assert.deepEqual(got.map((k) => [k.kind, k.refs]), [["coincident", [{ curve: 3, at: "centre" }, { curve: 2, at: "end" }]]], kind);
    }
}
// a stored record whose add collapses a curve is not applied (grey, never retried as a
// conflict); the session is as it was before it: the line still 30 long, nothing written
{
    const ln = { ...curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 0 }), name: "Line 1" };
    const fix = { id: 1, kind: "fix", refs: [{ curve: 2, at: "start" }], driving: true };
    const tiny = { id: 3, kind: "length", refs: [{ curve: 2, at: "curve" }], value: 1e-9, driving: true };
    const m = buildModel(w, sketch([fix, tiny]), [ln]);
    assert.deepEqual(m.refused.map((r) => [r.id, r.collapse, r.curve, isConflictRefusal(r)]), [[3, true, 2, false]]);
    assert.equal(m.refused[0].error, "constraint 3: it would shrink Line 1 to a point");
    assert.ok(m.kernelOf.has(1) && !m.kernelOf.has(3));
    assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:end"))), [30, 0]);
    assert.equal(solveModel(w, m).status, "converged");
    assert.deepEqual(writeBack(w, m, byId([ln])), [], "the line stays 30 long");
    assert.deepEqual(retryRefused(w, m, sketch([fix, tiny])), [], "not judged again");
    freeModel(w, m);
    // two records that collapse a line together: the second is refused, the first kept
    const h = { id: 1, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }], driving: true };
    const v = { id: 2, kind: "vertical", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }], driving: true };
    const slant = { ...curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 1 }), name: "Line 1" };
    const m2 = buildModel(w, sketch([h, v]), [slant]);
    assert.deepEqual(m2.refused.map((r) => [r.id, r.error]), [[2, "constraint 2: it would shrink Line 1 to a point"]]);
    assert.equal(solveModel(w, m2).status, "converged");
    const [moved] = writeBack(w, m2, byId([slant]));
    assert.ok(moved && Math.abs(moved.shape.y1 - moved.shape.y0) < 1e-9 && Math.abs(moved.shape.x1 - moved.shape.x0) > 29, JSON.stringify(moved));
    freeModel(w, m2);
    // an unnamed curve is named by what it is, never by its id
    const m3 = buildModel(w, sketch([fix, tiny]), [curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 0 })]);
    assert.equal(m3.refused[0].error, "constraint 3: it would shrink a line to a point");
    freeModel(w, m3);
    // the previous session's collapse refusals, passed in: left out, tried last, refused the
    // same; one that no longer collapses (a stale hint) is built in the plain order
    const m4 = buildModel(w, sketch([fix, tiny]), [ln], { collapsed: new Set([3]) });
    assert.deepEqual(m4.refused.map((r) => [r.id, r.collapse]), [[3, true]]);
    assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_point(m4.h, m4.entity.get("2:end"))), [30, 0]);
    freeModel(w, m4);
    const thirty = { ...tiny, value: 30 };
    const m5 = buildModel(w, sketch([fix, thirty]), [ln], { collapsed: new Set([3]) });
    assert.deepEqual([m5.refused, m5.kernelOf.has(3)], [[], true]);
    freeModel(w, m5);
    // the hint spares the search: a hinted build makes one session; unhinted, the build that
    // ends collapsed makes three (the build, the search for the record, the build again)
    const sessions = (opt) => {
        let made = 0;
        const counted = new Proxy(w, { get: (t, k) => k === "cadaclysm_blacksmith_sketch_new" ? (...a) => { made++; return t[k](...a); } : t[k] });
        freeModel(w, buildModel(counted, sketch([fix, tiny]), [ln], opt));
        return made;
    };
    assert.deepEqual([sessions({ collapsed: new Set([3]) }), sessions()], [1, 3]);
    // a conflict-red refusal is still one (the object form and the text form agree)
    assert.equal(isConflictRefusal({ error: "sketch_constrain: over-constrained: conflicts with [2]" }), true);
    assert.equal(isConflictRefusal({ error: "over-constrained", collapse: true }), false);
}
// a pattern's holds (ROTATED, TRANSLATED) as stored records: the session's new entities
// written as page curves, its new constraints mapped to spots, and a fresh model built
// from those alone solves with every copy where the pattern put it
{
    const ent = (h) => Array.from(w.cadaclysm_blacksmith_sketch_entities(h));
    const cons = (h) => Array.from(w.cadaclysm_blacksmith_sketch_constraints(h));
    const pt = (h, id) => Array.from(w.cadaclysm_blacksmith_sketch_point(h, id));
    // The records and page curves a pattern call `call(m)` made on model `m` (freed).
    const capture = (cs, call) => {
        const m = buildModel(w, sketch([]), cs);
        const e0 = new Set(ent(m.h)), k0 = new Set(cons(m.h));
        const out = Array.from(call(m));
        const [k, n, s] = out;
        const copies = out.slice(4, 4 + k * n), steps = out.slice(4 + k * n, 4 + k * n + s);
        const owner = new Map(m.owner), added = [], records = [];
        const claim = (curveId, at, kid) => {
            if (owner.has(kid)) records.push({ id: records.length + 1, kind: "coincident", refs: [{ curve: curveId, at }, owner.get(kid)], driving: true });
            else owner.set(kid, { curve: curveId, at });
        };
        const lineOf = (id, e, extra) => {
            const [a, b] = Array.from(w.cadaclysm_blacksmith_sketch_ends(m.h, e));
            const [x0, y0] = pt(m.h, a), [x1, y1] = pt(m.h, b);
            added.push({ ...curve(id, "line", { x0, y0, x1, y1 }), ...extra });
            claim(id, "curve", e); claim(id, "start", a); claim(id, "end", b);
        };
        copies.forEach((e, i) => {
            const id = 10 + i;
            if (w.cadaclysm_blacksmith_sketch_kind(m.h, e) === 1) { lineOf(id, e); return; }
            const c = w.cadaclysm_blacksmith_sketch_centre(m.h, e);
            const [cx, cy] = pt(m.h, c);
            added.push(curve(id, "circle", { cx, cy, r: w.cadaclysm_blacksmith_sketch_radius(m.h, e) }));
            claim(id, "curve", e); claim(id, "centre", c);
        });
        steps.forEach((e, i) => lineOf(20 + i, e, { construction: true }));
        for (const e of ent(m.h)) if (!e0.has(e)) assert.ok(owner.has(e), `entity ${e} has a page curve`);
        for (const c of cons(m.h)) {
            if (k0.has(c)) continue;
            const kind = KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(m.h, c)];
            const refs = Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(m.h, c)).map((r) => owner.get(r));
            const rec = { id: records.length + 1, kind, refs, driving: w.cadaclysm_blacksmith_sketch_constraint_driving(m.h, c) };
            if (DIMENSIONS.has(kind)) rec.value = w.cadaclysm_blacksmith_sketch_constraint_value(m.h, c);
            records.push(rec);
        }
        freeModel(w, m);
        return { curves: [...cs, ...added], records };
    };
    const rebuilt = ({ curves, records }) => {
        const m = buildModel(w, sketch(records), curves);
        assert.deepEqual([m.stale, m.refused], [[], []], "every pattern record replays");
        w.cadaclysm_blacksmith_sketch_solve(m.h);
        return m;
    };
    // circular: a circle r 3 at (10, 0) turned 3 times about the centre of a circle at the origin
    const circ = capture([curve(2, "circle", { cx: 10, cy: 0, r: 3 }), curve(3, "circle", { cx: 0, cy: 0, r: 1 })],
        (m) => w.cadaclysm_blacksmith_sketch_pattern_circular(m.h, Uint32Array.of(m.entity.get("2:curve")), m.entity.get("3:centre"), 3, 2 * Math.PI / 3));
    assert.ok(circ.records.some((k) => k.kind === "rotated"), JSON.stringify(circ.records));
    assert.ok(circ.records.some((k) => k.kind === "angle" && Math.abs(k.value - 2 * Math.PI / 3) < 1e-12));
    {
        const m = rebuilt(circ);
        const r0 = w.cadaclysm_blacksmith_sketch_radius(m.h, m.entity.get("2:curve"));
        [10, 11].forEach((id, i) => {
            const [x, y] = pt(m.h, m.entity.get(`${id}:centre`)), t = 2 * Math.PI * (i + 1) / 3;
            assert.ok(Math.abs(x - 10 * Math.cos(t)) < 1e-9 && Math.abs(y - 10 * Math.sin(t)) < 1e-9, `copy ${id} at ${x}, ${y}`);
            assert.ok(Math.abs(w.cadaclysm_blacksmith_sketch_radius(m.h, m.entity.get(`${id}:curve`)) - r0) < 1e-9);
        });
        freeModel(w, m);
    }
    // rectangular: a line copied 3 along x by 5 and 2 along y by 4
    const rect = capture([curve(2, "line", { x0: 0, y0: 0, x1: 2, y1: 1 })],
        (m) => w.cadaclysm_blacksmith_sketch_pattern_rectangular(m.h, Uint32Array.of(m.entity.get("2:curve")), 5, 0, 3, 0, 4, 2));
    assert.ok(rect.records.some((k) => k.kind === "translated"), JSON.stringify(rect.records));
    {
        const m = rebuilt(rect);
        const grid = [[5, 0], [10, 0], [0, 4], [5, 4], [10, 4]];
        grid.forEach(([dx, dy], i) => {
            const id = 10 + i;
            assert.deepEqual([...pt(m.h, m.entity.get(`${id}:start`)), ...pt(m.h, m.entity.get(`${id}:end`))].map((v, j) => Math.abs(v - [dx, dy, 2 + dx, 1 + dy][j]) < 1e-9), [true, true, true, true], `copy ${id}`);
        });
        freeModel(w, m);
    }
}

// dimensionValue: an angle (radians, as typed through the angle field or evaluated) taken
// in (-pi, pi], one already there bit for bit; any other kind as it is (the kernel decides on
// a sign).
{
    const nearly = (a, b) => Math.abs(a - b) <= 1e-15 * Math.max(1, Math.abs(b));
    assert.strictEqual(dimensionValue("angle", Math.PI / 6), Math.PI / 6);
    assert.ok(nearly(dimensionValue("angle", 190 * Math.PI / 180), -170 * Math.PI / 180));
    assert.ok(nearly(dimensionValue("angle", -Math.PI), Math.PI));
    assert.equal(dimensionValue("length", -3), -3);
    assert.equal(dimensionValue("diameter", 22), 22);
}

// ---- one mapping: the session and the node ----

// curveEntities per kind: the spots cover spotsOf exactly, every entity is keyed by its first
// spot (or `ring`), and the internal constraints are the curve's own.
{
    const one = (c) => {
        const d = curveEntities(w, c);
        assert.deepEqual(Object.keys(d.spots).sort(), spotsOf(c).slice().sort(), `${c.kind}: its spots`);
        const ids = d.entities.map((e) => e.id);
        assert.equal(new Set(ids).size, ids.length, `${c.kind}: ids once each`);
        for (const e of d.entities) {
            const at = e.id.slice(String(c.id).length + 1);
            if (at === "ring") continue;
            const first = spotsOf(c).find((s) => d.spots[s] === e.id);
            assert.equal(at, first, `${c.kind}: ${e.id} is named by its first spot`);
        }
        for (const id of Object.values(d.spots)) assert.ok(ids.includes(id), `${c.kind}: spot ${id} is an entity`);
        for (const k of d.internal) for (const r of k.refs) assert.ok(ids.includes(r), `${c.kind}: ${k.kind} binds ${r}`);
        return d;
    };
    const kinds = (d) => d.internal.map((k) => [k.kind, k.refs]);
    let d = one(curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 1 }));
    assert.deepEqual(d.entities, [{ id: "2:start", point: [0, 0] }, { id: "2:end", point: [10, 1] }, { id: "2:curve", line: ["2:start", "2:end"] }]);
    assert.deepEqual(kinds(d), []);
    assert.equal(d.reversed, undefined);
    d = one(curve(3, "arc", { x0: 10, y0: 0, xm: 13, ym: 3, x1: 10, y1: 6 }));
    assert.equal(d.reversed, false);
    assert.deepEqual(d.entities.at(-1), { id: "3:curve", arc: ["3:centre", "3:start", "3:end"] });
    d = one(curve(3, "arc", { x0: 0, y0: 6, xm: 3, ym: 3, x1: 0, y1: 0 }));
    assert.equal(d.reversed, true);
    assert.deepEqual(d.entities.at(-1), { id: "3:curve", arc: ["3:centre", "3:end", "3:start"] });
    assert.equal(d.entities[0].id, "3:centre");
    assert.ok(d.entities[0].point[0] === 0 && d.entities[0].point[1] === 3, JSON.stringify(d.entities[0]));
    d = one(curve(4, "circle", { cx: 20, cy: 20, r: 4 }));
    assert.deepEqual(d.entities, [{ id: "4:centre", point: [20, 20] }, { id: "4:curve", circle: ["4:centre", 4] }]);
    assert.deepEqual(kinds(d), []);
    d = one(curve(5, "rect", { x0: 30, y0: 0, x1: 40, y1: 8 }));
    assert.deepEqual(d.entities.slice(0, 4).map((e) => e.point), [[30, 0], [40, 0], [40, 8], [30, 8]]);
    assert.deepEqual(kinds(d), [["horizontal", ["5:corner:0", "5:corner:1"]], ["vertical", ["5:corner:1", "5:corner:2"]],
        ["horizontal", ["5:corner:2", "5:corner:3"]], ["vertical", ["5:corner:3", "5:corner:0"]]]);
    d = one(curve(6, "polyline", { points: [[0, 0], [5, 4], [10, 0]], closed: false }));
    assert.equal(d.spots.start, "6:vertex:0");
    assert.equal(d.spots.end, "6:vertex:2");
    assert.deepEqual(kinds(d), []);
    d = one(curve(6, "polyline", { points: [[0, 0], [5, 4], [10, 0]], closed: true }));
    assert.equal(d.entities.filter((e) => e.line).length, 3);
    d = one(curve(7, "polygon", { cx: 0, cy: 0, r: 5, sides: 6, angle: 15 * Math.PI / 180 }));
    assert.deepEqual(d.entities[1], { id: "7:ring", circle: ["7:centre", 5], construction: true });
    assert.deepEqual(kinds(d), [
        ...[0, 1, 2, 3, 4, 5].map((i) => ["point_on_circle", [`7:vertex:${i}`, "7:ring"]]),
        ...[1, 2, 3, 4, 5].map((k) => ["equal_length", ["7:side:0", `7:side:${k}`]]),
    ]);
    d = one(curve(8, "ellipse", { cx: 50, cy: 50, rx: 6, ry: 3 }));
    assert.deepEqual(d.entities, [{ id: "8:centre", point: [50, 50] }]);
    d = one(curve(9, "nurbs", { points: [[0, 50], [5, 55], [10, 50], [15, 55]], weights: null, degree: 3, closed: false }));
    assert.deepEqual(d.entities.at(-1), { id: "9:curve", nurbs: ["9:vertex:0", "9:vertex:1", "9:vertex:2", "9:vertex:3"], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1] });
    d = one(curve(9, "nurbs", { points: [[0, 50], [5, 55], [10, 50]], weights: [1, 0.5, 1], degree: 3, closed: false }));
    assert.deepEqual(d.entities.at(-1), { id: "9:curve", nurbs: ["9:vertex:0", "9:vertex:1", "9:vertex:2"], degree: 2, knots: [0, 0, 0, 1, 1, 1], weights: [1, 0.5, 1] });
    d = one(curve(9, "nurbs", { points: [[0, 50], [5, 55], [10, 50], [5, 45]], weights: null, degree: 3, closed: true }));
    assert.deepEqual(d.entities.map((e) => e.id), ["9:vertex:0", "9:vertex:1", "9:vertex:2", "9:vertex:3"]);
    assert.deepEqual(kinds(d), []);
    d = one(curve(10, "polycurve", { ends: [[60, 30], [70, 32]], closed: false }));
    assert.deepEqual(kinds(d), [["fix", ["10:start"]], ["fix", ["10:end"]]]);
    // refused shapes, in addCurve's words
    assert.throws(() => curveEntities(w, curve(3, "arc", { x0: 0, y0: 0, xm: 1, ym: 0, x1: 2, y1: 0 })), (e) => e === "arc 3: its three points are in a line");
    assert.throws(() => curveEntities(w, curve(6, "polyline", { points: [[0, 0]], closed: false })), (e) => e === "polyline 6: fewer than two points");
    // a record: its refs through the spot ids, its value only on a dimension (an expression as
    // its text), `sense` off auto, `end` on tangent_at_end; stale and unknown as constraintArgs was
    const spotId = (c, at) => (c === 2 ? `2:${at}` : undefined);
    const ref = (at) => ({ curve: 2, at });
    assert.deepEqual(recordConstraint({ id: 1, kind: "distance", refs: [ref("start"), ref("end")], value: 4, expr: "=a" }, spotId), { kind: "distance", refs: ["2:start", "2:end"], driving: true, value: "=a" });
    assert.deepEqual(recordConstraint({ id: 1, kind: "horizontal", refs: [ref("start"), ref("end")], driving: true }, spotId), { kind: "horizontal", refs: ["2:start", "2:end"], driving: true });
    assert.deepEqual(recordConstraint({ id: 1, kind: "angle", refs: [ref("curve"), ref("curve")], value: 0.5, driving: false, sense: "negative" }, spotId), { kind: "angle", refs: ["2:curve", "2:curve"], driving: false, value: 0.5, sense: "negative" });
    assert.deepEqual(recordConstraint({ id: 1, kind: "tangent_at_end", refs: [ref("curve"), ref("curve")] }, spotId).end, "start");
    assert.equal(recordConstraint({ id: 7, kind: "fix", refs: [{ curve: 3, at: "start" }] }, spotId).stale, true);
    assert.match(recordConstraint({ id: 7, kind: "nope", refs: [] }, spotId).error, /unknown constraint kind nope/);
}

// The session is as it was: every sketch of the constraints fixture and of the pattern example,
// built, holds the geometry, the constraints, the applied records and the refusals
// `fixtures/sessions-before.json` recorded before the mapping was shared (`SESSIONS_RECORD=1`
// writes it again). Entities are keyed by owner spot, an inner one (a polygon's ring) by its
// curve and its place among the curve's ids: never by kernel id.
{
    const files = ["test/fixtures/forge-constraints.json", "examples/pattern-mirror.json"];
    const CURVE_KINDS = new Set(["line", "arc", "circle", "rect", "polyline", "polygon", "ellipse", "nurbs", "polycurve"]);
    const sessions = {};
    const record = (name, s, curves) => {
            const m = buildModel(w, s, curves);
            const key = (kid) => {
                const o = m.owner.get(kid);
                if (o) return `${o.curve}:${o.at}`;
                const c = m.curveOf.get(kid);
                return c === undefined ? `?${kid}` : `${c}:#${m.parts.get(c).ids.indexOf(kid)}`;
            };
            const geometry = Object.fromEntries([...geometryOf(w, m)].map(([kid, v]) => [key(kid), v]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
            const constraints = Array.from(w.cadaclysm_blacksmith_sketch_constraints(m.h)).map((kid) => [
                KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(m.h, kid)],
                Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(m.h, kid)).map(key),
                w.cadaclysm_blacksmith_sketch_constraint_value(m.h, kid),
                w.cadaclysm_blacksmith_sketch_constraint_driving(m.h, kid),
            ]);
            sessions[name] = { geometry, constraints, kernelOf: [...m.kernelOf.keys()], refused: m.refused, stale: m.stale };
            freeModel(w, m);
    };
    for (const file of files) {
        const doc = openDocument(w, readFileSync(join(here, "..", file), "utf8"));
        const items = pageItems(new Model(w, doc));
        for (const s of items.filter((it) => it.kind === "sketch")) {
            const curves = items.filter((it) => it.of === undefined && it.plane === s.id && CURVE_KINDS.has(it.kind));
            if (curves.length) record(`${file} ${s.id}`, s, curves);
        }
        w.cadaclysm_blacksmith_document_free(doc);
    }
    // Every curve kind in one sketch, both ways round for an arc, open and closed for a
    // polyline and a spline, a weighted spline, with records on several of them: one red (a
    // length against a distance on the same line) and one stale (a gone spot).
    {
        const cs = [
            curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 1 }),
            curve(3, "arc", { x0: 10, y0: 0, xm: 13, ym: 3, x1: 10, y1: 6 }),
            curve(4, "arc", { x0: 0, y0: 26, xm: 3, ym: 23, x1: 0, y1: 20 }),
            curve(5, "circle", { cx: 20, cy: 20, r: 4 }),
            curve(6, "rect", { x0: 30, y0: 0, x1: 40, y1: 8 }),
            curve(7, "polygon", { cx: 0, cy: 40, r: 5, sides: 6, angle: 15 * Math.PI / 180 }),
            curve(8, "polyline", { points: [[50, 0], [55, 4], [60, 0]], closed: false }),
            curve(9, "polyline", { points: [[50, 10], [56, 10], [53, 15]], closed: true }),
            curve(10, "nurbs", { points: [[0, 50], [5, 55], [10, 50], [15, 55]], weights: null, degree: 3, closed: false }),
            curve(11, "nurbs", { points: [[20, 50], [25, 56], [30, 50]], weights: [1, 0.5, 1], degree: 2, closed: false }),
            curve(12, "nurbs", { points: [[40, 50], [45, 55], [50, 50], [45, 45]], weights: null, degree: 3, closed: true }),
            curve(13, "ellipse", { cx: 50, cy: 30, rx: 6, ry: 3 }),
            curve(14, "polycurve", { ends: [[60, 30], [70, 32]], closed: false }),
        ];
        const R = (id, kind, refs, value, more = {}) => ({ id, kind, refs: refs.map(([c, at]) => ({ curve: c, at })), ...(value === undefined ? {} : { value }), driving: true, ...more });
        const s = sketch([
            R(1, "fix", [[2, "start"]]),
            R(2, "distance", [[2, "start"], [2, "end"]], 10),
            R(3, "radius", [[5, "curve"]], 4.5),
            R(4, "angle", [[2, "curve"], [6, "side:0"]], Math.PI / 30),
            R(5, "coincident", [[2, "end"], [3, "start"]]),
            R(6, "fix", [[2, "end"]]),
            R(7, "horizontal", [[8, "vertex:0"], [8, "vertex:2"]]),
            R(8, "point_on_circle", [[13, "centre"], [5, "curve"]]),
            R(9, "length", [[9, "side:0"]], 6.5),
            R(10, "equal_radius", [[5, "curve"], [4, "curve"]]),
            R(11, "fix", [[2, "vertex:7"]]),
            R(12, "tangent_at_end", [[10, "curve"], [8, "side:0"]], undefined, { end: "end" }),
            R(13, "length", [[2, "curve"]], 30),
        ]);
        record("every kind", s, cs);
    }
    const path = join(here, "fixtures", "sessions-before.json");
    if (process.env.SESSIONS_RECORD === "1") writeFileSync(path, JSON.stringify(sessions, null, 1) + "\n");
    const before = JSON.parse(readFileSync(path, "utf8"));
    const now = JSON.parse(JSON.stringify(sessions));   // as the file holds them (a valueless kind's NaN is null)
    assert.ok(Object.keys(before).length >= 2, "sessions recorded");
    assert.deepEqual(Object.keys(now), Object.keys(before));
    for (const [name, s] of Object.entries(before)) assert.deepEqual(now[name], s, `the session of ${name}`);
}

// ---- the node's lists ----

// `lists` loaded by the kernel's sketch JSON reader (`"=` values replaced by `values`, as the
// readback evaluates them) beside built session `m`: the same constraints in the same order
// (kind, refs through the lists' ids, value -- an angle within 4 ulps), and every point where
// the session has it, bit for bit. The loaded handle is freed.
function sameAsKernel(m, lists, values = {}, what = "") {
    const constraints = lists.constraints.map((k) => (typeof k.value === "string" ? { ...k, value: values[k.value] } : k));
    const h = w.cadaclysm_blacksmith_sketch_from_json(JSON.stringify({ entities: lists.entities, constraints }));
    try {
        const loaded = Array.from(w.cadaclysm_blacksmith_sketch_entities(h));
        assert.equal(loaded.length, lists.entities.length, `${what}: every entity loads`);
        const idOf = new Map(loaded.map((kid, i) => [kid, lists.entities[i].id]));
        const mine = [...m.internal, ...lists.from.slice(m.internal.length).map((f) => m.kernelOf.get(f.record))];
        const theirs = Array.from(w.cadaclysm_blacksmith_sketch_constraints(h));
        assert.equal(theirs.length, mine.length, `${what}: constraint count`);
        const ulps = (a, b) => Math.abs(a - b) / (Number.EPSILON * Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE));
        theirs.forEach((kid, i) => {
            const kind = KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(h, kid)];
            assert.equal(kind, KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(m.h, mine[i])], `${what}: constraint ${i}'s kind`);
            assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(h, kid)).map((r) => idOf.get(r)),
                Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(m.h, mine[i])).map((r) => m.entityId.get(r)), `${what}: ${kind}'s refs`);
            if (DIMENSIONS.has(kind)) {
                const a = w.cadaclysm_blacksmith_sketch_constraint_value(h, kid), b = w.cadaclysm_blacksmith_sketch_constraint_value(m.h, mine[i]);
                if (kind === "angle") assert.ok(ulps(a, b) <= 4, `${what}: angle ${a} for ${b}`);
                else assert.equal(a, b, `${what}: ${kind}'s value`);
            }
            assert.equal(w.cadaclysm_blacksmith_sketch_constraint_driving(h, kid), w.cadaclysm_blacksmith_sketch_constraint_driving(m.h, mine[i]), `${what}: ${kind}'s driving`);
        });
        lists.entities.forEach((e, i) => {
            if (!e.point) return;
            const kid = [...m.entityId].find(([, id]) => id === e.id)[0];
            assert.deepEqual(Array.from(w.cadaclysm_blacksmith_sketch_point(h, loaded[i])), Array.from(w.cadaclysm_blacksmith_sketch_point(m.h, kid)), `${what}: ${e.id}`);
        });
    } finally {
        w.cadaclysm_blacksmith_sketch_free(h);
    }
}

// Every constraint kind, one record each on a small set of curves: the session applies it and
// the kernel's reader makes the same sketch of the lists.
{
    const cs = [
        curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 }),
        curve(3, "line", { x0: 0, y0: 5, x1: 10, y1: 6 }),
        curve(4, "circle", { cx: 20, cy: 0, r: 3 }),
        curve(5, "circle", { cx: 30, cy: 0, r: 2 }),
        curve(6, "arc", { x0: 40, y0: 0, xm: 43, ym: 3, x1: 40, y1: 6 }),
        curve(7, "nurbs", { points: [[50, 0], [55, 5], [60, 0], [65, 5]], weights: null, degree: 3, closed: false }),
        curve(8, "polyline", { points: [[70, 0], [75, 3], [80, 0]], closed: false }),
        curve(9, "line", { x0: 65, y0: 5, x1: 75, y1: 10 }),
    ];
    const at = (s) => { const [c, ...rest] = s.split(":"); return { curve: Number(c), at: rest.join(":") }; };
    const rows = {
        coincident: [["2:end", "3:end"]], point_on_line: [["8:vertex:1", "2:curve"]], point_on_circle: [["8:vertex:1", "4:curve"]],
        horizontal: [["3:start", "3:end"]], vertical: [["2:start", "3:start"]], parallel: [["2:curve", "3:curve"]],
        perpendicular: [["2:curve", "3:curve"]], collinear: [["2:curve", "3:curve"]], tangent: [["2:curve", "4:curve"]],
        tangent_at_end: [["7:curve", "9:curve"], undefined, { end: "end" }], concentric: [["4:curve", "5:curve"]],
        equal_length: [["2:curve", "3:curve"]], equal_radius: [["4:curve", "5:curve"]], midpoint: [["8:vertex:1", "2:curve"]],
        symmetric: [["3:start", "3:end", "2:curve"]], fix: [["2:start"]], distance: [["2:start", "2:end"], 10],
        point_line_distance: [["8:vertex:1", "2:curve"], 3, { sense: "positive" }], line_distance: [["2:curve", "3:curve"], 5],
        circle_line_distance: [["4:curve", "2:curve"], 1], circle_distance: [["4:curve", "5:curve"], 5],
        horizontal_distance: [["2:start", "2:end"], 10], vertical_distance: [["2:start", "3:start"], 5], length: [["2:curve"], 10],
        angle: [["2:curve", "3:curve"], Math.PI / 30], radius: [["4:curve"], 3], diameter: [["4:curve"], 6],
        smooth: [["7:curve", "9:curve"], undefined, undefined, [["coincident", ["7:end", "9:start"]]]], translated: [["8:vertex:0", "8:vertex:2", "2:start", "2:end"]],
        rotated: [["2:end", "3:start", "2:start", "2:end", "3:start"]],
    };
    assert.deepEqual(Object.keys(rows).sort(), KINDS.slice().sort(), "a row for every kind");
    for (const kind of KINDS) {
        // a kind that needs another first (smooth: two curves joined at an end) has it as record 1
        const [refs, value, more, first = []] = rows[kind];
        const before = first.map(([kind, refs], i) => ({ id: i + 1, kind, refs: refs.map(at), driving: true }));
        const k = { id: before.length + 1, kind, refs: refs.map(at), driving: true, ...(value === undefined ? {} : { value }), ...(more ?? {}) };
        const records = [...before, k];
        const m = buildModel(w, sketch(records), cs);
        try {
            assert.deepEqual([m.refused, m.stale, records.every((r) => m.kernelOf.has(r.id))], [[], [], true], `${kind}: applied`);
            const lists = sketchLists(m, cs, records);
            assert.deepEqual(lists.from.slice(-records.length), records.map((r) => ({ record: r.id })), kind);
            sameAsKernel(m, lists, {}, kind);
        } finally {
            freeModel(w, m);
        }
    }
    // how a record is written: an angle in radians, as the record holds it, `driving: false`, `sense` off auto, `end`
    const m = buildModel(w, sketch([]), cs);
    const one = (k) => { m.applied.push(k.id); m.kernelOf.set(k.id, -1); const l = sketchLists(m, cs, [k]).constraints.at(-1); m.kernelOf.delete(k.id); m.applied.pop(); return l; };
    const ang = one({ id: 1, kind: "angle", refs: [at("2:curve"), at("3:curve")], value: Math.PI / 6, driving: true });
    assert.strictEqual(ang.value, Math.PI / 6);
    assert.deepEqual(one({ id: 1, kind: "distance", refs: [at("2:start"), at("2:end")], value: 4, driving: false }), { kind: "distance", a: "2:start", b: "2:end", value: 4, driving: false });
    assert.deepEqual(one({ id: 1, kind: "distance", refs: [at("2:start"), at("2:end")], value: 4, expr: "=a + 1", driving: true }), { kind: "distance", a: "2:start", b: "2:end", value: "=a + 1" });
    assert.deepEqual(one({ id: 1, kind: "tangent", refs: [at("2:curve"), at("4:curve")], sense: "auto", driving: true }), { kind: "tangent", a: "2:curve", b: "4:curve" });
    assert.deepEqual(one({ id: 1, kind: "tangent", refs: [at("2:curve"), at("4:curve")], sense: "negative", driving: true }), { kind: "tangent", a: "2:curve", b: "4:curve", sense: "negative" });
    assert.deepEqual(one({ id: 1, kind: "tangent_at_end", refs: [at("7:curve"), at("9:curve")], driving: true }), { kind: "tangent_at_end", curve: "7:curve", other: "9:curve", end: "start" });
    freeModel(w, m);
}

// What is left out: a red record (a length against a distance on the same line), a stale one
// (a gone spot) and a collapsed one (a second line shrunk to a point) are not in the
// constraints; `from` names the rest.
{
    const cs = [curve(2, "line", { x0: 0, y0: 0, x1: 30, y1: 0 }), { ...curve(3, "line", { x0: 0, y0: 5, x1: 30, y1: 5 }), name: "Line 2" }];
    const R = (id, kind, refs, value) => ({ id, kind, refs: refs.map(([c, at]) => ({ curve: c, at })), ...(value === undefined ? {} : { value }), driving: true });
    const records = [R(1, "fix", [[2, "start"]]), R(2, "distance", [[2, "start"], [2, "end"]], 30), R(3, "length", [[2, "curve"]], 12),
        R(4, "fix", [[5, "start"]]), R(5, "horizontal", [[2, "start"], [2, "end"]]), R(6, "length", [[3, "curve"]], 1e-9)];
    const m = buildModel(w, sketch(records), cs);
    try {
        assert.deepEqual(m.refused.map((r) => [r.id, !!r.collapse]), [[3, false], [6, true]]);
        assert.deepEqual(m.stale, [4]);
        const lists = sketchLists(m, cs, records);
        assert.deepEqual(lists.from, [{ record: 1 }, { record: 2 }, { record: 5 }]);
        assert.deepEqual(lists.constraints.map((k) => k.kind), ["fix", "distance", "horizontal"]);
        sameAsKernel(m, lists, {}, "left out");
    } finally {
        freeModel(w, m);
    }
}

// The plate's lists, pinned: its polygon and hole, `distance 2` as `=plate_r`.
{
    const cs = [curve(2, "polygon", { cx: 0, cy: 0, r: 104, sides: 6, angle: 0 }), curve(3, "circle", { cx: 80, cy: 0, r: 11 })];
    const records = [
        { id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }] },
        { id: 2, kind: "distance", refs: [{ curve: 2, at: "centre" }, { curve: 2, at: "vertex:0" }], value: 104, driving: true, expr: "=plate_r" },
        { id: 3, kind: "diameter", refs: [{ curve: 3, at: "curve" }], value: 22, driving: true },
        { id: 4, kind: "distance", refs: [{ curve: 2, at: "centre" }, { curve: 3, at: "centre" }], value: 80, driving: true },
    ];
    const m = buildModel(w, sketch(records), cs);
    try {
        const lists = sketchLists(m, cs, records);
        const six = [0, 1, 2, 3, 4, 5];
        assert.deepEqual(lists.entities.map((e) => [e.id, e.construction === true]), [
            ["2:centre", false], ["2:ring", true], ...six.map((i) => [`2:vertex:${i}`, false]), ...six.map((i) => [`2:side:${i}`, true]),
            ["3:centre", false], ["3:curve", true]]);
        assert.deepEqual(lists.constraints.map((k) => k.kind), [...six.map(() => "point_on_circle"), ...six.slice(1).map(() => "equal_length"), "fix", "distance", "diameter", "distance"]);
        assert.deepEqual(lists.constraints.slice(11), [
            { kind: "fix", entity: "2:centre" },
            { kind: "distance", a: "2:centre", b: "2:vertex:0", value: "=plate_r" },
            { kind: "diameter", circle: "3:curve", value: 22 },
            { kind: "distance", a: "2:centre", b: "3:centre", value: 80 }]);
        assert.deepEqual(lists.from, [...Array(11).fill({ curve: 2 }), { record: 1 }, { record: 2 }, { record: 3 }, { record: 4 }]);
        sameAsKernel(m, lists, { "=plate_r": 104 }, "plate");
    } finally {
        freeModel(w, m);
    }
}

// Branches load: three lines at one point, constrained, load and solve, and the sketch makes
// no profiles (its curve entities are construction).
{
    const cs = [curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 }), curve(3, "line", { x0: 0, y0: 0, x1: 0, y1: 10 }), curve(4, "line", { x0: 0, y0: 0, x1: -7, y1: -7 })];
    const R = (id, kind, refs, value) => ({ id, kind, refs: refs.map(([c, at]) => ({ curve: c, at })), ...(value === undefined ? {} : { value }), driving: true });
    const records = [R(1, "coincident", [[2, "start"], [3, "start"]]), R(2, "coincident", [[2, "start"], [4, "start"]]), R(3, "fix", [[2, "start"]]), R(4, "length", [[2, "curve"]], 12)];
    const m = buildModel(w, sketch(records), cs);
    try {
        const lists = sketchLists(m, cs, records);
        const h = w.cadaclysm_blacksmith_sketch_from_json(JSON.stringify({ entities: lists.entities, constraints: lists.constraints }));
        const list = w.cadaclysm_blacksmith_sketch_profiles(h, 1e-6);
        assert.equal(w.cadaclysm_blacksmith_profile_list_count(list), 0, "no profiles");
        w.cadaclysm_blacksmith_profile_list_free(list);
        w.cadaclysm_blacksmith_sketch_free(h);
        sameAsKernel(m, lists, {}, "branches");
    } finally {
        freeModel(w, m);
    }
}

// ---- live features ----

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);

// A circular pattern of 6 about the origin: 5 copies, copy k's centre at 60 degrees times k.
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 })];
    const features = [{ item: 9, kind: "circular", sources: [2], centre: null, count: 6, angle: 2 * Math.PI }];
    const m = buildModel(w, sketch([]), cs, { features });
    try {
        const f = m.features.get(9);
        assert.equal(f.kind, "circular");
        assert.equal(w.cadaclysm_blacksmith_sketch_feature_kind(m.h, f.fid), 0, "the circular code");
        assert.equal(f.copies.length, 5);
        f.copies.forEach((c, j) => {
            assert.equal(c.source, 2);
            assert.equal(c.index, j + 1);
            const [x, y] = w.cadaclysm_blacksmith_sketch_point(m.h, c.spots.centre);
            const t = (j + 1) * Math.PI / 3;
            near(x, 10 * Math.cos(t), `copy ${j + 1} x`);
            near(y, 10 * Math.sin(t), `copy ${j + 1} y`);
            near(w.cadaclysm_blacksmith_sketch_radius(m.h, c.spots.curve), 3, `copy ${j + 1} r`);
        });
    } finally {
        freeModel(w, m);
    }
}

// A rectangular pattern, 3 x 2 of a line: 5 copies, each at its grid offset (fastest along d1).
{
    const cs = [curve(2, "line", { x0: 0, y0: 0, x1: 4, y1: 1 })];
    const features = [{ item: 9, kind: "rectangular", sources: [2], d1: [2, 0], count1: 3, spacing1: 10, d2: [0, 1], count2: 2, spacing2: 7 }];
    const m = buildModel(w, sketch([]), cs, { features });
    try {
        const f = m.features.get(9);
        assert.equal(w.cadaclysm_blacksmith_sketch_feature_kind(m.h, f.fid), 1, "the rectangular code");
        assert.equal(f.copies.length, 5);
        const grid = [[1, 0], [2, 0], [0, 1], [1, 1], [2, 1]];
        f.copies.forEach((c, j) => {
            assert.equal(c.index, j + 1);
            const [dx, dy] = [grid[j][0] * 10, grid[j][1] * 7];
            const [x0, y0] = w.cadaclysm_blacksmith_sketch_point(m.h, c.spots.start);
            const [x1, y1] = w.cadaclysm_blacksmith_sketch_point(m.h, c.spots.end);
            near(x0, dx, `copy ${j + 1} start x`);
            near(y0, dy, `copy ${j + 1} start y`);
            near(x1, 4 + dx, `copy ${j + 1} end x`);
            near(y1, 1 + dy, `copy ${j + 1} end y`);
        });
    } finally {
        freeModel(w, m);
    }
}

// A polygon with 7 sides as a feature: the polygon code, its spots under the curve's own keys,
// and a record on two of its corners applies.
{
    const cs = [curve(2, "polygon", { cx: 5, cy: -3, r: 10, sides: 7, angle: 20 * Math.PI / 180 })];
    const records = [{ id: 1, kind: "distance", refs: [{ curve: 2, at: "vertex:0" }, { curve: 2, at: "vertex:3" }], value: 25, driving: true }];
    const features = [{ item: 9, kind: "polygon", curve: 2, sides: 7 }];
    const m = buildModel(w, sketch(records), cs, { features });
    try {
        const f = m.features.get(9);
        assert.equal(w.cadaclysm_blacksmith_sketch_feature_kind(m.h, f.fid), 2, "the polygon code");
        assert.ok(m.entity.has("2:vertex:6") && m.entity.has("2:side:6") && m.entity.has("2:centre") && m.entity.has("2:ring"));
        assert.ok(!m.entity.has("2:vertex:7"));
        assert.deepEqual(m.applied, [1]);
        assert.deepEqual(m.refused, []);
        assert.equal(solveModel(w, m).status, "converged");
        const a = w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:vertex:0")), b = w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:vertex:3"));
        near(Math.hypot(b[0] - a[0], b[1] - a[1]), 25, "vertex 0 to vertex 3");
    } finally {
        freeModel(w, m);
    }
}

// The polygon feature's corner 0 is where the curve's angle puts it (before any record).
{
    const cs = [curve(2, "polygon", { cx: 5, cy: -3, r: 10, sides: 7, angle: 20 * Math.PI / 180 })];
    const m = buildModel(w, sketch([]), cs, { features: [{ item: 9, kind: "polygon", curve: 2, sides: 7 }] });
    try {
        const [vx, vy] = w.cadaclysm_blacksmith_sketch_point(m.h, m.entity.get("2:vertex:0"));
        const t = 20 * Math.PI / 180;
        assert.ok(Math.abs(vx - (5 + 10 * Math.cos(t))) < 1e-6 && Math.abs(vy - (-3 + 10 * Math.sin(t))) < 1e-6, `corner 0 at ${vx}, ${vy}`);
    } finally {
        freeModel(w, m);
    }
}

// No features, or none: the build is as before.
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 })];
    for (const opts of [undefined, { features: [] }]) {
        const m = buildModel(w, sketch([]), cs, opts);
        assert.equal(m.features.size, 0);
        assert.equal(Array.from(w.cadaclysm_blacksmith_sketch_features(m.h)).length, 0);
        assert.equal(Array.from(w.cadaclysm_blacksmith_sketch_entities(m.h)).length, 2);
        freeModel(w, m);
    }
}

// A count of 1 is refused in the kernel's words, named by the feature.
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 })];
    const features = [{ item: 9, kind: "circular", sources: [2], centre: null, count: 1, angle: 2 * Math.PI }];
    assert.throws(() => buildModel(w, sketch([]), cs, { features }), /^circular 9: /);
}

// ---- the node's lists of a sketch with live features ----

// A raw document: parameters `params`, the sketch node `s` from `lists` and a
// `curve.from_sketch` node per name in `reads` (`r0`, `r1`, ...).
function rawDoc(lists, params, reads) {
    const doc = w.cadaclysm_blacksmith_document_new(UNITS);
    const apply = (op) => w.cadaclysm_blacksmith_document_apply(doc, JSON.stringify(op), null);
    for (const [name, value] of Object.entries(params)) apply({ op: "param", name, value });
    apply({ op: "add", node: { id: "s", kind: "sketch", entities: lists.entities, constraints: lists.constraints, features: lists.features } });
    reads.forEach((entity, i) => apply({ op: "add", node: { id: `r${i}`, kind: "curve.from_sketch", sketch: "s", entity } }));
    return {
        doc,
        apply,
        states: () => new Map(JSON.parse(w.cadaclysm_blacksmith_document_evaluate(doc, true)).map((s) => [s.id, s.state])),
        // a circle node's centre: the circumcentre of its first three Bezier ends
        centre: (id) => {
            const b = w.cadaclysm_blacksmith_document_result_beziers(doc, id, null);
            const [p, q, r] = [0, 1, 2].map((k) => [b[16 * k] / b[16 * k + 3], b[16 * k + 1] / b[16 * k + 3]]);
            const d = 2 * (p[0] * (q[1] - r[1]) + q[0] * (r[1] - p[1]) + r[0] * (p[1] - q[1]));
            const s = (v) => v[0] * v[0] + v[1] * v[1];
            return [(s(p) * (q[1] - r[1]) + s(q) * (r[1] - p[1]) + s(r) * (p[1] - q[1])) / d,
                (s(p) * (r[0] - q[0]) + s(q) * (p[0] - r[0]) + s(r) * (q[0] - p[0])) / d];
        },
        free: () => w.cadaclysm_blacksmith_document_free(doc),
    };
}
const nearXY = ([x, y], t, what) => assert.ok(Math.abs(x - 10 * Math.cos(t)) < 1e-6 && Math.abs(y - 10 * Math.sin(t)) < 1e-6, `${what}: ${x}, ${y}`);

// A plain sketch's lists are what they were (pinned from before features): the circle alone,
// and with an expression record; no `features`.
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 })];
    const records = [{ id: 1, kind: "diameter", refs: [{ curve: 2, at: "curve" }], value: 6, driving: true, expr: "=2 * r" }];
    for (const [recs, want] of [
        [[], '{"entities":[{"id":"2:centre","point":[10,0]},{"id":"2:curve","circle":["2:centre",3],"construction":true}],"constraints":[],"from":[]}'],
        [records, '{"entities":[{"id":"2:centre","point":[10,0]},{"id":"2:curve","circle":["2:centre",3],"construction":true}],"constraints":[{"kind":"diameter","circle":"2:curve","value":"=2 * r"}],"from":[{"record":1}]}'],
    ]) {
        const m = buildModel(w, sketch(recs), cs);
        try {
            const lists = sketchLists(m, cs, recs, { w, exprs: new Map() });
            assert.equal(JSON.stringify(lists), want);
            assert.equal(lists.features, undefined);
        } finally {
            freeModel(w, m);
        }
    }
}

// The circular pattern of 6 with its count `=holes`: the node evaluates, copy 3 sits at 180
// degrees; at `holes = 4` copy 4 is gone and copy 3 sits at 270. The source's centre is fixed
// by a record (a free source would turn with the new step).
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 })];
    const records = [{ id: 1, kind: "fix", refs: [{ curve: 2, at: "centre" }], driving: true }];
    const features = [{ item: 9, kind: "circular", sources: [2], centre: null, count: 6, angle: 2 * Math.PI }];
    const m = buildModel(w, sketch(records), cs, { features });
    let t;
    try {
        const lists = sketchLists(m, cs, records, { w, exprs: new Map([[9, { count: "=holes" }]]) });
        assert.equal(lists.features.length, 1);
        assert.equal(lists.features[0].count, "=holes");
        t = rawDoc(lists, { holes: 6 }, ["2:curve#3", "2:curve#4"]);
        let st = t.states();
        assert.deepEqual([st.get("s"), st.get("r0"), st.get("r1")], ["ok", "ok", "ok"], JSON.stringify([...st]));
        nearXY(t.centre("r0"), Math.PI, "copy 3 at 6");
        t.apply({ op: "param", name: "holes", value: 4 });
        st = t.states();
        assert.equal(st.get("s"), "ok");
        assert.notEqual(st.get("r1"), "ok", "copy 4 at holes = 4");
        assert.equal(st.get("r0"), "ok");
        nearXY(t.centre("r0"), 3 * Math.PI / 2, "copy 3 at 4");
    } finally {
        t?.free();
        freeModel(w, m);
    }
}

// A record's expression is its text; `from` names the feature, the curve and the record.
{
    const cs = [curve(2, "circle", { cx: 10, cy: 0, r: 3 }), curve(3, "rect", { x0: 30, y0: 0, x1: 34, y1: 2 })];
    const records = [{ id: 1, kind: "diameter", refs: [{ curve: 2, at: "curve" }], value: 6, driving: true, expr: "=2 * r" }];
    const features = [{ item: 9, kind: "circular", sources: [2], centre: null, count: 6, angle: 2 * Math.PI }];
    const m = buildModel(w, sketch(records), cs, { features });
    try {
        const lists = sketchLists(m, cs, records, { w, exprs: new Map() });
        const i = lists.from.findIndex((f) => f.record === 1);
        assert.deepEqual(lists.constraints[i], { kind: "diameter", circle: "2:curve", value: "=2 * r" });
        assert.equal(lists.from.filter((f) => f.curve === 3).length, 4, "the rect's own four");
        assert.equal(lists.from.filter((f) => f.feature === 9).length, lists.from.length - 5);
        assert.ok(lists.from.every((f) => f.record === 1 || f.curve === 3 || f.feature === 9));
        assert.equal(lists.features[0].count, 6, "a count with no expression stays a number");
        assert.ok(lists.entities.filter((e) => !e.point).every((e) => e.construction === true));
        const t = rawDoc(lists, { r: 3 }, ["2:curve#5"]);
        try {
            const st = t.states();
            assert.deepEqual([st.get("s"), st.get("r0")], ["ok", "ok"]);
            nearXY(t.centre("r0"), 5 * Math.PI / 3, "copy 5");
        } finally {
            t.free();
        }
    } finally {
        freeModel(w, m);
    }
}

// The polygon with `sides` `=n`: at n = 7 the node is ok and side 6 is a place name, side 7 not.
{
    const cs = [curve(2, "polygon", { cx: 5, cy: -3, r: 10, sides: 7, angle: 20 * Math.PI / 180 })];
    const m = buildModel(w, sketch([]), cs, { features: [{ item: 9, kind: "polygon", curve: 2, sides: 7 }] });
    try {
        const lists = sketchLists(m, cs, [], { w, exprs: new Map([[9, { sides: "=n" }]]) });
        assert.equal(lists.features[0].count, "=n");
        assert.equal(lists.features[0].circumcircle, "2:ring");
        const t = rawDoc(lists, { n: 7 }, ["2:ring#side6", "2:ring#side7"]);
        try {
            const st = t.states();
            assert.deepEqual([st.get("s"), st.get("r0")], ["ok", "ok"], JSON.stringify([...st]));
            assert.notEqual(st.get("r1"), "ok");
        } finally {
            t.free();
        }
    } finally {
        freeModel(w, m);
    }
}
// the constraint list's data: kinds, spots, values, expressions and the DOF state, read
// from the kernel session
{
    const cs = [curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 }), curve(3, "circle", { cx: 10, cy: 0, r: 4 })];
    cs[0].name = "Line 1"; cs[1].name = "Circle 1";
    const base = [
        { id: 1, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }] },
        { id: 2, kind: "fix", refs: [{ curve: 2, at: "start" }] },
        { id: 3, kind: "length", refs: [{ curve: 2, at: "curve" }], value: 10, expr: "=len", driving: true },
        { id: 4, kind: "coincident", refs: [{ curve: 2, at: "end" }, { curve: 3, at: "centre" }] },
        { id: 5, kind: "radius", refs: [{ curve: 3, at: "curve" }], value: 1, driving: false },
    ];
    const listOf = (records) => {
        const m = buildModel(w, sketch(records), cs);
        try { return constraintRows(w, m, records, byId(cs)); } finally { freeModel(w, m); }
    };
    assert.equal(spotName(cs[0], "start"), "Line 1 start");
    assert.equal(spotName(curve(5, "rect", {}), "corner:0"), "a rect corner 1");
    // a driven radius: one freedom left, it shows what it measures
    let l = listOf(base);
    assert.deepEqual(l.rows.map((r) => r.kind), ["horizontal", "fix", "length", "coincident", "radius"]);
    assert.deepEqual(l.rows[3].names, ["Line 1 end", "Circle 1 centre"]);
    assert.deepEqual(l.rows[3].refs, [{ curve: 2, at: "end" }, { curve: 3, at: "centre" }]);
    assert.deepEqual([l.rows[2].value, l.rows[2].driving, l.rows[2].expr], [10, true, "=len"]);
    assert.deepEqual([l.rows[4].value, l.rows[4].driving, l.rows[4].expr], [4, false, undefined], "a driven dimension measures, and follows nothing");
    assert.equal(l.rows[0].value, undefined);
    assert.deepEqual([l.count, l.free, l.state], [5, 1, "under"]);
    assert.ok(l.rows.every((r) => r.applied && r.state === "ok"));
    // driving, it holds the last freedom
    l = listOf(base.map((k) => (k.id === 5 ? { ...k, value: 4, driving: true } : k)));
    assert.deepEqual([l.free, l.state, l.rows[4].driving, l.rows[4].value], [0, "full", true, 4]);
    // a second length conflicts: refused, named, the sketch over-constrained
    l = listOf([...base, { id: 6, kind: "length", refs: [{ curve: 2, at: "curve" }], value: 12 }]);
    assert.deepEqual([l.state, l.conflicting, l.rows[5].applied, l.rows[5].state, l.rows[5].value], ["over", [6], false, "conflicting", 12]);
    assert.match(l.rows[5].why, /over-constrained/);
    // a second horizontal is held but redundant
    l = listOf([...base, { id: 6, kind: "horizontal", refs: [{ curve: 2, at: "start" }, { curve: 2, at: "end" }] }]);
    assert.deepEqual([l.state, l.redundant, l.rows[5].state], ["under", [6], "redundant"]);
    // a record on a curve that is gone is not applied
    l = listOf([...base, { id: 7, kind: "fix", refs: [{ curve: 9, at: "start" }] }]);
    assert.deepEqual([l.notApplied, l.rows[5].state, l.rows[5].names, l.rows[5].why], [[7], "not applied", ["a curve that is gone"], "a spot it binds is gone"]);
    // an angle reads in radians (the page shows it in the angle unit)
    const lines = [curve(2, "line", { x0: 0, y0: 0, x1: 10, y1: 0 }), curve(3, "line", { x0: 0, y0: 0, x1: 0, y1: 10 })];
    const ang = [{ id: 1, kind: "angle", refs: [{ curve: 2, at: "curve" }, { curve: 3, at: "curve" }], value: Math.PI / 2, driving: true }];
    const m = buildModel(w, sketch(ang), lines);
    try { assert.ok(Math.abs(constraintRows(w, m, ang, byId(lines)).rows[0].value - Math.PI / 2) < 1e-9); } finally { freeModel(w, m); }
}
console.log("forge-constraints.mjs: ok");
