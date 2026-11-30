// The forge's constraint layer: a sketch's curve items mapped onto a wasm sketch session
// (points, lines, arcs, circles, free curves and the stored constraints between their
// spots), and the solved session's geometry written back as new curve shapes. No DOM:
// forge.js calls it on the page, synchronously.
// A spot is `{ curve, at }`, `at` one of the names `spotsOf` lists; a stored
// constraint is `{ id, kind, refs, value?, driving?, sense?, end? }`, `kind` the Python
// wrapper's snake_case name. A rectangle's and a polygon's own constraints are internal
// (made here, never stored); a polycurve is reference only, its ends fixed. A model also
// keeps `curveOf` (every kernel entity -> its curve) and `withheld` (the curves the last
// `writeBack` refused to write, `{ id, error }`).
import { regularPolygonPoints } from "./forge-sketch.js";
import { RADIANS_PER_DEGREE } from "./forge-curves.js";

// Angles are radians everywhere here: a polygon's `angle`, an angle dimension's `value`, a
// circular pattern's `angle` -- as the document and the session hold them.
const TAU = 2 * Math.PI;
// Whether `a` (radians) is a full turn: 360 degrees typed, `deg(360)` or `2 * pi`.
export const fullTurn = (a) => Math.abs(a - TAU) <= 1e-12;
// An angle (radians) as an expression's text: `deg(<degrees>)` where its degrees are a short
// number that gives the same radians back, else its radians as they are.
export function angleText(rad) {
    const d = Math.round(rad / RADIANS_PER_DEGREE * 1e6) / 1e6;
    return d * RADIANS_PER_DEGREE === rad ? `deg(${d})` : String(rad);
}

// The constraint kinds in the C ABI's code order (index = the code).
export const KINDS = Object.freeze([
    "coincident", "point_on_line", "point_on_circle", "horizontal", "vertical", "parallel",
    "perpendicular", "collinear", "tangent", "tangent_at_end", "concentric", "equal_length",
    "equal_radius", "midpoint", "symmetric", "fix", "distance", "point_line_distance",
    "line_distance", "circle_line_distance", "circle_distance", "horizontal_distance",
    "vertical_distance", "length", "angle", "radius", "diameter", "smooth", "translated", "rotated",
]);
// The kinds that carry a value.
export const DIMENSIONS = new Set(KINDS.slice(KINDS.indexOf("distance"), KINDS.indexOf("diameter") + 1));

const SENSE = { auto: 0, positive: 1, negative: 2 };
const END = { start: 0, end: 1 };
const code = (name) => KINDS.indexOf(name);

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const polygonSides = (s) => Math.max(3, Math.round(s.sides));
const message = (e) => (e && e.message) || String(e);

// Every `at` the curve offers, in a fixed order.
export function spotsOf(curve) {
    const s = curve.shape;
    switch (curve.kind) {
        case "line": return ["start", "end", "curve"];
        case "arc": return ["start", "end", "centre", "curve"];
        case "circle": return ["centre", "curve"];
        case "rect": return [...range(4, (i) => `corner:${i}`), ...range(4, (i) => `side:${i}`)];
        case "polyline": {
            const n = s.points.length, sides = s.closed ? n : n - 1;
            return [...range(n, (i) => `vertex:${i}`), ...range(sides, (i) => `side:${i}`), ...(s.closed ? [] : ["start", "end"])];
        }
        case "polygon": {
            const n = polygonSides(s);
            return ["centre", ...range(n, (i) => `vertex:${i}`), ...range(n, (i) => `side:${i}`)];
        }
        case "ellipse": return ["centre"];
        case "nurbs": {
            const v = range(s.points.length, (i) => `vertex:${i}`);
            return s.closed ? v : [...v, "start", "end", "curve"];
        }
        case "polycurve": return s.closed ? [] : ["start", "end"];
        default: return [];
    }
}

// ---- rounded rectangles ----
//
// A rectangle with a corner radius `shape.r` (> 0, a sketch's: the round command sets it, its
// field takes an expression) is the sketch fillet's figure at each corner: the corner stays a
// point, the sides end r from it where an arc round the corner starts and ends, tangent to
// both. Its outline runs counter-clockwise (the kernel's arcs do): sides and arcs in turn.

// Curve `c`'s corner radius: `shape.r` of a rectangle where it is > 0, else 0.
export function cornerRadius(c) {
    const r = c?.kind === "rect" ? Number(c.shape?.r) : 0;
    return Number.isFinite(r) && r > 0 ? r : 0;
}
// Why rectangle shape `s` cannot have corner radius `r`, or "": each side longer than 2r.
export function roundMisfit(s, r) {
    const side = Math.min(Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0));
    return r > 0 && !(2 * r < side) ? `a corner radius of ${r} needs sides longer than ${2 * r}` : "";
}
// Rectangle shape `s` rounded by `r`: its corners (spot order) and, in counter-clockwise order,
// `{ corner, side, from, inAt, outAt, centre }` per step -- the side from corner `from`'s out
// point to corner `corner`'s in point, then the arc round `corner` from its in to its out.
export function roundedRect(s, r) {
    const k = [[s.x0, s.y0], [s.x1, s.y0], [s.x1, s.y1], [s.x0, s.y1]];
    const order = (s.x1 - s.x0) * (s.y1 - s.y0) > 0 ? [0, 1, 2, 3] : [0, 3, 2, 1];
    const unit = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const at = order.map((i, t) => {
        const p = k[order[(t + 3) % 4]], q = k[order[(t + 1) % 4]], o = k[i];
        const ui = unit(o, p), uo = unit(o, q);
        return { inAt: [o[0] + ui[0] * r, o[1] + ui[1] * r], outAt: [o[0] + uo[0] * r, o[1] + uo[1] * r], centre: [o[0] + (ui[0] + uo[0]) * r, o[1] + (ui[1] + uo[1]) * r] };
    });
    // side j joins corners j and j + 1
    const sideOf = (a, b) => ((b - a + 4) % 4 === 1 ? a : b);
    const steps = order.map((_, t) => {
        const from = order[t], corner = order[(t + 1) % 4];
        return { corner, from, side: sideOf(from, corner), ...at[(t + 1) % 4] };
    });
    return { corners: k, steps, outOf: Object.fromEntries(order.map((i, t) => [i, at[t].outAt])) };
}
// Rectangle shape `s` rounded by `r` as page pieces (`{ kind, shape }`), counter-clockwise.
export function roundedRectPieces(s, r) {
    const { steps, outOf } = roundedRect(s, r), out = [];
    for (const st of steps) {
        const a = outOf[st.from], m = [(st.inAt[0] + st.outAt[0]) / 2 - st.centre[0], (st.inAt[1] + st.outAt[1]) / 2 - st.centre[1]];
        const l = Math.hypot(m[0], m[1]);
        out.push({ kind: "line", shape: { x0: a[0], y0: a[1], x1: st.inAt[0], y1: st.inAt[1] } });
        out.push({ kind: "arc", shape: { x0: st.inAt[0], y0: st.inAt[1], xm: st.centre[0] + m[0] * r / l, ym: st.centre[1] + m[1] * r / l, x1: st.outAt[0], y1: st.outAt[1] } });
    }
    return out;
}

// The circumcentre of three points, or null when they are in a line.
function circumcentre([ax, ay], [bx, by], [cx, cy]) {
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (!Number.isFinite(d) || Math.abs(d) <= 1e-12 * Math.max(1, Math.hypot(bx - ax, by - ay) * Math.hypot(cx - ax, cy - ay))) return null;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    return [(a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d];
}

// Clamped uniform knots for `n` control points of `degree`.
function clampedKnots(n, degree) {
    return [...range(degree + 1, () => 0), ...range(n - degree - 1, (i) => (i + 1) / (n - degree)), ...range(degree + 1, () => 1)];
}

// Curve item `c` as sketch entities, each keyed `<c.id>:<spot>` (its first spot in `spotsOf`
// order) or `<c.id>:ring` (a polygon's construction ring), in the kind's JSON form (the
// document's `sketch` node takes these, and the session is built from them):
//   { entities: [{ id, point: [x, y] } | { id, line: [a, b] } | { id, circle: [centre, r] }
//                | { id, arc: [centre, from, to] }
//                | { id, nurbs: [p, ...], degree, knots, weights? }],
//     internal: [{ kind, refs: [id, ...] }],   // the curve's own constraints, refs in C order
//     spots: { [at]: id },                     // every spot of spotsOf(c)
//     reversed?: boolean,                      // an arc added clockwise
//     chain?: [id, ...] }                      // a rounded rectangle's outline, in order
// A polygon's ring says `construction: true`. Throws addCurve's message for a shape the
// kernel cannot hold.
export function curveEntities(w, c) {
    const s = c.shape, entities = [], internal = [], spots = {};
    const key = (at) => `${c.id}:${at}`;
    const add = (at, e) => { const id = key(at); entities.push({ id, ...e }); spots[at] = id; return id; };
    const point = (at, x, y) => add(at, { point: [x, y] });
    const line = (at, a, b) => add(at, { line: [a, b] });
    const inner = (kind, refs, more = {}) => internal.push({ kind, refs, ...more });
    // an entity no record binds (no spot): a polygon's ring, a held ellipse's axis points and curve
    const extra = {};
    const own = (at, e) => { const id = key(at); entities.push({ id, ...e }); extra[at] = id; return id; };
    let reversed, chainOut;
    switch (c.kind) {
        case "line": {
            const a = point("start", s.x0, s.y0), b = point("end", s.x1, s.y1);
            line("curve", a, b);
            break;
        }
        case "arc": {
            const a = [s.x0, s.y0], m = [s.xm, s.ym], b = [s.x1, s.y1];
            const centre = circumcentre(a, m, b);
            if (!centre) throw `arc ${c.id}: its three points are in a line`;
            reversed = !((m[0] - a[0]) * (b[1] - m[1]) - (m[1] - a[1]) * (b[0] - m[0]) > 0);
            const o = point("centre", centre[0], centre[1]), from = point("start", a[0], a[1]), to = point("end", b[0], b[1]);
            const arc = add("curve", { arc: reversed ? [o, to, from] : [o, from, to] });
            // a held middle: a point on the arc as far from its start as from its end
            if (heldFields(c).some((h) => h.spot === "mid")) {
                const mid = own("mid", { point: [s.xm, s.ym] });
                const c0 = own("chord:0", { line: [from, mid], construction: true }), c1 = own("chord:1", { line: [mid, to], construction: true });
                inner("point_on_circle", [mid, arc]);
                inner("equal_length", [c0, c1]);
            }
            break;
        }
        case "circle":
            add("curve", { circle: [point("centre", s.cx, s.cy), s.r] });
            break;
        case "rect": {
            const xy = [[s.x0, s.y0], [s.x1, s.y0], [s.x1, s.y1], [s.x0, s.y1]];
            const k = xy.map(([x, y], i) => point(`corner:${i}`, x, y));
            const r = cornerRadius(c);
            // its sides corner to corner: what a record on a side names, rounded or not (a
            // rounded one's outline runs on the shorter lines between its arcs)
            k.forEach((_, i) => line(`side:${i}`, k[i], k[(i + 1) % 4]));
            inner("horizontal", [k[0], k[1]]);
            inner("vertical", [k[1], k[2]]);
            inner("horizontal", [k[2], k[3]]);
            inner("vertical", [k[3], k[0]]);
            if (!r) break;
            // rounded: an arc at each corner, the sides between them
            const misfit = roundMisfit(s, r);
            if (misfit) throw `rectangle ${c.id}: ${misfit}`;
            const { steps } = roundedRect(s, r);
            const ins = {}, outs = {}, centres = {};
            for (const st of steps) {
                ins[st.corner] = own(`round:${st.corner}:in`, { point: st.inAt });
                outs[st.corner] = own(`round:${st.corner}:out`, { point: st.outAt });
                centres[st.corner] = own(`round:${st.corner}:centre`, { point: st.centre });
            }
            const sides = {}, arcs = {}, chain = [];
            for (const st of steps) sides[st.side] = own(`round:${st.side}:side`, { line: [outs[st.from], ins[st.corner]] });
            for (const st of steps) arcs[st.corner] = own(`round:${st.corner}`, { arc: [centres[st.corner], ins[st.corner], outs[st.corner]] });
            // Linear, so no solve lands on a crossed corner: the end on the level side at a
            // signed level distance r from the corner, the end on the upright side at a signed
            // upright one, the centre plumb with the level end; the arc's own row (its ends as
            // far from its centre) puts the centre's height (one root).
            for (const st of steps) {
                const o = xy[st.corner], level = Math.abs(st.inAt[1] - o[1]) < Math.abs(st.inAt[0] - o[0]);
                const [h, v] = level ? [ins[st.corner], outs[st.corner]] : [outs[st.corner], ins[st.corner]];
                const sx = Math.sign(st.centre[0] - o[0]), sy = Math.sign(st.centre[1] - o[1]);
                inner("horizontal", [k[st.corner], h]);
                inner("horizontal_distance", [k[st.corner], h], { value: sx * r, hold: "shape.r", negate: sx < 0 });
                inner("vertical", [k[st.corner], v]);
                inner("vertical_distance", [k[st.corner], v], { value: sy * r, hold: "shape.r", negate: sy < 0 });
                inner("vertical", [h, centres[st.corner]]);
                chain.push(sides[st.side], arcs[st.corner]);
            }
            chainOut = chain;
            break;
        }
        case "polyline": {
            const n = s.points.length;
            if (n < 2) throw `polyline ${c.id}: fewer than two points`;
            const v = s.points.map(([x, y], i) => point(`vertex:${i}`, x, y));
            for (let i = 0; i < (s.closed ? n : n - 1); i++) line(`side:${i}`, v[i], v[(i + 1) % n]);
            if (!s.closed) { spots.start = v[0]; spots.end = v[n - 1]; }
            break;
        }
        case "polygon": {
            const n = polygonSides(s);
            const o = point("centre", s.cx, s.cy);
            const ring = own("ring", { circle: [o, s.r], construction: true });
            const flat = regularPolygonPoints(w, s.cx, s.cy, s.r, n, s.angle ?? 0);
            const v = range(n, (i) => point(`vertex:${i}`, flat[2 * i], flat[2 * i + 1]));
            const sides = range(n, (i) => line(`side:${i}`, v[i], v[(i + 1) % n]));
            for (const p of v) inner("point_on_circle", [p, ring]);
            for (let i = 1; i < n; i++) inner("equal_length", [sides[0], sides[i]]);
            // a held angle: the spoke to its first corner at that angle to a level axis
            // (`value` radians, as the session and the node take it)
            if (heldFields(c).some((h) => h.spot === "spoke")) {
                const end = own("axis:end", { point: [s.cx + s.r, s.cy] });
                const axis = own("axis", { line: [o, end], construction: true });
                const spoke = own("spoke", { line: [o, v[0]], construction: true });
                inner("horizontal", [o, end]);
                inner("distance", [o, end], { value: s.r });
                inner("angle", [axis, spoke], { value: s.angle ?? 0, hold: "shape.angle" });
            }
            break;
        }
        case "ellipse": {
            const o = point("centre", s.cx, s.cy);
            // a held field makes it the kernel's ellipse, its semi-axes held by distances
            // (`hold`: the field whose expression the node writes as the value)
            if (!heldFields(c).length) break;
            const major = own("major", { point: [s.cx + s.rx, s.cy] }), minor = own("minor", { point: [s.cx, s.cy + s.ry] });
            own("curve", { ellipse: [o, major, minor] });
            inner("horizontal", [o, major]);
            inner("distance", [o, major], { value: s.rx, hold: "shape.rx" });
            inner("distance", [o, minor], { value: s.ry, hold: "shape.ry" });
            break;
        }
        case "nurbs": {
            const n = s.points.length;
            if (s.closed) {
                s.points.forEach(([x, y], i) => point(`vertex:${i}`, x, y));
                break;
            }
            if (n < 2) throw `nurbs ${c.id}: fewer than two control points`;
            const degree = Math.max(1, Math.min(Math.round(s.degree ?? 3), n - 1));
            const v = s.points.map(([x, y], i) => point(`vertex:${i}`, x, y));
            const e = { nurbs: v, degree, knots: clampedKnots(n, degree) };
            if (Array.isArray(s.weights) && s.weights.length === n) e.weights = s.weights.slice();
            add("curve", e);
            spots.start = v[0];
            spots.end = v[n - 1];
            break;
        }
        case "polycurve":
            if (!s.closed && Array.isArray(s.ends) && s.ends.length === 2) {
                const a = point("start", s.ends[0][0], s.ends[0][1]), b = point("end", s.ends[1][0], s.ends[1][1]);
                inner("fix", [a]);
                inner("fix", [b]);
            }
            break;
        default:
            break;
    }
    const out = { entities, internal, spots };
    if (Object.keys(extra).length) out.extra = extra;
    if (reversed !== undefined) out.reversed = reversed;
    if (chainOut) out.chain = chainOut;
    return out;
}

// The entity fields of each constraint kind, in C order: the document's `sketch` node's names
// for them (the kernel's sketch JSON, `fields()`).
export const FIELDS = Object.freeze({
    coincident: ["a", "b"], point_on_line: ["point", "line"], point_on_circle: ["point", "circle"],
    horizontal: ["a", "b"], vertical: ["a", "b"], parallel: ["a", "b"], perpendicular: ["a", "b"],
    collinear: ["a", "b"], tangent: ["a", "b"], tangent_at_end: ["curve", "other"], concentric: ["a", "b"],
    equal_length: ["a", "b"], equal_radius: ["a", "b"], midpoint: ["point", "line"], symmetric: ["a", "b", "about"],
    fix: ["entity"], distance: ["a", "b"], point_line_distance: ["point", "line"], line_distance: ["a", "b"],
    circle_line_distance: ["circle", "line"], circle_distance: ["a", "b"], horizontal_distance: ["a", "b"],
    vertical_distance: ["a", "b"], length: ["line"], angle: ["a", "b"], radius: ["circle"], diameter: ["circle"],
    smooth: ["a", "b"], translated: ["a", "b", "from", "to"], rotated: ["a", "b", "centre", "from", "to"],
});
// The kinds whose JSON takes a `sense`.
const SENSED = new Set(["tangent", "point_line_distance", "line_distance", "circle_line_distance"]);

// Stored record `k` with its refs through `spotId(curve, at)` (an entity id, or undefined):
//   { kind, refs: [id, ...], value?: number (an angle in radians) | "=text",
//     driving, sense?, end? } | { stale: true, error } | { error }
// `value` only on a dimension: its expression where it has one, else its stored number;
// `sense` where it is not `auto`, `end` on `tangent_at_end`.
export function recordConstraint(k, spotId) {
    const refs = (k.refs ?? []).map((r) => spotId(r.curve, r.at));
    if (refs.some((id) => id === undefined)) return { stale: true, error: `constraint ${k.id}: a spot it binds is gone` };
    if (code(k.kind) < 0) return { error: `unknown constraint kind ${k.kind}` };
    const sense = k.sense ?? "auto", end = k.end ?? "start";
    if (!Object.hasOwn(SENSE, sense)) return { error: `constraint ${k.id}: unknown sense ${sense}` };
    if (!Object.hasOwn(END, end)) return { error: `constraint ${k.id}: unknown end ${end}` };
    const out = { kind: k.kind, refs, driving: k.driving ?? true };
    if (DIMENSIONS.has(k.kind)) out.value = typeof k.expr === "string" ? k.expr : (k.value ?? 0);
    if (sense !== "auto") out.sense = sense;
    if (k.kind === "tangent_at_end") out.end = end;
    return out;
}

// The node's lists for built session `model` of `curves`: every entity of every curve the
// session holds (positions from the curves' shapes, as `curveEntities` described them for the
// build), each curve entity `"construction": true` (the node makes no profiles: a forge sketch
// branches, and its loops are its own nodes); the internal constraints curve by curve, then
// the records the session applied, in record order (an angle literal in radians, an
// expression as its text, `driving` only where false). `from[i]` says where constraint `i`
// came from: { curve } or { record }. Throws where the records the session applied are not
// the ones it holds. A session with live features (`model.features`) is written by
// `featureLists` instead (`w` the kernel, `exprs` its count expressions); otherwise
// `features` is undefined.
//   -> { entities, constraints, from, features }
export function sketchLists(model, curves, records, { w, exprs } = {}) {
    if (model.features?.size) return featureLists(w, model, curves, records, exprs);
    const entities = [], constraints = [], from = [];
    const held = curves.filter((c) => model.described.has(c.id));
    for (const c of held) {
        const dc = model.described.get(c.id);
        const texts = heldTexts(c, { ...dc.spots, ...dc.extra });
        for (const e of model.described.get(c.id).entities) {
            const out = e.point || e.construction ? { ...e } : { ...e, construction: true };
            entities.push(withHeld(out, texts.get(e.id)));
        }
    }
    for (const c of held) {
        for (const k of model.described.get(c.id).internal) {
            const out = { kind: k.kind, ...fields(k.kind, k.refs) };
            if (k.value !== undefined) out.value = heldValue(c, k);
            constraints.push(out);
            from.push({ curve: c.id });
        }
    }
    const spotId = (curve, at) => model.described.get(curve)?.spots[at];
    for (const k of appliedRecords(model, records)) {
        constraints.push(writtenRecord(model, k, spotId));
        from.push({ record: k.id });
    }
    return { entities, constraints, from, features: undefined };
}
const fields = (kind, refs) => Object.fromEntries(FIELDS[kind].map((f, i) => [f, refs[i]]));

// ---- held numbers: curve fields that follow an expression ----
//
// A curve's field typed as an expression (`exprs["shape.cx"]`, the key the field's path)
// holds that number of the sketch: the node writes the entity's coordinate (or a circle's
// radius) as its "=text", and the kernel holds it there in every solve; the page's session,
// which evaluates nothing, holds it where the shape (already at the expression's value) puts
// it -- a fix where both of a point's coordinates are held, else a horizontal or vertical
// distance from one fixed origin point, a radius dimension for a radius (`pinHeld`). A
// constraint that fights a held number is refused as any over-constrained one.

// The fields of curve `c` that may hold an expression: `{ [key]: [spot, which] }`, `which`
// 0 / 1 a point's x / y, "r" a circle's radius. A closed spline and a polycurve have none.
export function heldSlots(c) {
    const s = c?.shape;
    if (!s) return {};
    const xy = (k0, k1, spot) => ({ [`shape.${k0}`]: [spot, 0], [`shape.${k1}`]: [spot, 1] });
    switch (c.kind) {
        case "line": return { ...xy("x0", "y0", "start"), ...xy("x1", "y1", "end") };
        case "rect": return { ...xy("x0", "y0", "corner:0"), ...xy("x1", "y1", "corner:2"), "shape.r": ["round", "round"] };
        case "circle": return { ...xy("cx", "cy", "centre"), "shape.r": ["curve", "r"] };
        case "arc": return { ...xy("x0", "y0", "start"), ...xy("xm", "ym", "mid"), ...xy("x1", "y1", "end") };
        case "polygon": return { ...xy("cx", "cy", "centre"), "shape.r": ["ring", "r"], "shape.angle": ["spoke", "ang"] };
        case "ellipse": return { ...xy("cx", "cy", "centre"), "shape.rx": ["major", "len"], "shape.ry": ["minor", "len"] };
        case "polyline": return Object.assign({}, ...(s.points ?? []).map((_, i) => xy(`points.${i}.0`, `points.${i}.1`, `vertex:${i}`)));
        case "nurbs": return s.closed ? {} : Object.assign({}, ...(s.points ?? []).map((_, i) => xy(`points.${i}.0`, `points.${i}.1`, `vertex:${i}`)));
        default: return {};
    }
}
// A curve's own dimension `k` (`curveEntities`' internal, with a `value`) as the node writes
// it: the expression of the field it holds (`k.hold`) where that field has one (`k.negate`: its
// negative), else the number.
const heldValue = (c, k) => {
    const t = k.hold === undefined ? undefined : c.exprs?.[k.hold];
    if (typeof t === "string" && t.startsWith("=")) return k.negate ? `=-(${t.slice(1)})` : t;
    return k.value;
};
// Curve `c`'s held fields: `[{ key, spot, which, text }]`, each an `exprs` key `heldSlots`
// knows holding an "=text".
export function heldFields(c) {
    const slots = heldSlots(c), out = [];
    for (const [key, text] of Object.entries(c?.exprs ?? {})) {
        if (typeof text !== "string" || !text.startsWith("=") || !Object.hasOwn(slots, key)) continue;
        out.push({ key, spot: slots[key][0], which: slots[key][1], text });
    }
    return out;
}
// Curve `c`'s held texts by the entity they go into (`spots`: at -> entity id):
// Map<entity id, { 0?, 1?, r? }>.
function heldTexts(c, spots) {
    const out = new Map();
    for (const h of heldFields(c)) {
        const id = spots?.[h.spot];
        if (id === undefined) continue;
        if (!out.has(id)) out.set(id, {});
        out.get(id)[h.which] = h.text;
    }
    return out;
}
// Node entity `e` with its held numbers' texts (`texts`: { 0?, 1?, r? }) in place of its numbers.
function withHeld(e, texts) {
    if (!texts) return e;
    if (e.point) e.point = e.point.map((v, i) => texts[i] ?? v);
    if (e.circle && texts.r !== undefined) e.circle = [e.circle[0], texts.r];
    return e;
}
// Built session `model`'s curves' held numbers pinned where the session has them now (after
// the curves and the features, before the records): `model.pins` the kernel constraint ids
// made, `model.pinOrigin` the fixed origin point (and its fix), when one was needed. Throws
// "<curve> <field>: <the kernel's words>" where a pin is refused.
function pinHeld(w, model, curves) {
    model.pins = new Set();
    const h = model.h;
    const constrain = (kind, refs, value = 0) => {
        const id = w.cadaclysm_blacksmith_sketch_constrain(h, code(kind), Uint32Array.from(refs), value, true, 0, 0);
        model.pins.add(id);
        return id;
    };
    const origin = () => {
        if (model.pinOrigin === undefined) {
            const o = w.cadaclysm_blacksmith_sketch_add_point(h, 0, 0);
            model.pinOrigin = { point: o, fix: constrain("fix", [o]) };
        }
        return model.pinOrigin.point;
    };
    for (const c of curves) {
        if (!model.parts.has(c.id)) continue;
        const bySpot = new Map();
        for (const x of heldFields(c)) {
            if (x.which === "len" || x.which === "ang" || x.which === "round") continue;   // the curve's own dimension holds it
            if (!bySpot.has(x.spot)) bySpot.set(x.spot, []);
            bySpot.get(x.spot).push(x);
        }
        for (const [spot, held] of bySpot) {
            const kid = model.entity.get(`${c.id}:${spot}`);
            if (kid === undefined) continue;
            const which = new Set(held.map((x) => x.which));
            try {
                if (which.has("r")) constrain("radius", [kid], w.cadaclysm_blacksmith_sketch_radius(h, kid));
                if (which.has(0) && which.has(1)) constrain("fix", [kid]);
                else if (which.has(0) || which.has(1)) {
                    const o = origin(), at = Array.from(w.cadaclysm_blacksmith_sketch_point(h, kid));
                    constrain(which.has(0) ? "horizontal_distance" : "vertical_distance", [o, kid], which.has(0) ? at[0] : at[1]);
                }
            } catch (e) {
                throw `${curveName(c)} ${held.map((x) => fieldLabel(x.key)).join(", ")}: ${message(e)}`;
            }
        }
    }
}
// A held field's key as the panel labels it: "shape.cx" -> "cx", "shape.points.2.0" -> "point 3 x".
export function fieldLabel(key) {
    const m = /^shape\.points\.(\d+)\.([01])$/.exec(key);
    if (m) return `point ${Number(m[1]) + 1} ${m[2] === "0" ? "x" : "y"}`;
    return key.replace(/^shape\./, "");
}
// The records the session applied, in record order. Throws where they are not the ones it holds.
function appliedRecords(model, records) {
    const applied = new Set(model.applied.filter((id) => model.kernelOf.has(id)));
    if (applied.size !== model.kernelOf.size) throw new Error(`sketch ${model.sketchId}: the session holds records it did not apply`);
    return records.filter((k) => applied.has(k.id));
}
// Record `k` as the node writes it, its refs through `spotId(curve, at)`.
function writtenRecord(model, k, spotId) {
    const r = recordConstraint(k, spotId);
    if (r.stale || r.error) throw new Error(`sketch ${model.sketchId}: ${r.error}`);
    const out = { kind: r.kind, ...fields(r.kind, r.refs) };
    if (r.value !== undefined) out.value = r.value;
    if (r.driving === false) out.driving = false;
    if (r.sense) out.sense = r.sense;
    if (r.end) out.end = r.end;
    return out;
}

// The node's lists for built session `model` with live features, from the session's own
// `sketch_to_json`: its entities in order, its constraints in order but the features' own
// moved last (their indices in `features` renumbered to match). A load adds the constraints
// one by one, each solved where the last left the geometry; a count changed since the file
// was written makes the step angle new, so the curves' and records' constraints (a `fix`
// holds a point where it is when added) go in before it moves anything.
// Kernel ids are named back as the forge's keys: a plain curve's entities as
// `curveEntities` names them, a feature polygon's spots under its curve's keys
// (`<curve>:<at>`), and every other entity (pattern copies, step lines, a null centre's
// point, a polygon's incircle) by its session id prefixed `k` ("kp12"). Curve entities are
// `"construction": true`. A record is written as `sketchLists` writes it (an expression as
// its text); a feature's count is its `exprs` text where it has one (`exprs`:
// Map<item, { count?, count2?, sides? }>, a polygon's `sides` its `count`), else the
// session's number. `from[i]` is { record }, { curve } (a curve's internal constraints) or
// { feature: item } (the feature's constraints, and a null centre's fix). Throws where a
// constraint is none of these.
//   -> { entities, constraints, features, from }
export function featureLists(w, model, curves, records, exprs = new Map()) {
    const json = JSON.parse(w.cadaclysm_blacksmith_sketch_to_json(model.h));
    const nameOf = new Map(model.entityId);
    // a pattern copy's entity keeps the session's id (`k...`), its copy item's keys aside
    for (const [key, kid] of model.entity) if (!nameOf.has(kid) && !model.placeOf?.has(kid)) nameOf.set(kid, key);
    const name = (jid) => nameOf.get(Number(jid.slice(1))) ?? `k${jid}`;
    const names = (list) => list.map(name);
    const written = new Map();   // kernel id -> the node's entity id
    const pinPoint = model.pinOrigin ? `p${model.pinOrigin.point}` : undefined;
    const entities = json.entities.filter((e) => e.id !== pinPoint).map((e) => {
        const out = { ...e, id: name(e.id) };
        written.set(Number(e.id.slice(1)), out.id);
        if (e.line) out.line = names(e.line);
        else if (e.circle) out.circle = [name(e.circle[0]), e.circle[1]];
        for (const k of ["arc", "bezier", "conic", "nurbs", "ellipse"]) if (e[k]) out[k] = names(e[k]);
        if (!e.point && !e.reference) out.construction = true;
        return out;
    });
    // where each constraint came from, by kernel constraint id
    const cids = Array.from(w.cadaclysm_blacksmith_sketch_constraints(model.h));
    const source = new Map();
    for (const [curve, part] of model.parts) for (const cid of part.internal ?? []) source.set(cid, { curve });
    const fids = Array.from(w.cadaclysm_blacksmith_sketch_features(model.h));
    const itemOf = new Map([...model.features].map(([item, f]) => [f.fid, item]));
    const jf = json.features ?? [];
    jf.forEach((f, j) => {
        for (const i of f.constraints) source.set(cids[i], { feature: itemOf.get(fids[j]) });
    });
    for (const [item, f] of model.features) if (f.originFix !== undefined) source.set(f.originFix, { feature: item });
    const recordAt = new Map(appliedRecords(model, records).map((k) => [model.kernelOf.get(k.id), k]));
    // a record on a pattern copy names the copy's entity as the node does (`k<session id>`):
    // the node's constraints know the file's ids only, not the place names
    const spotId = (curve, at) => {
        const kid = model.entity.get(`${curve}:${at}`);
        return model.placeOf?.has(kid) ? written.get(kid) : nameOf.get(kid);
    };
    // the held numbers: the kernel holds them from the entities' texts, not by the page's pins
    for (const c of curves) {
        const spots = Object.fromEntries(Object.keys(heldSlots(c)).map((key) => heldSlots(c)[key][0]).map((at) => [at, written.get(model.entity.get(`${c.id}:${at}`))]));
        const texts = heldTexts(c, spots);
        for (const e of entities) withHeld(e, texts.get(e.id));
    }
    const rows = json.constraints.map((k, i) => {
        const cid = cids[i], record = recordAt.get(cid);
        if (model.pins?.has(cid)) return null;
        if (record) return { out: writtenRecord(model, record, spotId), src: { record: record.id } };
        const src = source.get(cid);
        if (!src) throw new Error(`sketch ${model.sketchId}: session constraint ${cid} (${k.kind}) is no curve's, record's or feature's`);
        const out = { ...k };
        for (const f of FIELDS[k.kind] ?? []) if (typeof k[f] === "string") out[f] = name(k[f]);
        // a curve's own constraint holding one of its fields: the field's expression
        if (src.curve !== undefined) {
            const inner = model.described.get(src.curve)?.internal[model.parts.get(src.curve).internal.indexOf(cid)];
            const c = curves.find((x) => x.id === src.curve);
            if (inner?.hold && typeof c?.exprs?.[inner.hold] === "string") out.value = heldValue(c, inner);
        }
        return { out, src };
    });
    const order = [...rows.keys()].filter((i) => rows[i] && rows[i].src.feature === undefined)
        .concat([...rows.keys()].filter((i) => rows[i] && rows[i].src.feature !== undefined));
    const at = new Map(order.map((i, k) => [i, k]));
    const constraints = order.map((i) => rows[i].out), from = order.map((i) => rows[i].src);
    const features = jf.map((f, j) => {
        const e = exprs.get(itemOf.get(fids[j])) ?? {};
        const out = { ...f, constraints: f.constraints.map((i) => at.get(i)) };
        if (typeof f.angle === "number") out.angle = at.get(f.angle);
        if (Array.isArray(f.dimensions)) out.dimensions = f.dimensions.map((p) => (Array.isArray(p) ? p.map((i) => at.get(i)) : p));
        for (const k of ["centre", "circumcircle", "incircle"]) if (typeof f[k] === "string") out[k] = name(f[k]);
        for (const k of ["entities", "steps", "corners", "sides"]) if (Array.isArray(f[k])) out[k] = names(f[k]);
        for (const k of ["instances", "copies"]) if (Array.isArray(f[k])) out[k] = f[k].map(names);
        const count = f.kind === "polygon" ? e.sides : e.count;
        if (typeof count === "string") out.count = count;
        // a circular count that moves takes its step angle with it: the angle dimension is
        // the total angle over the count (a full turn) or over the gaps (less), as
        // `patternArgs` -- an expression in the language's radians (`=2 * pi / n`)
        if (f.kind === "pattern_circular" && typeof count === "string") {
            const total = model.features.get(itemOf.get(fids[j])).angle;
            const n = /^\s*[A-Za-z_]\w*\s*$/.test(count.slice(1)) ? count.slice(1).trim() : `(${count.slice(1)})`;
            constraints[out.angle] = { ...constraints[out.angle], value: fullTurn(total) ? `=2 * pi / ${n}` : `=${angleText(total)} / (${n} - 1)` };
        }
        if (f.kind === "pattern_rectangular" && typeof e.count2 === "string") out.count2 = e.count2;
        return out;
    });
    return { entities, constraints, features, from };
}

// One curve into the session: its spots (`at` -> kernel id), every kernel id it made,
// whether it was added reversed, and its internal constraints. Throws a message on a
// shape the kernel cannot hold, having taken out whatever of it was already made (its
// entities, newest first, and with them its internal constraints).
function addCurve(w, h, c, internal) {
    const ids = [], before = internal.length;
    try {
        return addCurveParts(w, h, c, internal, ids);
    } catch (e) {
        // A point still held by a curve refuses removal: retry what is left until a pass
        // removes nothing.
        let left = ids.slice().reverse();
        while (left.length) {
            const next = left.filter((id) => {
                try { w.cadaclysm_blacksmith_sketch_remove_entity(h, id); return false; } catch { return true; }
            });
            if (next.length === left.length) break;
            left = next;
        }
        internal.length = before;
        throw e;
    }
}

// Curve `c` into the session, from `curveEntities`: points, lines, circles and arcs one by
// one, a NURBS through `sketch_add_nurbs` from its first point (its other points made by the
// call), then its internal constraints. Every kernel id goes into `ids` as it is made.
function addCurveParts(w, h, c, internal, ids) {
    const d = curveEntities(w, c);
    const made = new Map(), at = new Map();
    const byCall = new Set(d.entities.flatMap((e) => (e.nurbs ? e.nurbs.slice(1) : [])));
    const kid = (id) => made.get(id);
    for (const e of d.entities) {
        if (e.point) {
            at.set(e.id, e.point);
            if (byCall.has(e.id)) continue;
            made.set(e.id, w.cadaclysm_blacksmith_sketch_add_point(h, e.point[0], e.point[1]));
        } else if (e.line) {
            made.set(e.id, w.cadaclysm_blacksmith_sketch_add_line(h, kid(e.line[0]), kid(e.line[1])));
        } else if (e.circle) {
            made.set(e.id, w.cadaclysm_blacksmith_sketch_add_circle(h, kid(e.circle[0]), e.circle[1]));
        } else if (e.arc) {
            made.set(e.id, w.cadaclysm_blacksmith_sketch_add_arc(h, ...e.arc.map(kid)));
        } else if (e.ellipse) {
            made.set(e.id, w.cadaclysm_blacksmith_sketch_add_ellipse(h, ...e.ellipse.map(kid)));
        } else if (e.nurbs) {
            const xy = Float64Array.from(e.nurbs.slice(1).flatMap((p) => at.get(p)));
            const weights = e.weights ? Float64Array.from(e.weights) : undefined;
            const fc = w.cadaclysm_blacksmith_sketch_add_nurbs(h, kid(e.nurbs[0]), e.degree, xy, weights, Float64Array.from(e.knots));
            ids.push(fc);
            made.set(e.id, fc);
            const ends = Array.from(w.cadaclysm_blacksmith_sketch_ends(h, fc));
            e.nurbs.forEach((p, i) => { if (i > 0) { made.set(p, ends[i]); ids.push(ends[i]); } });
            continue;
        }
        ids.push(made.get(e.id));
        if (e.construction) w.cadaclysm_blacksmith_sketch_set_construction(h, made.get(e.id), true);
    }
    for (const k of d.internal) internal.push(w.cadaclysm_blacksmith_sketch_constrain(h, code(k.kind), Uint32Array.from(k.refs.map(kid)), k.value ?? 0, true, 0, 0));
    const spots = Object.fromEntries(Object.entries(d.spots).map(([a, id]) => [a, kid(id)]));
    const extra = Object.fromEntries(Object.entries(d.extra ?? {}).map(([a, id]) => [a, kid(id)]));
    return { spots, ids, reversed: d.reversed, made, described: d, extra };
}

// What the session holds for curve `c` now, as numbers (the points it writes back from,
// and a circle's radius): the same readings mean the same shape.
function readingsOf(w, model, c) {
    const part = model.parts.get(c.id);
    if (!part) return [];
    const at = (spot) => Array.from(w.cadaclysm_blacksmith_sketch_point(model.h, model.entity.get(`${c.id}:${spot}`)));
    const s = c.shape;
    switch (part.kind) {
        case "line": return [...at("start"), ...at("end")];
        case "arc": return [...at("start"), ...at("end"), ...at("centre")];
        case "circle": return [...at("centre"), w.cadaclysm_blacksmith_sketch_radius(model.h, model.entity.get(`${c.id}:curve`))];
        case "rect": return [...at("corner:0"), ...at("corner:2")];
        case "polyline": return s.points.flatMap((_, i) => at(`vertex:${i}`));
        case "polygon": return [...at("centre"), ...range(polygonSides(s), (i) => at(`vertex:${i}`)).flat()];
        case "ellipse": return model.entity.has(`${c.id}:major`) ? [...at("centre"), ...at("major"), ...at("minor")] : at("centre");
        case "nurbs": return s.points.flatMap((_, i) => at(`vertex:${i}`));
        default: return [];
    }
}

// A stored constraint's arguments for `sketch_constrain` (after the handle): its
// `recordConstraint` through the model's spots, the value the stored number (a session never
// evaluates an expression); or why it cannot be made: `{ stale: true }` for a spot the model
// does not hold, `{ error }` for a name the forge does not know.
function constraintArgs(model, k) {
    const r = recordConstraint(k, (curve, at) => model.entity.get(`${curve}:${at}`));
    if (r.stale || r.error) return r;
    return { call: [code(r.kind), Uint32Array.from(r.refs), k.value ?? 0, r.driving, SENSE[r.sense ?? "auto"], END[k.end ?? "start"]] };
}

// A curve as the forge's words name it: its name, else what it is ("a line") -- never an
// internal id.
export const curveName = (c) => c?.name ?? (c?.kind ? `a ${c.kind}` : "a curve");
// A sketch item and its curve items (`plane === sketch.id`) as a sketch session. A build
// that throws part way frees the session it made. A stored record whose add (the kernel
// solves on each) shrinks a curve to a point (`collapsedOf`) is not applied: refused with
// `collapse: true` ("it would shrink Line N to a point"), which is not a conflict (no drag
// undoes it, so it is never judged again), the session as it was before that record.
// `collapsed` names the records a previous session of this sketch refused so: they are left
// out of the build and tried last, each checked -- one that no longer collapses sends the
// build back to the plain order. The rest is checked once at the end. A build that ends
// with a curve collapsed finds the first record that shrinks that curve (`firstShrinking`,
// that curve alone watched) and is made again with it left out the same way; where none
// is found (or a hint went stale), it is made again record by record, each one checked.
// `features` (`addFeatures`' form) are the sketch's live polygons and patterns, added after
// the curves and before the records; a feature polygon's curve is not added as a curve.
export function buildModel(w, sketch, curves, { collapsed = null, scan = true, features = [] } = {}) {
    let h = w.cadaclysm_blacksmith_sketch_new();
    try {
        const test = collapseCheck(w, curves);
        const deferred = collapsed?.size ? (sketch.constraints ?? []).filter((k) => collapsed.has(k.id)) : [];
        const skip = new Set(deferred.map((k) => k.id));
        const model = buildInto(w, h, sketch, curves, null, skip, features);
        const gone = model.kernelOf.size === 0 && !deferred.length ? null : test(model);
        if (gone === null) {
            if (deferred.every((k) => addRecord(w, model, k, test) === "collapse")) return model;
            w.cadaclysm_blacksmith_sketch_free(h);
            h = null;
            return buildModel(w, sketch, curves, { scan: false, features });   // a hint gone stale: the plain order
        }
        w.cadaclysm_blacksmith_sketch_free(h);
        h = null;
        const k = scan ? firstShrinking(w, sketch, curves, gone, skip, features) : null;
        if (k !== null) return buildModel(w, sketch, curves, { collapsed: new Set([...skip, k]), features });
        h = w.cadaclysm_blacksmith_sketch_new();
        return buildInto(w, h, sketch, curves, test, new Set(), features);
    } catch (e) {
        if (h !== null) w.cadaclysm_blacksmith_sketch_free(h);
        throw e;
    }
}
// A test of a session's curves against their document shapes `curves` (`collapsedOf`,
// its extent and maps made once): the first curve the session's geometry shrinks to a
// point, or null.
function collapseCheck(w, curves, only = null) {
    const byIdNow = new Map(curves.map((c) => [c.id, c]));
    const test = collapseTest({ shapes: new Map(curves.map((c) => [c.id, c.shape])), kinds: new Map(curves.map((c) => [c.id, c.kind])) });
    let ids = only;
    return (model) => {
        ids ??= [...model.parts.keys()].filter((id) => model.parts.get(id).kind !== "polycurve");
        const id = test((id) => ({ kind: model.parts.get(id).kind, shape: solvedShape(w, model, byIdNow.get(id)) }), ids);
        return id === null ? null : byIdNow.get(id);
    };
}
// The id of the first stored record (`skip` left out) after whose add curve `gone` is shrunk
// to a point, in a session of its own (freed), only that curve watched; or null.
function firstShrinking(w, sketch, curves, gone, skip, features) {
    const h = w.cadaclysm_blacksmith_sketch_new();
    try {
        const records = sketch.constraints ?? [];
        const model = buildInto(w, h, sketch, curves, null, new Set(records.map((k) => k.id)), features);
        const watch = collapseCheck(w, curves, [gone.id]);
        for (const k of records) if (!skip.has(k.id) && addRecord(w, model, k, null) === "applied" && watch(model)) return k.id;
        return null;
    } finally {
        w.cadaclysm_blacksmith_sketch_free(h);
    }
}
// Stored record `k` added to the session: "stale", "refused", "collapse" (with `test`, a
// `collapseCheck`: added, it shrank a curve to a point, so it is taken out and the
// geometry put back as it was) or "applied".
function addRecord(w, model, k, test) {
    const args = constraintArgs(model, k);
    if (args.stale) { model.stale.push(k.id); return "stale"; }
    if (args.error) { model.refused.push({ id: k.id, error: args.error }); return "refused"; }
    const before = test ? geometryOf(w, model) : null;
    let kid;
    try {
        kid = w.cadaclysm_blacksmith_sketch_constrain(model.h, ...args.call);
    } catch (e) {
        model.refused.push({ id: k.id, error: message(e) });
        return "refused";
    }
    const gone = test ? test(model) : null;
    if (gone) {
        w.cadaclysm_blacksmith_sketch_remove(model.h, kid);
        setGeometry(w, model, before);
        model.refused.push({ id: k.id, error: `constraint ${k.id}: it would shrink ${curveName(gone)} to a point`, collapse: true, curve: gone.id });
        return "collapse";
    }
    model.applied.push(k.id);
    model.kernelOf.set(k.id, kid);
    model.docOf.set(kid, k.id);
    return "applied";
}
function buildInto(w, h, sketch, curves, test, skip, features = []) {
    const model = {
        h, sketchId: sketch.id,
        entity: new Map(), owner: new Map(), kernelOf: new Map(), docOf: new Map(),
        stale: [], refused: [], parts: new Map(), internal: [], base: new Map(),
        curveOf: new Map(), withheld: [],
        described: new Map(), entityId: new Map(), applied: [],
        curvesById: new Map(curves.map((c) => [c.id, c])), features: new Map(), placeOf: new Map(),
    };
    const featured = new Set((features ?? []).filter((f) => f.kind === "polygon").map((f) => f.curve));
    for (const c of curves) {
        if (featured.has(c.id)) continue;
        let got;
        const before = model.internal.length;
        try {
            got = addCurve(w, h, c, model.internal);
        } catch (e) {
            model.refused.push({ id: null, error: typeof e === "string" ? e : `${c.kind} ${c.id}: ${message(e)}` });
            continue;
        }
        // `internal`: the kernel ids of the curve's own constraints (`featureLists`' `from`)
        const part = { kind: c.kind, ids: got.ids, internal: model.internal.slice(before) };
        if (got.reversed !== undefined) part.reversed = got.reversed;
        model.parts.set(c.id, part);
        for (const id of got.ids) model.curveOf.set(id, c.id);
        model.described.set(c.id, got.described);
        for (const [id, kid] of got.made) model.entityId.set(kid, id);
        for (const [at, id] of Object.entries(got.spots)) {
            model.entity.set(`${c.id}:${at}`, id);
            if (!model.owner.has(id)) model.owner.set(id, { curve: c.id, at });
        }
        for (const [at, id] of Object.entries(got.extra)) model.entity.set(`${c.id}:${at}`, id);
    }
    if (features?.length) addFeatures(w, model, features);
    pinHeld(w, model, curves);
    // What the curves read before any stored constraint is added: the session solves each
    // as it is added, so a curve moved by one then reads differently and is written back.
    for (const c of curves) if (model.parts.has(c.id)) model.base.set(c.id, { shape: structuredClone(c.shape), readings: readingsOf(w, model, c) });
    for (const k of sketch.constraints ?? []) if (!skip.has(k.id)) addRecord(w, model, k, test);
    return model;
}

// The curves `curves` (as the document now has them) taken as the session's new starting
// point: after their write-back, so a later `writeBack` skips them until they move again.
export function rebase(w, model, curves) {
    for (const c of curves) if (model.parts.has(c.id)) model.base.set(c.id, { shape: structuredClone(c.shape), readings: readingsOf(w, model, c) });
}

export function freeModel(w, model) {
    w.cadaclysm_blacksmith_sketch_free(model.h);
}

// The shape the session gives curve `c` now (a new object).
function solvedShape(w, model, c) {
    const part = model.parts.get(c.id), s = c.shape;
    const at = (spot) => Array.from(w.cadaclysm_blacksmith_sketch_point(model.h, model.entity.get(`${c.id}:${spot}`)));
    switch (part.kind) {
        case "line": {
            const [x0, y0] = at("start"), [x1, y1] = at("end");
            return { ...s, x0, y0, x1, y1 };
        }
        case "arc": {
            const a = at("start"), b = at("end"), o = at("centre");
            // The kernel's arc runs counter-clockwise from its start to its end.
            const [ks, ke] = part.reversed ? [b, a] : [a, b];
            const t0 = Math.atan2(ks[1] - o[1], ks[0] - o[0]);
            let sweep = Math.atan2(ke[1] - o[1], ke[0] - o[0]) - t0;
            if (sweep <= 0) sweep += 2 * Math.PI;
            const r = Math.hypot(ks[0] - o[0], ks[1] - o[1]), t = t0 + sweep / 2;
            return { ...s, x0: a[0], y0: a[1], xm: o[0] + r * Math.cos(t), ym: o[1] + r * Math.sin(t), x1: b[0], y1: b[1] };
        }
        case "circle": {
            const [cx, cy] = at("centre");
            return { ...s, cx, cy, r: w.cadaclysm_blacksmith_sketch_radius(model.h, model.entity.get(`${c.id}:curve`)) };
        }
        case "rect": {
            const [x0, y0] = at("corner:0"), [x1, y1] = at("corner:2");
            return { ...s, x0, y0, x1, y1 };
        }
        case "polyline":
        case "nurbs":
            return { ...s, points: s.points.map((_, i) => at(`vertex:${i}`)) };
        case "polygon": {
            const [cx, cy] = at("centre"), [vx, vy] = at("vertex:0");
            let angle = Math.atan2(vy - cy, vx - cx);
            if (angle < 0) angle += TAU;
            if (angle >= TAU) angle -= TAU;
            return { ...s, cx, cy, r: Math.hypot(vx - cx, vy - cy), angle };
        }
        case "ellipse": {
            const [cx, cy] = at("centre");
            if (!model.entity.has(`${c.id}:major`)) return { ...s, cx, cy };
            const [mx, my] = at("major"), [nx, ny] = at("minor");
            return { ...s, cx, cy, rx: Math.hypot(mx - cx, my - cy), ry: Math.hypot(nx - cx, ny - cy) };
        }
        default:
            return s;
    }
}

// The points a shape spans (its bounds' corners, near enough), and the sizes of it a
// solve must not shrink to nothing: a line's length, an arc's chord and radius (none where
// its points are in a line), a circle's or a polygon's radius, a rectangle's width and
// height, every side of a polyline, every leg of a spline's control polygon and an open
// one's first-to-last.
function shapePoints(kind, s) {
    switch (kind) {
    case "line": case "rect": return [[s.x0, s.y0], [s.x1, s.y1]];
    case "arc": return [[s.x0, s.y0], [s.xm, s.ym], [s.x1, s.y1]];
    case "circle": case "polygon": return [[s.cx - s.r, s.cy - s.r], [s.cx + s.r, s.cy + s.r]];
    case "ellipse": return [[s.cx - s.rx, s.cy - s.ry], [s.cx + s.rx, s.cy + s.ry]];
    case "polyline": case "nurbs": return s.points;
    case "polycurve": return s.ends ?? [];
    default: return [];
    }
}
// forge.js's `circumcentreOf` (an absolute 1e-12 test), which the sizes have always used.
function centreOf([ax, ay], [bx, by], [cx, cy]) {
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (!(Math.abs(d) > 1e-12)) return null;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    return [(a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d];
}
function shapeSizes(kind, s) {
    const d = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
    const legs = (pts, closed) => { const n = pts.length, out = []; for (let i = 0; i < (closed ? n : n - 1); i++) out.push(d(pts[i], pts[(i + 1) % n])); return out; };
    switch (kind) {
    case "line": return [d([s.x0, s.y0], [s.x1, s.y1])];
    case "arc": { const a = [s.x0, s.y0], o = centreOf(a, [s.xm, s.ym], [s.x1, s.y1]); return [d(a, [s.x1, s.y1]), o ? d(o, a) : 0]; }
    case "circle": case "polygon": return [s.r];
    case "rect": return [Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0)];
    case "polyline": return legs(s.points, s.closed);
    case "nurbs": return [...legs(s.points, s.closed), ...(s.closed || s.points.length < 2 ? [] : [d(s.points[0], s.points[s.points.length - 1])])];
    default: return [];
    }
}
// The first of the curves `ids` that a solve since `start` (`{ shapes, kinds }`, Maps by
// id) shrank to a point: one with a size (`shapeSizes`) now below 1e-6 of the sketch's
// extent at `start` (the diagonal of its curves' bounds, at least 1e-12) that had none so
// small then; `now(id)` gives its `{ kind, shape }` now. Its id, or null where none did.
// The kernel holds a collapsed curve as solved (a horizontal and a vertical on one line),
// and an arc shrunk so is refused ever after.
export const collapsedOf = (start, now, ids) => collapseTest(start)(now, ids);
// `collapsedOf` with `start` read once: `(now, ids) => id | null`.
export function collapseTest(start) {
    const pts = [...start.shapes].flatMap(([id, shape]) => shapePoints(start.kinds.get(id), shape));
    if (!pts.length) return () => null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const tol = Math.max(1e-12, 1e-6 * Math.hypot(x1 - x0, y1 - y0));
    const small = (kind, shape) => shapeSizes(kind, shape).some((m) => !(m >= tol));
    const smallAtStart = new Map();
    return (now, ids) => {
        for (const id of ids) {
            const was = start.shapes.get(id);
            if (!was) continue;
            let tiny = smallAtStart.get(id);
            if (tiny === undefined) { tiny = small(start.kinds.get(id), was); smallAtStart.set(id, tiny); }
            if (tiny) continue;
            const c = now(id);
            if (c && small(c.kind, c.shape)) return id;
        }
        return null;
    };
}

const sameNumbers = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
function sameShape(a, b) {
    for (const key of Object.keys(b)) {
        const x = a[key], y = b[key];
        if (Array.isArray(y)) {
            if (!Array.isArray(x) || x.length !== y.length) return false;
            if (!y.every((p, i) => Array.isArray(p) ? Array.isArray(x[i]) && sameNumbers(x[i], p) : x[i] === p)) return false;
        } else if (x !== y) return false;
    }
    return true;
}

// Why the session's polygon vertices are not the regular polygon `shape` draws (the same
// `regularPolygonPoints` the forge draws with, vertex for vertex within 1e-6 r), or null.
// Equal sides on a ring also hold for a polygon run backwards or folded into a star.
function polygonMismatch(w, model, c, shape) {
    const n = polygonSides(shape);
    const flat = regularPolygonPoints(w, shape.cx, shape.cy, shape.r, n, shape.angle ?? 0);
    const tol = 1e-6 * Math.max(shape.r, Number.MIN_VALUE);
    for (let i = 0; i < n; i++) {
        const [x, y] = w.cadaclysm_blacksmith_sketch_point(model.h, model.entity.get(`${c.id}:vertex:${i}`));
        if (!(Math.hypot(x - flat[2 * i], y - flat[2 * i + 1]) <= tol)) return `polygon ${c.id}: vertex ${i} is off the regular polygon (folded or reversed), not written`;
    }
    return null;
}

// The curves whose shapes the solved session changes, each `{ id, shape }` with a new shape
// object (the input is never touched). A curve the session still holds exactly as it was
// built is left out, so a recomputed through-point or polygon angle never shows a rounding
// as a change (unless the curve has moved since the build). A polygon whose session
// vertices are not the regular polygon its new shape draws is not written: each such
// curve is listed in `model.withheld` as `{ id, error }` (reset by every call).
export function writeBack(w, model, curvesById) {
    const out = [];
    model.withheld = [];
    for (const [id, part] of model.parts) {
        const c = curvesById.get(id);
        if (!c || part.kind === "polycurve") continue;
        const base = model.base.get(id);
        if (base && sameShape(c.shape, base.shape) && sameNumbers(readingsOf(w, model, c), base.readings)) continue;
        const shape = solvedShape(w, model, c);
        if (part.kind === "polygon") {
            const error = polygonMismatch(w, model, c, shape);
            if (error) { model.withheld.push({ id, error }); continue; }
        }
        if (!sameShape(c.shape, shape)) out.push({ id, shape });
    }
    return out;
}

// ---- solving, dragging, diagnosing, editing ----

const STATUS = ["converged", "conflicting", "diverged"];
const STATE = ["under", "full", "over"];
const DOF_REDUNDANT = 0, DOF_CONFLICTING = 1, DOF_FREE_ENTITIES = 2;

// Kernel constraint ids as doc ids: internal and unknown ones dropped, each once.
function docIds(model, ids, skip) {
    const out = [];
    for (const kid of ids) {
        const doc = model.docOf.get(kid);
        if (doc !== undefined && doc !== skip && !out.includes(doc)) out.push(doc);
    }
    return out;
}
const reportIds = (w, model, skip) => docIds(model, Array.from(w.cadaclysm_blacksmith_sketch_report_ids(model.h)), skip);
function toReport(w, model, r) {
    return { status: STATUS[r[0]] ?? "diverged", iterations: r[1], residual: r[2], ids: reportIds(w, model) };
}

// Solves the session as it stands.
export function solveModel(w, model) {
    return toReport(w, model, w.cadaclysm_blacksmith_sketch_solve(model.h));
}

// Drags spots (`{ curve, at, x, y }`, each a point spot) towards their targets while the
// constraints hold; a non-converged drag leaves the session as it was. Throws on a spot
// the model does not hold or one that is not a point.
export function dragModel(w, model, moves) {
    const ids = moves.map((mv) => {
        const id = model.entity.get(`${mv.curve}:${mv.at}`);
        if (id === undefined) throw new Error(`no spot ${mv.curve}:${mv.at}`);
        return id;
    });
    const xy = Float64Array.from(moves.flatMap((mv) => [mv.x, mv.y]));
    return toReport(w, model, w.cadaclysm_blacksmith_sketch_drag(model.h, Uint32Array.from(ids), xy));
}

// Puts the point spot `curve:at` at (x, y) without solving: how a polycurve's fixed end
// (a fix holds a point where it stands) is carried along with a block. Throws on a spot
// the model does not hold.
export function placeSpot(w, model, curve, at, x, y) {
    const id = model.entity.get(`${curve}:${at}`);
    if (id === undefined) throw new Error(`no spot ${curve}:${at}`);
    w.cadaclysm_blacksmith_sketch_set_point(model.h, id, x, y);
}

// The degrees of freedom: how many are left, the state, the curves still free to move,
// and the stored constraints that are redundant or conflicting.
export function diagnoseModel(w, model) {
    const [free, state] = w.cadaclysm_blacksmith_sketch_diagnose(model.h);
    const freeCurves = new Set();
    for (const id of w.cadaclysm_blacksmith_sketch_dof_list(model.h, DOF_FREE_ENTITIES)) {
        const curve = model.owner.get(id)?.curve ?? model.curveOf.get(id);
        if (curve !== undefined) freeCurves.add(curve);
    }
    return {
        free, state: STATE[state] ?? "over", freeCurves,
        redundant: docIds(model, Array.from(w.cadaclysm_blacksmith_sketch_dof_list(model.h, DOF_REDUNDANT))),
        conflicting: docIds(model, Array.from(w.cadaclysm_blacksmith_sketch_dof_list(model.h, DOF_CONFLICTING))),
    };
}

// Adds the stored-constraint record `k` (its doc id chosen) to the session. A refusal
// changes nothing and names the stored constraints it fights.
export function addConstraint(w, model, k) {
    const args = constraintArgs(model, k);
    if (args.error) return { ok: false, error: args.error, with: [] };
    let kid;
    try {
        kid = w.cadaclysm_blacksmith_sketch_constrain(model.h, ...args.call);
    } catch (e) {
        return { ok: false, error: message(e), with: reportIds(w, model, k.id) };
    }
    model.kernelOf.set(k.id, kid);
    model.docOf.set(kid, k.id);
    return { ok: true, kernelId: kid };
}

// Whether a refusal is a conflict -- refused as over-constrained or as not solving, which
// the geometry may decide (a point held on a circle while it sits at the centre) -- and not
// one no edit can change (an unknown kind or end).
// Takes a refusal (`{ error, collapse }`: a collapse is never a conflict) or its error text.
export const isConflictRefusal = (r) => r !== null && typeof r === "object" ? !r.collapse && isConflictRefusal(r.error) : /over-constrained|did not converge/.test(String(r));

// The records the session refused as conflicts (`isConflictRefusal`) judged again where the
// geometry now stands: each with a record still in `sketch.constraints` added again, in
// document order. One that applies leaves `model.refused` (and is in `kernelOf` and `docOf`
// from now on); one still refused stays as it was, the session unchanged. A record refused
// for anything else is never tried. The doc ids that now apply; until the next retry,
// `revertRetried` takes them out again.
export function retryRefused(w, model, sketch) {
    model.retried = null;
    const tries = (sketch.constraints ?? []).filter((k) => {
        const r = model.refused.find((x) => x.id === k.id);
        return r && isConflictRefusal(r) && !model.kernelOf.has(k.id);
    });
    if (!tries.length) return [];
    // Kept before any is added, so a throw part way can still be reverted.
    const applied = [];
    model.retried = { ids: applied, refused: model.refused.slice(), geometry: geometryOf(w, model) };
    for (const k of tries) {
        if (!addConstraint(w, model, k).ok) continue;
        model.refused.splice(model.refused.findIndex((x) => x.id === k.id), 1);
        applied.push(k.id);
    }
    if (!applied.length) model.retried = null;
    return applied;
}

// The last `retryRefused`'s records taken out again and the session's geometry put back as
// it was before it (anything solved since undone too): refused as they were, as if never
// tried. Nothing where that retry applied none.
export function revertRetried(w, model) {
    const r = model.retried;
    if (!r) return;
    for (const id of r.ids) removeConstraint(w, model, id);
    model.refused.splice(0, model.refused.length, ...r.refused);
    setGeometry(w, model, r.geometry);
    model.retried = null;
}
// The session's geometry put back as `geometryOf` read it.
export function setGeometry(w, model, geometry) {
    for (const [id, v] of geometry) {
        if (v.length === 2) w.cadaclysm_blacksmith_sketch_set_point(model.h, id, v[0], v[1]);
        else w.cadaclysm_blacksmith_sketch_set_radius(model.h, id, v[0]);
    }
}

// What the session's solve can move: every point's place and every circle's radius.
const ENTITY_POINT = 0, ENTITY_CIRCLE = 2;
export function geometryOf(w, model) {
    const out = new Map();
    for (const id of Array.from(w.cadaclysm_blacksmith_sketch_entities(model.h))) {
        const kind = w.cadaclysm_blacksmith_sketch_kind(model.h, id);
        if (kind === ENTITY_POINT) out.set(id, Array.from(w.cadaclysm_blacksmith_sketch_point(model.h, id)));
        else if (kind === ENTITY_CIRCLE) out.set(id, [w.cadaclysm_blacksmith_sketch_radius(model.h, id)]);
    }
    return out;
}

// Removes the stored constraint `docId` (nothing moves).
export function removeConstraint(w, model, docId) {
    const kid = model.kernelOf.get(docId);
    if (kid === undefined) return;
    w.cadaclysm_blacksmith_sketch_remove(model.h, kid);
    model.kernelOf.delete(docId);
    model.docOf.delete(kid);
}

// A dimension edit through the kernel: re-solved, or refused with nothing changed.
function edit(w, model, docId, f) {
    const kid = model.kernelOf.get(docId);
    if (kid === undefined) return { ok: false, error: `no constraint ${docId} in the session`, with: [] };
    try {
        return { ok: true, report: toReport(w, model, f(kid)), with: [] };
    } catch (e) {
        return { ok: false, error: message(e), with: reportIds(w, model, docId) };
    }
}
export function setValue(w, model, docId, value) {
    return edit(w, model, docId, (kid) => w.cadaclysm_blacksmith_sketch_set_value(model.h, kid, value));
}
export function setDriving(w, model, docId, driving) {
    return edit(w, model, docId, (kid) => w.cadaclysm_blacksmith_sketch_set_driving(model.h, kid, driving));
}

// What the geometry measures now for the dimension `docId`.
export function measure(w, model, docId) {
    const kid = model.kernelOf.get(docId);
    if (kid === undefined) throw new Error(`no constraint ${docId} in the session`);
    return w.cadaclysm_blacksmith_sketch_measure(model.h, kid);
}

// ---- the constraint list ----

// A spot in words: "Line 2" for a whole curve, "Line 2 start", "Rectangle 1 corner 1" (a
// corner, side or vertex counted from 1).
export function spotName(curve, at) {
    const name = curveName(curve);
    if (at === "curve") return name;
    const m = /^(corner|side|vertex):(\d+)$/.exec(at);
    return `${name} ${m ? `${m[1]} ${+m[2] + 1}` : at}`;
}

// What a sketch's constraint list shows, from built session `model` of the sketch's stored
// records (`records`, document order: the sketch node's own) and its curves (`curvesById`).
// Each applied row reads the kernel: its kind (`sketch_constraint_kind`), the entities it
// holds (`sketch_constraint_refs`, named back as spots), and a dimension's value
// (`sketch_constraint_value`; a driven one's what it measures now, `sketch_measure`) and
// whether it drives. A record's expression is the document's (the session holds numbers).
// A record the session did not apply keeps its stored kind and spots. `diagnosis` is
// `diagnoseModel`'s (diagnosed here when not given).
//   -> { rows: [{ id, kind, refs: [{ curve, at }], names: [text], applied,
//                 value?, driving?, expr?,       // a dimension: an angle's value in radians
//                 state: "ok" | "redundant" | "conflicting" | "not applied", why? }],
//        count, free, state: "under" | "full" | "over", conflicting: [id], redundant: [id],
//        notApplied: [id] }
// `state` is "over" wherever a row conflicts (a record refused as a conflict included).
export function constraintRows(w, model, records, curvesById, diagnosis = diagnoseModel(w, model)) {
    const conflicting = new Set(diagnosis.conflicting), redundant = new Set(diagnosis.redundant);
    const refused = new Map(model.refused.filter((r) => r.id !== null).map((r) => [r.id, r]));
    const stale = new Set(model.stale);
    const rows = records.map((k) => {
        const kid = model.kernelOf.get(k.id);
        const row = { id: k.id, kind: k.kind, refs: (k.refs ?? []).map((r) => ({ curve: r.curve, at: r.at })), names: [], applied: kid !== undefined, state: "ok" };
        if (kid !== undefined) {
            row.kind = KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(model.h, kid)] ?? k.kind;
            row.refs = Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(model.h, kid), (eid, i) => {
                const r = k.refs?.[i];   // the record's own spot where it is this entity (a polyline's end is a vertex too)
                if (r && model.entity.get(`${r.curve}:${r.at}`) === eid) return { curve: r.curve, at: r.at };
                const o = model.owner.get(eid);
                return o ? { curve: o.curve, at: o.at } : { curve: model.curveOf.get(eid) ?? null, at: "curve" };
            });
            if (DIMENSIONS.has(row.kind)) {
                row.driving = w.cadaclysm_blacksmith_sketch_constraint_driving(model.h, kid);
                const v = row.driving ? w.cadaclysm_blacksmith_sketch_constraint_value(model.h, kid) : w.cadaclysm_blacksmith_sketch_measure(model.h, kid);
                row.value = v;
            }
        } else if (DIMENSIONS.has(k.kind)) {
            row.driving = k.driving !== false;
            row.value = k.value ?? 0;
        }
        if (DIMENSIONS.has(row.kind) && row.driving && typeof k.expr === "string") row.expr = k.expr;
        row.names = row.refs.map((r) => {
            const c = curvesById.get(r.curve);
            return c ? spotName(c, r.at) : "a curve that is gone";
        });
        const r = refused.get(k.id);
        if (r) {
            row.state = !r.collapse && isConflictRefusal(r) ? "conflicting" : "not applied";
            row.why = refusalOf(model, records, String(r.error).replace(/^constraint \d+: /, ""));
        } else if (stale.has(k.id)) {
            row.state = "not applied";
            row.why = "a spot it binds is gone";
        } else if (conflicting.has(k.id)) row.state = "conflicting";
        else if (redundant.has(k.id)) row.state = "redundant";
        return row;
    });
    const ids = (state) => rows.filter((r) => r.state === state).map((r) => r.id);
    const conflicts = ids("conflicting");
    return {
        rows, count: rows.length, free: diagnosis.free,
        state: conflicts.length ? "over" : diagnosis.state,
        conflicting: conflicts, redundant: ids("redundant"), notApplied: ids("not applied"),
    };
}

// ---- dimensions set from values ----

// A value as a dimension's record stores it: an angle (radians, typed or evaluated) taken in
// (-pi, pi], as it is where it is already there; any other kind as it is (the kernel decides
// on a sign).
export function dimensionValue(kind, v) {
    if (kind !== "angle" || (v > -Math.PI && v <= Math.PI)) return v;
    const t = ((v % TAU) + TAU) % TAU;
    return t > Math.PI ? t - TAU : t;
}

// A record as a message names it: "diameter 3".
const recordName = (k) => `${String(k.kind).replace(/_/g, " ")} ${k.id}`;
// A refusal in plain words (forge.js `refusalText`): the call's name, the kernel's own
// numbers and its conflict list gone; the records near it named.
function plainRefusal(records, error, withIds) {
    const raw = String(error).replace(/^sketch_\w+: /, "");
    const plain = raw.replace(/: conflicts with \[[^\]]*\]/g, "").replace(/;? worst: \[[^\]]*\]/g, "");
    const names = (withIds ?? []).map((id) => records.find((k) => k.id === id)).filter(Boolean).map(recordName);
    if (/over-constrained/.test(raw)) return `${plain} -- it conflicts with ${names.length ? names.join(", ") : "the sketch's other constraints"}`;
    if (/did not converge/.test(raw)) return `the sketch does not solve${names.length ? ` near ${names.join(", ")}` : ""}`;
    return plain;
}
// Refusal `error` of session `model` (built from `records`) in plain words: the kernel ids it
// names (`[...]`) mapped to the records they are (`model.docOf`; a curve's own constraint
// names none), then `plainRefusal`.
export function refusalOf(model, records, error) {
    const ids = [...String(error).matchAll(/\[([^\]]*)\]/g)].flatMap((m) => m[1].split(/[\s,]+/).filter(Boolean).map(Number))
        .map((kid) => model.docOf.get(kid)).filter((id) => id !== undefined);
    return plainRefusal(records, error, [...new Set(ids)]);
}

// The doc id for a sketch's next stored constraint.
export function nextConstraintId(sketch) {
    return 1 + (sketch.constraints ?? []).reduce((m, k) => Math.max(m, Number(k.id) || 0), 0);
}

// ---- live features: polygons and patterns that keep their counts ----

const FIX = code("fix");

// A pattern's call arguments from its plain numbers: a circular pattern's `count` and `step`
// (radians, from `angle` in radians: a full turn spreads the count round the circle, less
// spans the first instance to the last), a rectangular one's two steps `a`, `b`, each `[dx, dy, n]`
// (`d<k>` scaled to `spacing<k>`; an axis of `count<k>` 1 or none is `[1, 0, 1]`). No
// checks: those are the caller's, or the kernel's.
export function patternArgs(c) {
    if (c.kind === "circular") {
        return { count: c.count, step: fullTurn(c.angle) ? c.angle / c.count : c.angle / (c.count - 1) };
    }
    const axis = (k) => {
        const n = c[`count${k}`] ?? 1, sp = c[`spacing${k}`] ?? 0, d = c[`d${k}`];
        const [x, y] = Array.isArray(d) ? [d[0], d[1]] : [NaN, NaN];
        const len = Math.hypot(x, y);
        return n > 1 ? [x * sp / len, y * sp / len, n] : [1, 0, 1];
    };
    return { a: axis(1), b: axis(2) };
}

// Curve `c`'s copy `n` (`madeByCall`'s form), its kernel ids `copyOf` (source id -> copy
// id). A rectangle `turned` (circular, mirrored) is a closed polyline; a mirrored arc runs
// the other way, and a mirrored polygon's vertices go round the other way. A construction
// curve's copy is one too.
export function copyCurve(m, c, copyOf, n, { turned, mirror }) {
    const part = m.parts.get(c.id);
    const spots = {};
    let kind = c.kind, shape = c.shape;
    const spotOf = (at) => m.entity.get(`${c.id}:${at}`);
    if (c.kind === "rect" && turned && cornerRadius(c)) throw `rectangle ${c.id}: a rounded rectangle cannot be turned or mirrored`;
    if (c.kind === "rect" && turned) {
        kind = "polyline";
        shape = { points: [[0, 0], [0, 0], [0, 0], [0, 0]], closed: true };
        for (let i = 0; i < 4; i++) {
            spots[`vertex:${i}`] = copyOf.get(spotOf(`corner:${i}`));
            spots[`side:${i}`] = copyOf.get(spotOf(`side:${i}`));
        }
    } else if (c.kind === "polygon" && mirror) {
        const n = Math.max(3, Math.round(c.shape.sides));
        spots.centre = copyOf.get(spotOf("centre"));
        for (let i = 0; i < n; i++) {
            spots[`vertex:${(n - i) % n}`] = copyOf.get(spotOf(`vertex:${i}`));
            spots[`side:${(2 * n - i - 1) % n}`] = copyOf.get(spotOf(`side:${i}`));
        }
    } else {
        for (const [key, id] of m.entity) {
            if (!key.startsWith(`${c.id}:`)) continue;
            spots[key.slice(`${c.id}:`.length)] = copyOf.get(id);
        }
    }
    const out = { id: n, kind, shape, spots, ids: [...copyOf.values()] };
    if (part.reversed !== undefined) out.reversed = mirror ? !part.reversed : part.reversed;
    if (c.construction === true) out.extra = { construction: true };
    return out;
}

// The sketch's live features added to built session `model` (its curves in, no records
// yet), each a kernel feature that keeps its count:
//   { item, kind: "polygon", curve, sides }
//   | { item, kind: "circular", sources: [curve id, ...], centre: { curve, at } | null, count, angle }
//   | { item, kind: "rectangular", sources, d1, count1, spacing1, d2, count2, spacing2 }
// (a pattern's `items`, where given, its copy items in the kernel's order: each copy's spots
// go into `model.entity` and `model.owner` under the copy item's keys, so a record on a copy
// binds; `model.placeOf` maps each copy entity to its source's and its index, and the node
// names a copy entity by its session id all the same, `featureLists`)
// counts as numbers, `angle` in radians, `d<k>` an [x, y] direction. A polygon's curve
// (left out of the curve build) is the kernel's polygon, corner 0 at the curve's `angle` on
// its ring; its spots (`centre`, `ring`, `vertex:k`, `side:k`) go into `model.entity` and
// `model.parts` under the curve's own keys, so records on it bind as before. A pattern runs
// over its sources' kernel ids, a null centre a fixed point made at the origin. Sets
//   model.features: Map<item, { fid, kind, list, copies: [{ source, index, kind, shape,
//                   spots, ids, reversed?, extra? }], origin? }>
// `fid` the kernel's feature id, `list` the call's list (a pattern's `[k, m, s, d, ...]`,
// a polygon's `[feature, centre, circumcircle, incircle, corners..., sides...]`), each
// copy `copyCurve`'s form (index from 1, the source's spots mapped to the copy's kernel
// ids), `origin` the point a null centre made and `originFix` the fix on it; a circular
// pattern's `angle` is its total angle in radians. Throws "<kind> <item>: <kernel words>".
export function addFeatures(w, model, features) {
    for (const f of features) {
        let got;
        try {
            got = f.kind === "polygon" ? addPolygonFeature(w, model, f) : addPatternFeature(w, model, f);
        } catch (e) {
            throw `${f.kind} ${f.item}: ${message(e)}`;
        }
        const all = Array.from(w.cadaclysm_blacksmith_sketch_features(model.h));
        model.features.set(f.item, { fid: all[all.length - 1], kind: f.kind, ...got });
    }
}
// Pattern `item`'s copies in built session `model` (`addFeatures`' `copies`) at the shapes the
// session gives them now (`solvedShape`, each copy's spots standing in for a curve's): `[{
// source, index, kind, shape, reversed?, extra? }]`, copy-major as the kernel made them.
export function featureCopies(w, model, item) {
    const f = model.features.get(item);
    if (!f) return [];
    return f.copies.map((cp) => {
        const key = `copy:${item}:${cp.source}:${cp.index}`;
        const part = { kind: cp.kind, ids: cp.ids };
        if (cp.reversed !== undefined) part.reversed = cp.reversed;
        model.parts.set(key, part);
        for (const [at, id] of Object.entries(cp.spots)) model.entity.set(`${key}:${at}`, id);
        try {
            const out = { source: cp.source, index: cp.index, kind: cp.kind, shape: solvedShape(w, model, { id: key, kind: cp.kind, shape: cp.shape }) };
            if (cp.reversed !== undefined) out.reversed = cp.reversed;
            if (cp.extra) out.extra = { ...cp.extra };
            return out;
        } finally {
            model.parts.delete(key);
            for (const at of Object.keys(cp.spots)) model.entity.delete(`${key}:${at}`);
        }
    });
}
function addPolygonFeature(w, model, f) {
    const c = model.curvesById.get(f.curve);
    if (!c || c.kind !== "polygon") throw `#${f.curve} is not a polygon on the sketch`;
    const s = c.shape, t = s.angle ?? 0;
    const list = Array.from(w.cadaclysm_blacksmith_sketch_add_polygon_at_expr(model.h, s.cx, s.cy, s.cx + s.r * Math.cos(t), s.cy + s.r * Math.sin(t), f.sides, null));
    const n = (list.length - 4) / 2;
    const spots = { centre: list[1], ring: list[2] };
    for (let i = 0; i < n; i++) {
        spots[`vertex:${i}`] = list[4 + i];
        spots[`side:${i}`] = list[4 + n + i];
    }
    const ids = list.slice(1);
    model.parts.set(c.id, { kind: "polygon", ids });
    for (const id of ids) model.curveOf.set(id, c.id);
    for (const [at, id] of Object.entries(spots)) {
        model.entity.set(`${c.id}:${at}`, id);
        if (!model.owner.has(id)) model.owner.set(id, { curve: c.id, at });
    }
    return { list, copies: [] };
}
function addPatternFeature(w, model, f) {
    const sources = (f.sources ?? []).map((id) => {
        const c = model.curvesById.get(id);
        if (!c || !model.parts.has(id)) throw `#${id} is not in the sketch's session`;
        return c;
    });
    const ents = Uint32Array.from(sources.flatMap((c) => model.parts.get(c.id).ids));
    const out = {};
    let list;
    if (f.kind === "circular") {
        const { count, step } = patternArgs(f);
        const { o, fix } = patternCentre(w, model, f.centre);
        if (fix !== undefined) Object.assign(out, { originFix: fix, origin: o });
        list = w.cadaclysm_blacksmith_sketch_pattern_circular(model.h, ents, o, count, step);
        out.angle = f.angle;
    } else if (f.kind === "rectangular") {
        const { a, b } = patternArgs(f);
        list = w.cadaclysm_blacksmith_sketch_pattern_rectangular(model.h, ents, a[0], a[1], a[2], b[0], b[1], b[2]);
    } else {
        throw "not a feature kind the forge knows";
    }
    list = Array.from(list);
    const [k, per] = list;
    const made = list.slice(4, 4 + k * per);
    const copies = eachCopy(model, sources, made, k, per, (c, copyOf, index, n) => {
        const { id: _, ...copy } = copyCurve(model, c, copyOf, undefined, { turned: f.kind === "circular", mirror: false });
        const item = f.items?.[n];
        for (const [src, id] of copyOf) model.placeOf.set(id, { src, index });
        if (item !== undefined) {
            for (const id of copy.ids) if (!model.curveOf.has(id)) model.curveOf.set(id, item);
            for (const [spot, id] of Object.entries(copy.spots)) {
                if (id === undefined) continue;
                model.entity.set(`${item}:${spot}`, id);
                if (!model.owner.has(id)) model.owner.set(id, { curve: item, at: spot });
            }
        }
        return { source: c.id, index, ...copy };
    });
    return { list, copies, ...out };
}

// A circular pattern's centre in session `model`: where `centre` is null, the sketch origin
// as a new point, fixed (`{ o, fix }`: the point and the fix's kernel id); else the point
// spot `centre` (`{ curve, at }`) names (`{ o }`). Throws "the centre is not a point on the
// sketch".
export function patternCentre(w, model, centre) {
    if (centre === null || centre === undefined) {
        const o = w.cadaclysm_blacksmith_sketch_add_point(model.h, 0, 0);
        return { o, fix: w.cadaclysm_blacksmith_sketch_constrain(model.h, FIX, Uint32Array.of(o), 0, true, 0, 0) };
    }
    const o = model.entity.get(`${centre.curve}:${centre.at}`);
    if (o === undefined || w.cadaclysm_blacksmith_sketch_kind(model.h, o) !== 0) throw "the centre is not a point on the sketch";
    return { o };
}

// The one copy order of a pattern call (Decision 1): its copies' kernel ids `made` (the
// call's list from 4, or a mirror's from 0) are `k` blocks of `per`, one block per copy, each
// block the sources' own ids in the order `sources` gives them. `each(c, copyOf, index, n)`
// for every copy of every source, copy-major: `copyOf` maps source `c`'s own ids to the
// copy's, `index` counts the copies from 1, `n` counts the calls from 0. Returns what each
// gave, in that order -- the order the live pattern's `instances` follow.
export function eachCopy(model, sources, made, k, per, each) {
    const out = [];
    for (let j = 0; j < k; j++) {
        let at = 0;
        for (const c of sources) {
            const own = model.parts.get(c.id).ids;
            const copyOf = new Map(own.map((id, i) => [id, made[j * per + at + i]]));
            at += own.length;
            out.push(each(c, copyOf, j + 1, out.length));
        }
    }
    return out;
}

// A circular pattern call's construction step lines (their kernel ids `steps`), as
// `madeByCall` curves: line `i` numbered `idFor(i)`.
export function stepLines(w, model, steps, idFor) {
    return steps.map((e, i) => {
        const [a, b] = Array.from(w.cadaclysm_blacksmith_sketch_ends(model.h, e));
        return { id: idFor(i), kind: "line", shape: {}, spots: { start: a, end: b, curve: e }, ids: [e], extra: { construction: true } };
    });
}

// ---- what a session call made (a pattern, a mirror), as page curves and records ----

// What session call `call(model)` (a pattern or a mirror on a `buildModel` session) adds,
// as page curves and stored records. `made(list)` names the new page curves off the call's
// list: each `{ id, kind, shape (the source's, the template), spots: { at -> kernel id },
// ids (every kernel id it holds, its spots among them), reversed?, extra? }`. A spot whose
// point another curve holds already (a mirror's points on its line, a step line's ends on
// the pattern's centre and copies) is a `coincident` record; every constraint the call added
// is a record, numbered on from `nextConstraintId(sketch)`, its refs the spots holding them.
// A constraint on a curve's own inner entities (a polygon's ring, the source's or the
// copy's) is left out: the curve's shape makes those again. The shapes are the solved session's (`solvedShape`).
// Throws a message where a new entity or a ref has no curve. `{ curves: [{ id, kind,
// shape, ...extra }], records }`; the model holds the new curves' spots from here on.
export function madeByCall(w, model, sketch, call, made) {
    const e0 = new Set(w.cadaclysm_blacksmith_sketch_entities(model.h));
    const k0 = new Set(w.cadaclysm_blacksmith_sketch_constraints(model.h));
    const list = Array.from(call(model));
    const curves = made(list);
    const owner = new Map(model.owner), inner = new Set(), records = [];
    let next = nextConstraintId(sketch);
    for (const c of curves) {
        const part = { kind: c.kind, ids: c.ids.slice() };
        if (c.reversed !== undefined) part.reversed = c.reversed;
        model.parts.set(c.id, part);
        for (const id of c.ids) { inner.add(id); if (!model.curveOf.has(id)) model.curveOf.set(id, c.id); }
        for (const [at, id] of Object.entries(c.spots)) {
            model.entity.set(`${c.id}:${at}`, id);
            const was = owner.get(id);
            if (was === undefined) owner.set(id, { curve: c.id, at });
            else if (was.curve !== c.id && w.cadaclysm_blacksmith_sketch_kind(model.h, id) === 0) {
                records.push({ id: next++, kind: "coincident", refs: [{ curve: c.id, at }, { ...was }], driving: true });
            }
        }
    }
    for (const e of w.cadaclysm_blacksmith_sketch_entities(model.h)) {
        if (!e0.has(e) && !owner.has(e) && !inner.has(e)) throw `entity ${e} the call made is on no curve`;
    }
    for (const kid of w.cadaclysm_blacksmith_sketch_constraints(model.h)) {
        if (k0.has(kid)) continue;
        const kind = KINDS[w.cadaclysm_blacksmith_sketch_constraint_kind(model.h, kid)];
        if (kind === undefined) throw `constraint ${kid} the call made is of a kind the forge does not know`;
        const ids = Array.from(w.cadaclysm_blacksmith_sketch_constraint_refs(model.h, kid));
        if (ids.some((id) => !owner.has(id))) {
            if (ids.every((id) => owner.has(id) || inner.has(id) || model.curveOf.has(id))) continue;
            throw `constraint ${kid} the call made binds an entity on no curve`;
        }
        const rec = { id: next++, kind, refs: ids.map((id) => ({ ...owner.get(id) })) };
        if (DIMENSIONS.has(kind)) rec.value = w.cadaclysm_blacksmith_sketch_constraint_value(model.h, kid);
        rec.driving = w.cadaclysm_blacksmith_sketch_constraint_driving(model.h, kid);
        const sense = Object.keys(SENSE).find((k) => SENSE[k] === w.cadaclysm_blacksmith_sketch_constraint_sense(model.h, kid));
        if (sense && sense !== "auto") rec.sense = sense;
        if (kind === "tangent_at_end") {
            const end = Object.keys(END).find((k) => END[k] === w.cadaclysm_blacksmith_sketch_constraint_end(model.h, kid));
            if (end && end !== "start") rec.end = end;
        }
        records.push(rec);
        model.kernelOf.set(rec.id, kid);
        model.docOf.set(kid, rec.id);
    }
    const out = curves.map((c) => ({ id: c.id, kind: c.kind, shape: solvedShape(w, model, c), ...(c.extra ?? {}) }));
    return { curves: out, records, list };
}

// ---- inference, migration, pruning (pure: no session) ----

// Where a point spot of `curve` lies, as [x, y], or null for a spot that is not a point.
function spotPoint(curve, at) {
    const s = curve.shape;
    switch (curve.kind) {
        case "line":
        case "arc":
            if (at === "start") return [s.x0, s.y0];
            if (at === "end") return [s.x1, s.y1];
            return null;
        case "polyline":
        case "nurbs": {
            const v = /^vertex:(\d+)$/.exec(at);
            if (v) return s.points[Number(v[1])] ?? null;
            if (s.closed || !s.points.length) return null;
            if (at === "start") return s.points[0];
            if (at === "end") return s.points[s.points.length - 1];
            return null;
        }
        case "polycurve":
            if (s.closed || !Array.isArray(s.ends) || s.ends.length !== 2) return null;
            return at === "start" ? s.ends[0] : at === "end" ? s.ends[1] : null;
        default:
            return null;
    }
}

const spot = (curve, at) => ({ curve, at });
const DEG = Math.PI / 180;
const POINT_AT = /^(start|end|vertex:\d+)$/;
const TARGET_AT = /^(start|end|vertex:\d+|corner:\d+)$/;

// The unit tangent of the circle through the arc's three points at its start, along the arc.
function arcStartDirection(s) {
    const o = circumcentre([s.x0, s.y0], [s.xm, s.ym], [s.x1, s.y1]);
    if (!o) return null;
    const rx = s.x0 - o[0], ry = s.y0 - o[1], len = Math.hypot(rx, ry);
    if (!(len > 0)) return null;
    const ccw = (s.xm - s.x0) * (s.y1 - s.ym) - (s.ym - s.y0) * (s.x1 - s.xm) > 0;
    const sign = ccw ? 1 : -1;
    return [-sign * ry / len, sign * rx / len];
}

// The constraints a just-drawn `curve` gets (ids from `nextId` upward). `snaps` lists
// `{ at, target: { curve, at } }`: which of this curve's spots snapped onto which other spot.
export function inferForCurve(curve, snaps, curvesById, nextId) {
    const out = [];
    const add = (kind, refs, extra) => out.push({ id: nextId + out.length, kind, refs, driving: true, ...extra });
    const s = curve.shape;
    for (const sn of snaps ?? []) {
        const other = curvesById.get(sn.target.curve);
        if (!other || sn.target.curve === curve.id) continue;
        if (POINT_AT.test(sn.at) && TARGET_AT.test(sn.target.at)) {
            add("coincident", [spot(curve.id, sn.at), spot(other.id, sn.target.at)]);
        } else if (sn.at === "centre" && sn.target.at === "centre") {
            const round = (c) => c.kind === "circle" || c.kind === "arc";
            if (round(curve) && round(other)) add("concentric", [spot(curve.id, "curve"), spot(other.id, "curve")]);
            else add("coincident", [spot(curve.id, "centre"), spot(other.id, "centre")]);
        } else if (sn.at === "centre" && TARGET_AT.test(sn.target.at)) {
            // A centre placed on a point (a line's end, a corner): held there.
            add("coincident", [spot(curve.id, "centre"), spot(other.id, sn.target.at)]);
        }
    }
    if (curve.kind === "line") {
        const dx = Math.abs(s.x1 - s.x0), dy = Math.abs(s.y1 - s.y0);
        if (Math.hypot(dx, dy) >= 1e-9) {
            const ends = [spot(curve.id, "start"), spot(curve.id, "end")];
            if (Math.atan2(dy, dx) <= 3 * DEG) add("horizontal", ends);
            else if (Math.atan2(dx, dy) <= 3 * DEG) add("vertical", ends);
        }
    }
    if (curve.kind === "arc") {
        const dir = arcStartDirection(s);
        for (const sn of snaps ?? []) {
            const line = curvesById.get(sn.target.curve);
            if (sn.at !== "start" || sn.target.curve === curve.id || !line || line.kind !== "line" || (sn.target.at !== "start" && sn.target.at !== "end")) continue;
            const lx = line.shape.x1 - line.shape.x0, ly = line.shape.y1 - line.shape.y0, ll = Math.hypot(lx, ly);
            if (!dir || !(ll > 0)) continue;
            // The line travels into the joint along +d at its end, along -d at its start; the
            // arc must carry on that way (a doubling-back arc is a cusp, not a tangent).
            const sgn = sn.target.at === "end" ? 1 : -1;
            const tx = sgn * lx / ll, ty = sgn * ly / ll;
            const cross = Math.abs(dir[0] * ty - dir[1] * tx), dot = dir[0] * tx + dir[1] * ty;
            if (dot > 0 && Math.atan2(cross, dot) <= 5 * DEG) add("tangent", [spot(line.id, "curve"), spot(curve.id, "curve")], { sense: "auto" });
        }
    }
    return out;
}

// Coincident constraints for a sketch that has none yet: every group of start/end spots
// at exactly one point is chained to its first spot. Ids from 1.
export function migrateCoincidences(sketch, curves) {
    if (sketch.constraints) return [];
    const groups = new Map();
    for (const c of curves) {
        for (const at of ["start", "end"]) {
            if (!spotsOf(c).includes(at)) continue;
            const p = spotPoint(c, at);
            if (!p) continue;
            const key = `${p[0]},${p[1]}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(spot(c.id, at));
        }
    }
    const out = [];
    for (const g of groups.values()) {
        for (let i = 1; i < g.length; i++) out.push({ id: out.length + 1, kind: "coincident", refs: [g[0], g[i]], driving: true });
    }
    return out;
}

// Keeps the records whose every ref still names a curve offering that spot.
export function pruneConstraints(constraints, curvesById) {
    const kept = [], dropped = [];
    for (const k of constraints ?? []) {
        const ok = (k.refs ?? []).every((r) => {
            const c = curvesById.get(r.curve);
            return c && spotsOf(c).includes(r.at);
        });
        (ok ? kept : dropped).push(k);
    }
    return { kept, dropped };
}

// The start/end spots of `items` (curves, in run order) nearest `ends`' two points, within
// 1e-6 of each (relative past 1), as [{ curve, at, p } or null, same]. Where several lie
// equally near, the start takes the first piece's and the end the last piece's, and the end
// never takes the spot the start took (a run back through its start, or to a joint).
function pieceEnds(items, ends) {
    const nearest = (p, order, ats, taken) => {
        const tol = 1e-6 * Math.max(1, Math.hypot(p[0], p[1]));
        let best = null, bestD = Infinity;
        for (const c of order) {
            for (const at of ats) {
                if (taken && taken.curve === c.id && taken.at === at) continue;
                const q = spotPoint(c, at);
                if (!q) continue;
                const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
                if (d <= tol && d < bestD) { best = { curve: c.id, at, p: q }; bestD = d; }
            }
        }
        return best;
    };
    const first = nearest(ends[0], items, ["start", "end"], null);
    return [first, nearest(ends[1], items.slice().reverse(), ["end", "start"], first)];
}

// A merged polycurve's two ends: each of `ends` (the chained run's, Float32) replaced by the
// exact start or end of the `picked` curve nearest it, or kept as given where none is near.
export function mergedEnds(picked, ends) {
    const found = pieceEnds(picked, ends);
    return ends.map((e, k) => (found[k] ? [found[k].p[0], found[k].p[1]] : [e[0], e[1]]));
}

// The records after `picked` merged into the polycurve `mergedId` whose ends are `ends`
// (null for a closed one: nothing moves): a ref on a picked curve's point spot lying exactly
// at an end becomes that end of the polycurve. Every other ref is left as it is, for the
// prune to drop those still naming a picked curve.
export function remapMerged(constraints, picked, mergedId, ends) {
    if (!ends) return constraints;
    const byId = new Map(picked.map((c) => [c.id, c]));
    const same = (p, q) => p && q && p[0] === q[0] && p[1] === q[1];
    return (constraints ?? []).map((k) => {
        let changed = false;
        const refs = (k.refs ?? []).map((r) => {
            const c = byId.get(r.curve);
            if (!c || !POINT_AT.test(r.at)) return r;
            const p = spotPoint(c, r.at);
            const at = same(p, ends[0]) ? "start" : same(p, ends[1]) ? "end" : null;
            if (!at) return r;
            changed = true;
            return spot(mergedId, at);
        });
        return changed ? { ...k, refs } : k;
    });
}

// The records after `polycurve` exploded into `pieces` ([{ id, kind, shape }]): a ref on the
// polycurve's start or end becomes the piece end lying there (matched by place, as a piece
// may run either way). Every other ref is left as it is.
export function remapExploded(constraints, polycurve, pieces) {
    const ends = polycurve.shape?.ends;
    const found = Array.isArray(ends) && ends.length === 2 ? pieceEnds(pieces, ends) : [null, null];
    return (constraints ?? []).map((k) => {
        let changed = false;
        const refs = (k.refs ?? []).map((r) => {
            if (r.curve !== polycurve.id || (r.at !== "start" && r.at !== "end")) return r;
            const n = found[r.at === "start" ? 0 : 1];
            if (!n) return r;
            changed = true;
            return spot(n.curve, n.at);
        });
        return changed ? { ...k, refs } : k;
    });
}

// Where the glyphs' marks go, side by side by the spots they sit at: `anchors` are overlay
// pixels (or null), in drawing order. Each joins the first-made slot within 12 px (else makes
// one), its mark 12 px right of and above the slot's pixel, 16 px further right per mark
// already there, and moved on right while an earlier mark lies within 15 px on both axes.
// Null in, null out. The placement is the plain all-pairs scan's, number for number, without
// its cost on a big sketch: the slots are found through a 12 px grid (the 3x3 cells around),
// and the marks are kept in 15 px rows, each sorted by x, so a mark moving right walks the
// three rows about its y with one cursor each -- every test still the scan's own comparison.
export function stackMarks(anchors) {
    const SLOT = 12, BOX = 15;
    const slots = new Map();   // y cell -> x cell -> the slots there
    const rows = new Map();    // y cell -> the marks there, [x, y], sorted by x
    let made = 0;
    const slotFor = (p) => {
        const cx = Math.floor(p[0] / SLOT), cy = Math.floor(p[1] / SLOT);
        let found = null;
        for (let j = -1; j <= 1; j++) {
            const row = slots.get(cy + j);
            if (!row) continue;
            for (let i = -1; i <= 1; i++) {
                for (const s of row.get(cx + i) ?? []) {
                    if ((!found || s.i < found.i) && Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) < SLOT) found = s;
                }
            }
        }
        if (found) return found;
        const slot = { p, n: 0, i: made++ };
        let row = slots.get(cy);
        if (!row) slots.set(cy, row = new Map());
        const cell = row.get(cx);
        if (cell) cell.push(slot); else row.set(cx, [slot]);
        return slot;
    };
    // The first index in `row` whose x is not below `x`.
    const lowerBound = (row, x) => {
        let lo = 0, hi = row.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (row[mid][0] < x) lo = mid + 1; else hi = mid; }
        return lo;
    };
    return anchors.map((p) => {
        if (!p) return null;
        const slot = slotFor(p);
        let x = slot.p[0] + 12 + 16 * slot.n;
        const y = slot.p[1] - 12;
        // A mark off any finite pixel is never blocked, and never blocks one (its tests are NaN).
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const cy = Math.floor(y / BOX);
            const near = [rows.get(cy - 1), rows.get(cy), rows.get(cy + 1)].filter(Boolean);
            // Cursors trail x by a margin past the 15 px test (and past rounding), so every mark
            // the test could hit lies at or after its row's cursor and before x + margin.
            const margin = () => 16 + Math.abs(x) * 1e-9;
            const at = near.map((row) => lowerBound(row, x - margin()));
            const taken = () => {
                const m = margin();
                for (let r = 0; r < near.length; r++) {
                    const row = near[r];
                    while (at[r] < row.length && row[at[r]][0] < x - m) at[r]++;
                    for (let j = at[r]; j < row.length && row[j][0] < x + m; j++) {
                        const b = row[j];
                        if (Math.abs(b[0] - x) < BOX && Math.abs(b[1] - y) < BOX) return true;
                    }
                }
                return false;
            };
            while (taken()) { x += 16; slot.n++; }
        }
        slot.n++;
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const cy = Math.floor(y / BOX);
            let row = rows.get(cy);
            if (!row) rows.set(cy, row = []);
            row.splice(lowerBound(row, x), 0, [x, y]);
        }
        return [x, y];
    });
}
